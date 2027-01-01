"""Read-only scheduling view and a minimal two-ledger handoff.

There is no transport, executor or timer. The caller supplies private SQLite
connections, a trusted epoch clock, authorized jobs, authenticated peer scopes
and verified hardware. Never accept a ticket or report directly from a UI.
Each transition commits before returning. An unknown outcome is not retried.
"""
from __future__ import annotations

from contextlib import contextmanager
import json
import sqlite3

if __package__:
    from . import management_dispatch as dispatch
else:
    import management_dispatch as dispatch


_REASONS = {
    "offline_or_unknown": "机器离线或连接状态未知",
    "unverified_project_or_backend": "项目、执行 Agent 或授权未核实",
    "dependency_mismatch": "依赖版本不匹配",
    "stale_or_missing_evidence": "快照或环境核验缺失、过期",
    "unknown_load": "CPU 负载或可用内存未知",
    "load_or_ram_limit": "CPU 负载过高或可用内存不足",
    "process_conflict_or_unknown": "存在任务冲突或进程状态不明",
    "gpu_unavailable": "缺少可靠的 GPU 数据",
    "ambiguous_gpu_identity": "显卡编号不明确",
    "no_confirmed_free_gpu": "没有确认空闲的显卡",
    "insufficient_card_memory": "单卡可用显存不足",
    "outstanding_lease": "已有未结束的租约",
    "compatible": "项目、执行 Agent、依赖和资源均匹配",
}

_STATES = {
    "registered": "仅供选机参考，尚未预留资源",
    "reserved": "已预留，准入前须重新核验状态",
    "admitted": "已准入，等待核对执行端回执，不重发任务",
    "review_required": "租约超时或时钟异常，冻结原归属，等待人工复核",
    "completed": "已核对完成回执",
    "failed": "已核对失败回执，不自动重试",
}


def panel(db: sqlite3.Connection, task_id: str, machines: list[dict], *, now: int) -> dict:
    """Project only display fields. Never expose a lease token or a launch ticket."""
    task = dispatch.status(db, task_id, now=now)
    spec = task["spec"]
    preview = task["state"] == "registered"
    decision = dispatch.recommend(db, task_id, machines, now=now) if preview else task["decision"]
    choice = decision["selected"]
    rows = [{**row, "explanation": _REASONS[row["reason"]]} for row in decision["candidates"]]
    why = "没有满足要求的机器，请检查各候选的排除原因。"
    if choice:
        count = sum(row["eligible"] for row in rows)
        why = (f'{len(rows)} 台中有 {count} 台符合要求。{choice["host"]} 排名第一，'
               f'CPU 负载 {choice["load_percent"]}%，可用内存 {choice["ram_free_mib"]} MiB')
        if spec["vram_mib"]:
            why += f'，GPU {choice["gpu_index"]} 可用显存 {choice["vram_free_mib"]} MiB'
        why += "。"
    return {
        "version": 1, "read_only": True, "task_id": task_id, "state": task["state"],
        "message": _STATES[task["state"]], "project": spec["project"], "backend": spec["job"]["backend"],
        "job_id": spec["job"]["id"], "occurrence": spec["occurrence"],
        "requirements": spec["requires"], "ram_mib": spec["ram_mib"], "vram_mib": spec["vram_mib"],
        "decision_source": "preview" if preview else "reservation", "decision_at": now if preview else task["leased_at"],
        "ranking": "先按低 CPU 负载，再按单卡可用显存、可用内存从高到低，最后按机器编号排序",
        "recommended": choice["host"] if choice else None, "explanation": why, "candidates": rows,
        "owner": task["owner"], "worker": task["worker"], "expires_at": task["expires_at"],
        "admitted_at": task["admitted_at"], "receipt": task["receipt"], "finished_at": task["finished_at"],
    }


@contextmanager
def _write(db):
    # Never take ownership of an existing application transaction.
    if db.in_transaction:
        raise RuntimeError("a dedicated idle connection is required")
    db.execute("BEGIN IMMEDIATE")
    try:
        yield
        db.execute("COMMIT")
    except BaseException:
        if db.in_transaction:
            db.execute("ROLLBACK")
        raise


def _scope(source):
    return {k: dispatch._id(source.get(k)) for k in ("host", "worker", "project", "backend")}


def _ticket(task):
    selected = task["decision"]["selected"]
    spec = task["spec"]
    return {
        "task_id": task["task_id"], "lease_id": task["lease_id"],
        "scope": {"host": task["owner"], "worker": task["worker"],
                  "project": spec["project"], "backend": spec["job"]["backend"]},
        "spec": spec, "admitted_at": task["admitted_at"], "expires_at": task["expires_at"],
        "gpu_index": selected.get("gpu_index"), "sampled_at": selected["sampled_at"],
        "verified_at": selected["verified_at"],
    }


def admit_once(db: sqlite3.Connection, task_id: str, *, lease_id: str, machine: dict,
               job: dict, now: int) -> dict:
    """Controller. Only a fresh admission returns a ticket, never a reconnect."""
    with _write(db):
        dispatch.admit(db, task_id, lease_id=lease_id, machine=machine, job=job, now=now)
        ticket = _ticket(dispatch.status(db, task_id, now=now))
    return ticket


def initialize_worker(db: sqlite3.Connection) -> None:
    """Add one table to a caller-selected worker ledger, independent of the controller."""
    with _write(db):
        db.execute("""CREATE TABLE IF NOT EXISTS management_worker_receipts (
            task_id TEXT PRIMARY KEY, host TEXT NOT NULL, lease_id TEXT NOT NULL UNIQUE,
            ticket TEXT NOT NULL, claimed_at INTEGER NOT NULL, finished_at INTEGER,
            outcome TEXT CHECK(outcome IN ('completed','failed')), receipt TEXT UNIQUE)""")
        db.execute("""CREATE UNIQUE INDEX IF NOT EXISTS management_worker_busy
            ON management_worker_receipts(host) WHERE outcome IS NULL""")


def claim_once(db: sqlite3.Connection, ticket: dict, *, machine: dict, job: dict, now: int) -> bool:
    """Worker. Only True denotes a NEW durable claim. Never rerun after a lost acknowledgement."""
    with _write(db):
        spec = ticket["spec"]
        check = dispatch._evaluate(spec, machine, dispatch._time(now))
        if (not check["eligible"] or _scope(machine) != ticket["scope"] or dispatch._job(job) != spec["job"]
                or check.get("gpu_index") != ticket["gpu_index"]
                or any(dispatch._epoch(check[k]) < dispatch._epoch(ticket[k]) for k in ("sampled_at", "verified_at"))
                or not dispatch._time(ticket["admitted_at"]) <= now < dispatch._time(ticket["expires_at"])):
            raise ValueError("expired or mismatched worker claim")
        task_id = dispatch._id(ticket["task_id"])
        payload = json.dumps(ticket, sort_keys=True, allow_nan=False)
        fresh = db.execute("""INSERT INTO management_worker_receipts(task_id,host,lease_id,ticket,claimed_at)
            VALUES (?,?,?,?,?) ON CONFLICT(task_id) DO NOTHING""",
            (task_id, check["host"], dispatch._id(ticket["lease_id"]), payload, now)).rowcount == 1
        if not fresh and db.execute("SELECT ticket FROM management_worker_receipts WHERE task_id=?",
                                    (task_id,)).fetchone()[0] != payload:
            raise ValueError("conflicting task binding")
    return fresh


def read_receipt(db: sqlite3.Connection, task_id: str, *, scope: dict) -> dict | None:
    """Worker. Reconnection only reads existing metadata, even after expiry."""
    expected = _scope(scope)
    row = db.execute("""SELECT ticket,claimed_at,finished_at,outcome,receipt
        FROM management_worker_receipts WHERE task_id=?""", (dispatch._id(task_id),)).fetchone()
    if row is None:
        return None
    ticket = json.loads(row[0])
    if ticket["scope"] != expected:
        raise ValueError("wrong worker scope")
    return dict(ticket=ticket, claimed_at=row[1], finished_at=row[2], outcome=row[3], receipt=row[4])


def record_result(db: sqlite3.Connection, task_id: str, *, scope: dict, lease_id: str,
                  outcome: str, receipt: str, now: int) -> dict:
    """Worker. Persist a verified opaque receipt, never an artifact or user prompt."""
    with _write(db):
        prior = read_receipt(db, task_id, scope=scope)
        if (not prior or prior["ticket"]["lease_id"] != dispatch._id(lease_id)
                or not prior["claimed_at"] <= dispatch._time(now) < prior["ticket"]["expires_at"]
                or outcome not in ("completed", "failed") or prior["outcome"] is not None):
            raise ValueError("unknown, expired or duplicate result")
        db.execute("""UPDATE management_worker_receipts SET finished_at=?,outcome=?,receipt=?
            WHERE task_id=?""", (now, outcome, dispatch._id(receipt), task_id))
        result = read_receipt(db, task_id, scope=scope)
    return result


def reconcile(db: sqlite3.Connection, task_id: str, *, scope: dict, report: dict | None, now: int) -> str:
    """Controller. Bind an authenticated peer's receipt to the original task exactly once."""
    with _write(db):
        task = dispatch.status(db, task_id, now=now)
        state = task["state"]
        if state in ("registered", "reserved"):
            raise ValueError("no admission to reconcile")
        ticket = _ticket(task)
        if _scope(scope) != ticket["scope"] or (report is not None and report.get("ticket") != ticket):
            raise ValueError("wrong result binding")
        if not report or state == "review_required" or report["outcome"] is None:
            return state
        observed = dispatch._time(report["finished_at"])
        if not ticket["admitted_at"] <= dispatch._time(report["claimed_at"]) <= observed <= now:
            raise ValueError("invalid receipt times")
        if state in ("completed", "failed"):
            if state != report["outcome"] or task["receipt"] != report["receipt"] or observed > task["finished_at"]:
                raise ValueError("conflicting terminal receipt")
            return state
        dispatch.finish(db, task_id, host=task["owner"], worker=task["worker"], lease_id=task["lease_id"],
                        outcome=report["outcome"], receipt=report["receipt"], now=now)
        return report["outcome"]
