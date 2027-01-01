"""Trusted local panel adapter. Reads pinned evidence, optionally undoes one approval.

Run as an isolated process with an absolute manifest path. Input is never
interpreted as a command, path in a submission, or a new approval.
"""
from __future__ import annotations

from argparse import Namespace
from datetime import datetime
import hashlib
import json
import re
import stat
import sys

if __package__:
    from .management_reconciliation import build_review_preview
    from .management_reviewer import _ExistingStore, _read, _revision, files
    from .management_review import stable_item_id
else:
    from management_reconciliation import build_review_preview
    from management_reviewer import _ExistingStore, _read, _revision, files
    from management_review import stable_item_id


_ID = ("host", "caretaker_id", "task_id", "revision")
_VERSION = re.compile(r"phase-([0-9]+)-v([0-9]+)")


def _require(valid):
    if not valid:
        raise ValueError("invalid local review data")


def _json(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False)


def _unique(pairs):
    result = dict(pairs)
    _require(len(result) == len(pairs))
    return result


def _document(path, digest=None):
    path = files._path(path)
    _require(stat.S_ISREG(path.lstat().st_mode))
    raw, _ = files._read_file(path, private=True)
    if digest is not None:
        _require(hashlib.sha256(raw).hexdigest() == digest)
    data = json.loads(raw.decode("utf-8"), object_pairs_hook=_unique)
    _require(isinstance(data, dict))
    return data


def _subset(document, fields):
    return {k: document[k] for k in fields}


def _snapshot(store, state, revision, bindings, *, recovering=False):
    source = store._source(state, revision)
    version = source["revision"]
    bound = bindings[version]
    _require(_VERSION.fullmatch(version) and set(bound) == {
        "registry", "registryDigest", "dir", "previewDigest", "taskDigest", "receiptDigest"})
    _require(all(re.fullmatch(r"[0-9a-f]{64}", bound[k + "Digest"]) for k in ("registry", "preview", "task", "receipt")))
    directory = files._path(bound["dir"])
    files._owned_directory(directory, private=True)
    _require(re.fullmatch(r"trial-[0-9]+-v[0-9]+", directory.name))
    registry = _document(bound["registry"], bound["registryDigest"])
    match = _VERSION.fullmatch(registry["revision"])
    _require(match and registry["host"] == source["host"] == store.binding["host"]
             and registry["caretaker_id"] == source["caretaker_id"] == store.binding["caretaker_id"]
             and not registry.get("isolated_test"))
    preview, task, receipt = (_document(directory / (k + ".json"), bound[k + "Digest"])
                              for k in ("preview", "task", "receipt"))
    _require(all(task[k] == receipt[k] == source[k] for k in _ID)
             and task["parent"] == source["parent"] and task["parent"] != version
             and type(task["row_count"]) is int and task["row_count"] == len(source["items"])
             and task["source_time"] == source["scan_source"]["generated_at"]
             and files._json_bytes(task["scope"]) == files._json_bytes(source["scan_source"]["scope"])
             and type(receipt["rc"]) is int and receipt["rc"] == 0 and receipt["status"] == "SUCCESS"
             and type(receipt["size"]) is int and receipt["size"] > 0
             and datetime.fromisoformat(receipt["finished_at"].replace("Z", "+00:00"))
             >= datetime.fromisoformat(task["issued_at"].replace("Z", "+00:00")))

    ledger = store._ledger(state, revision)
    if recovering:
        # Model exactly what ReviewLedger.rollback would restore, including newer user locks.
        current = store._ledger(state, state["head"])
        current.revisions.extend(ledger.revisions)
        current.rollback(revision, reason="panel preflight")
        ledger = current
    original = [dict(row, item_id=stable_item_id(source["host"], row["path"])) for row in source["items"]]
    _require(files._json_bytes(ledger.effective_entries()) == files._json_bytes(original))
    regenerated = build_review_preview(source, registry_revision=registry["revision"],
                                       response_sha256=receipt["response_sha256"])
    _require(files._json_bytes(preview) == files._json_bytes(regenerated))
    safe_task = _subset(task, (*_ID, "parent", "issued_at", "source_time", "row_count", "scope"))
    safe_task.update(request="本机复核", scope=regenerated["scan_source"]["scope"])
    # A navigation hint for the native client, derived only from pinned bytes.
    # Never expose a provider conversation id, project prompt or raw session id.
    session = task.get("source_session")
    if isinstance(session, str) and re.fullmatch(r"sess_[0-9a-f]{16}", session):
        safe_task["source_session_sha256"] = hashlib.sha256(session.encode("ascii")).hexdigest()
    safe_receipt = _subset(receipt, (*_ID, "finished_at", "rc", "status", "size", "response_sha256"))
    return dict(version=version, registryPath=f"evidence/phase-{match[1]}-reconciliation-v{match[2]}.json",
                previewPath=f"evidence/{directory.name}/preview.json", registry=_json(registry),
                preview=_json(regenerated), task=_json(safe_task), receipt=_json(safe_receipt))


def _history(state):
    versions, submissions, decisions = {}, {}, []
    for event in state["history"]:
        key, action = event["revision"], event["action"]
        if action == "submit":
            versions[key] = event["source_version"]
            submissions[versions[key]] = key
        elif action == "correct":
            versions[key] = versions[event["base"]]
        elif action in ("withdraw", "rollback"):
            versions[key] = versions[event["withdrawn" if action == "withdraw" else "target"]]
        if action in ("approve", "return", "withdraw", "rollback") and event["actor"] == "reviewer":
            decisions.append(dict(_subset(event, ("at", "action", "revision", "reason")), version=versions[key]))
    return submissions, decisions


def _changes(store, state, revision, submissions):
    source = store._source(state, revision)
    base = submissions.get(source.get("parent"))
    if not base:
        return None
    prior = store._source(state, base)
    if (any(prior.get(k) != source[k] for k in _ID[:-1]) or prior.get("scan_source") != source["scan_source"]
            or any(not isinstance(row.get("basis"), str) for row in prior["items"])):
        return None
    diff = _read(store, state, Namespace(action="diff", revision=revision, base=base, summary=False))
    previous = {r["path"]: r["basis"] for r in store._ledger(state, base).effective_entries()}
    current = {r["path"]: r["basis"] for r in source["items"]}
    rows = [{"path": c["path"], "fields": c["fields"], "before": previous[c["path"]], "after": current[c["path"]]}
            for c in diff["changed"]]
    return {**diff["counts"], "rows": rows}


def _panel(store, state, bindings):
    submissions, decisions = _history(state)
    selected = state["active"] or state["pending"]
    return dict(host=store.binding["host"], caretaker=store.binding["caretaker_id"],
                head=state["head"], active=state["active"], pending=state["pending"],
                target=state["rollback_target"], canWithdraw=state["can_withdraw"], decisions=decisions,
                snapshot=_snapshot(store, state, selected, bindings) if selected else None,
                changes=_changes(store, state, selected, submissions) if selected else None)


def _run(args):
    _require(len(args) == 1 or len(args) == 7 and args[1] == "undo")
    manifest = _document(args[0])
    _require(set(manifest) == {"host", "caretaker", "store", "bindings"} and isinstance(manifest["bindings"], dict))
    bindings = manifest["bindings"]
    store = _ExistingStore(manifest["store"], manifest["host"], manifest["caretaker"])
    with store._locked() as state:
        panel = _panel(store, state, bindings)
        if len(args) == 1:
            return panel
        _require(args[5:] == [panel["host"], panel["caretaker"]])
        head, active = _revision(args[2]), _revision(args[3])
        target = None if args[4] == "none" else _revision(args[4])
        _require(head == state["head"] and active == state["active"] and not state["pending"]
                 and target == state["rollback_target"] and (bool(target) or state["can_withdraw"]))
        if target:
            _snapshot(store, state, target, bindings, recovering=True)
    # The store checks the head and approval chain again under its write lock.
    if target:
        store.rollback(target, base=head, reason="本机复核面板撤销至上一批准版")
    else:
        store.withdraw(active, base=head, reason="本机复核面板撤回首次批准")
    with store._locked() as state:
        return _panel(store, state, bindings)


def main():
    try:
        result = _json(_run(sys.argv[1:]))
        sys.stdout.buffer.write(result.encode("utf-8") + b"\n")
    except Exception:
        print("Local review unavailable or operation rejected.", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
