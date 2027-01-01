"""Local admission receipts for already scoped AgentsDock job occurrences.

No server imports, queue, scheduler, networking or execution. The trusted local
caller owns the SQLite connection, clock, verified machine bindings and job
snapshot. Use BEGIN IMMEDIATE and commit each transition before acknowledging
it. A lost admission acknowledgement or an expired lease requires reconciliation,
never automatic replay. An admission is NOT proof that an experiment ran.
"""
from __future__ import annotations

from datetime import datetime
import hashlib
import json
import math
import sqlite3
import uuid

if __package__:
    from . import agentsdock_jobs as jobs, chat_mailbox as mailbox, management_inventory as inventory
else:
    import agentsdock_jobs as jobs
    import chat_mailbox as mailbox
    import management_inventory as inventory


SAMPLE_SECONDS = 90
LEASE_SECONDS = 300
MIB = 1024 * 1024


def initialize(db: sqlite3.Connection) -> None:
    """Add only local metadata to a caller-selected, private database."""
    db.execute("""CREATE TABLE IF NOT EXISTS management_dispatch (
        task_id TEXT PRIMARY KEY, spec TEXT NOT NULL, created_at INTEGER NOT NULL,
        state TEXT NOT NULL CHECK(state IN ('registered','reserved','admitted','completed','failed')),
        owner TEXT, worker TEXT, lease_id TEXT UNIQUE, leased_at INTEGER, expires_at INTEGER,
        decision TEXT, admitted_at INTEGER, finished_at INTEGER, receipt TEXT UNIQUE)""")
    db.execute("""CREATE UNIQUE INDEX IF NOT EXISTS management_dispatch_busy
        ON management_dispatch(owner) WHERE state IN ('reserved','admitted')""")


def _id(value: str) -> str:
    if not isinstance(value, str) or value != value.strip():
        raise ValueError("invalid dispatch identifier")
    return mailbox._identifier(value)


def _time(now: int) -> int:
    if type(now) is not int or now <= 0:
        raise ValueError("expected positive epoch seconds")
    return now


def _job(snapshot: dict) -> dict:
    # The caller already scoped the job. Retain no title, prompt, credentials,
    # chat references, session IDs or team identities from that snapshot.
    job = jobs.safe_job_projection(snapshot)
    if job.get("enabled") is not True or job.get("manual_run_pending") is not False:
        raise ValueError("job disabled, pending another attempt or unverified")
    return {key: _id(job.get(key)) for key in ("id", "_revision", "backend")}


def register(db: sqlite3.Connection, *, origin: str, job: dict, occurrence: str,
             project: str, requirements: dict, ram_mib: int, vram_mib: int, now: int) -> str:
    """Use the source scheduler's stable occurrence, never the retry timestamp."""
    mailbox._transaction(db)
    if (type(ram_mib) is not int or ram_mib <= 0 or type(vram_mib) is not int or vram_mib < 0
            or not isinstance(requirements, dict) or not requirements):
        raise ValueError("explicit resource and dependency requirements required")
    projected = _job(job)
    key = json.dumps([_id(origin), projected["id"], _id(occurrence)])
    task_id = "dispatch_" + hashlib.sha256(key.encode()).hexdigest()
    spec = json.dumps({
        "origin": origin, "job": projected, "occurrence": occurrence, "project": _id(project),
        "requires": {_id(k): _id(v) for k, v in requirements.items()},
        "ram_mib": ram_mib, "vram_mib": vram_mib,
    }, sort_keys=True)
    db.execute("""INSERT INTO management_dispatch(task_id,spec,created_at,state)
        VALUES (?,?,?,'registered') ON CONFLICT(task_id) DO NOTHING""", (task_id, spec, _time(now)))
    if db.execute("SELECT spec FROM management_dispatch WHERE task_id=?", (task_id,)).fetchone()[0] != spec:
        raise ValueError("occurrence already registered with different requirements or revision")
    return task_id


def status(db: sqlite3.Connection, task_id: str, *, now: int) -> dict:
    _time(now)
    cursor = db.execute("SELECT * FROM management_dispatch WHERE task_id=?", (_id(task_id),))
    row = cursor.fetchone()
    if row is None:
        raise KeyError("unknown dispatch task")
    value = dict(zip((c[0] for c in cursor.description), row))
    value["spec"] = json.loads(value["spec"])
    if value["decision"]:
        value["decision"] = json.loads(value["decision"])
    if value["state"] in ("reserved", "admitted") and not (
            (value["admitted_at"] or value["leased_at"]) <= now < value["expires_at"]):
        value["state"] = "review_required"
    return value


def _epoch(stamp: str) -> float:
    try:
        if isinstance(stamp, str):
            at = datetime.fromisoformat(stamp.replace("Z", "+00:00"))
            if at.tzinfo is not None:
                return at.timestamp()
    except (ValueError, OverflowError, OSError):
        pass
    return math.nan


def _fresh(stamp: str, now: int) -> bool:
    # Hardware uses sub-second ISO timestamps. The trusted clock is whole
    # epoch seconds, so an observation from the same second is current.
    return now - SAMPLE_SECONDS <= _epoch(stamp) < now + 1


def _metric(value) -> bool:
    return type(value) in (int, float) and 0 <= value < 2**63 and math.isfinite(value)


def _evaluate(spec: dict, machine: dict, now: int) -> dict:
    """One verified project environment and read-only hardware snapshot per host."""
    if not isinstance(machine, dict):
        raise ValueError("missing machine evidence")
    host = _id(machine.get("host"))
    result = {"host": host, "eligible": False}
    if machine.get("online") is not True:
        return {**result, "reason": "offline_or_unknown"}
    if (machine.get("verified") is not True or not machine.get("worker")
            or machine.get("project") != spec["project"]
            or machine.get("backend") != spec["job"]["backend"]):
        return {**result, "reason": "unverified_project_or_backend"}
    manifest = machine.get("dependencies")
    missing = [k for k, v in spec["requires"].items() if not isinstance(manifest, dict) or manifest.get(k) != v]
    if missing:
        return {**result, "reason": "dependency_mismatch", "dependencies": missing}
    hw = machine.get("hardware")
    if (not isinstance(hw, dict) or hw.get("read_only") is not True or hw.get("available") is not True
            or type(hw.get("version")) is not int or hw["version"] != inventory.HARDWARE_VERSION
            or not _fresh(hw.get("generated_at"), now) or not _fresh(machine.get("verified_at"), now)):
        return {**result, "reason": "stale_or_missing_evidence"}
    result.update(sampled_at=hw["generated_at"], verified_at=machine["verified_at"])
    cpu, mem, summary = (hw.get(k) for k in ("cpu", "memory", "summary"))
    if not all(isinstance(part, dict) for part in (cpu, mem, summary)):
        return {**result, "reason": "unknown_load"}
    load, free = cpu.get("load_percent"), mem.get("available_bytes")
    if not _metric(load) or not _metric(free):
        return {**result, "reason": "unknown_load"}
    result.update(load_percent=round(load, 2), ram_free_mib=free // MIB)
    if load >= 80 or free < spec["ram_mib"] * MIB:
        return {**result, "reason": "load_or_ram_limit"}
    counts = ["training_process_count", "blocked_process_count", "dead_process_count"]
    if spec["vram_mib"]:
        counts.append("idle_gpu_process_count")
    processes = hw.get("processes")
    if (not isinstance(processes, list) or not processes
            or any(not isinstance(p, dict) or p.get("status") not in ("active", "stopped", "unknown")
                   or (p.get("status") == "unknown" and p.get("gpu_index") is not None)
                   for p in processes)
            or any(type(summary.get(k)) is not int or summary[k] != 0 for k in counts)):
        return {**result, "reason": "process_conflict_or_unknown"}
    if spec["vram_mib"]:
        cards = hw.get("gpus")
        if (not isinstance(cards, list) or not cards or type(summary.get("gpu_count")) is not int
                or summary["gpu_count"] != len(cards)
                or hw.get("reason") is not None):
            return {**result, "reason": "gpu_unavailable"}
        indices = [c.get("index") for c in cards if isinstance(c, dict)]
        if (len(indices) != len(cards) or any(type(i) is not int or i < 0 for i in indices)
                or len(set(indices)) != len(cards)):
            return {**result, "reason": "ambiguous_gpu_identity"}
        options = []
        for gpu in cards:
            total, used, utilization = (gpu.get(k) for k in ("memory_total_mib", "memory_used_mib", "utilization_percent"))
            if (gpu.get("status") == "free"
                    and gpu.get("processes") == [] and all(_metric(n) for n in (total, used, utilization))
                    and utilization < 5 and used < 256):
                options.append((total - used, gpu["index"]))
        if not options:
            return {**result, "reason": "no_confirmed_free_gpu"}
        result["vram_free_mib"], result["gpu_index"] = max(options)
        if result["vram_free_mib"] < spec["vram_mib"]:
            return {**result, "reason": "insufficient_card_memory"}
    return {**result, "worker": _id(machine.get("worker")), "eligible": True, "reason": "compatible"}


def recommend(db: sqlite3.Connection, task_id: str, machines: list[dict], *, now: int) -> dict:
    """Recompute at reservation time. The advisory view never grants a lease."""
    task = status(db, task_id, now=now)
    if task["state"] != "registered" or now < task["created_at"]:
        raise ValueError("task not available for assignment")
    busy = {row[0] for row in db.execute(
        "SELECT owner FROM management_dispatch WHERE state IN ('reserved','admitted')")}
    rows = [_evaluate(task["spec"], m, now) for m in machines]
    if len({row["host"] for row in rows}) != len(rows):
        raise ValueError("ambiguous machine identity")
    for row in rows:
        if row["host"] in busy:
            row.update(eligible=False, reason="outstanding_lease")
    # Lowest normalized CPU load first, then single-card headroom and RAM.
    chosen = min((row for row in rows if row["eligible"]), default=None, key=lambda r: (
        r["load_percent"], -r.get("vram_free_mib", 0), -r["ram_free_mib"], r["host"]))
    return {"selected": chosen, "candidates": rows}


def reserve(db: sqlite3.Connection, task_id: str, machines: list[dict], *, job: dict, now: int) -> dict:
    mailbox._transaction(db)
    if _job(job) != status(db, task_id, now=now)["spec"]["job"]:
        raise ValueError("job changed")
    decision = recommend(db, task_id, machines, now=now)
    selected = decision["selected"]
    if not selected:
        raise ValueError("no verified eligible machine")
    changed = db.execute("""UPDATE management_dispatch SET state='reserved', owner=?, worker=?,
        lease_id=?, leased_at=?, expires_at=?, decision=? WHERE task_id=? AND state='registered'""",
        (selected["host"], selected["worker"], uuid.uuid4().hex, now, now + LEASE_SECONDS,
         json.dumps(decision, allow_nan=False), task_id))
    if changed.rowcount != 1:
        raise ValueError("task already assigned")
    return status(db, task_id, now=now)


def admit(db: sqlite3.Connection, task_id: str, *, lease_id: str, machine: dict, job: dict, now: int) -> None:
    """Single local admission only. Never call a worker or execute a job."""
    mailbox._transaction(db)
    task = status(db, task_id, now=now)
    if task["state"] != "reserved" or _job(job) != task["spec"]["job"]:
        raise ValueError("duplicate, expired or changed admission")
    check = _evaluate(task["spec"], machine, now)
    selected = task["decision"]["selected"]
    if (not check["eligible"] or check.get("gpu_index") != selected.get("gpu_index")
            or any(_epoch(check[k]) < _epoch(selected[k]) for k in ("sampled_at", "verified_at"))
            or db.execute("""UPDATE management_dispatch SET state='admitted', admitted_at=?
                WHERE task_id=? AND state='reserved' AND owner=? AND worker=? AND lease_id=?""",
                (now, task_id, check["host"], check["worker"], _id(lease_id))).rowcount != 1):
        raise ValueError("ineligible machine or wrong lease owner")


def finish(db: sqlite3.Connection, task_id: str, *, host: str, worker: str, lease_id: str,
           outcome: str, receipt: str, now: int) -> None:
    """A trusted local reviewer supplies a verified, opaque result receipt ID."""
    mailbox._transaction(db)
    if outcome not in ("completed", "failed") or status(db, task_id, now=now)["state"] != "admitted":
        raise ValueError("unknown, duplicate or expired result")
    if db.execute("""UPDATE management_dispatch SET state=?, receipt=?, finished_at=?
            WHERE task_id=? AND state='admitted' AND owner=? AND worker=? AND lease_id=?""",
            (outcome, _id(receipt), now, task_id, _id(host), _id(worker), _id(lease_id))).rowcount != 1:
        raise ValueError("wrong result owner")
