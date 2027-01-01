"""Private, reviewer-side project index for one machine.

Run only on the reviewer's computer, outside any directory available to the
caretaker. The local process is the authority. Never expose this object as
a remote command handler. Only submit() accepts a remote *document*, with
identity, task and receipt checked separately by the caller. No project path
is opened. Approval activates an index, never operating permissions.

    store = ReviewStore(private_directory, host="lab", caretaker="lab-manager")
    first = store.submit(draft, task_id="T1", receipt="inbox/receipt-1")
    store.return_for_revision(first, "Missing evidence for entry 7")
    next_id = store.submit(revised, task_id="T2", receipt="inbox/receipt-2", base=first)
    preview = store.entries(next_id)
    # After independent review only
    store.approve(next_id, "Checked all entries against the scan")
    active = store.entries()
"""
from __future__ import annotations

from contextlib import contextmanager
import fcntl
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
from typing import Any, Iterator

if __package__:
    from . import execution_install as files
    from .management_review import ReviewLedger, stable_item_id, utc_now
else:
    import execution_install as files
    from management_review import ReviewLedger, stable_item_id, utc_now


def _text(value: str) -> str:
    if not isinstance(value, str) or not value.strip() or value != value.strip() or "\x00" in value:
        raise ValueError("missing or invalid review field")
    return value


def _encode(value: Any) -> bytes:
    raw = json.dumps(value, sort_keys=True, allow_nan=False, ensure_ascii=False, separators=(",", ":")).encode()
    if len(raw) > files.MAX_CONFIG_BYTES:
        raise ValueError("review record exceeds private storage limit")
    return raw


def _check_items(document: dict) -> None:
    items = document.get("items")
    if not isinstance(items, list) or not items:
        raise ValueError("expected a non-empty snapshot")
    if document.get("isolated_test") or document.get("acceptance_status") not in (None, "pending_main_thread_review"):
        raise ValueError("draft is not pending independent review")
    if {"actor", "approved", "decision", "active_revision_id", "user_corrections"} & document.keys():
        raise ValueError("caretaker cannot supply review state")
    seen = set()
    for item in items:
        if not isinstance(item, dict):
            raise ValueError("invalid item")
        path = _text(item.get("path"))
        if (not path.startswith("/") or path.startswith("//") or str(PurePosixPath(path)) != path
                or ".." in PurePosixPath(path).parts or path in seen):
            raise ValueError("duplicate or non-canonical path")
        if ("item_id" in item or item.get("isolated_test") or item.get("deletable")
                or {"user_corrections", "active_revision_id", "decision", "approved"} & item.keys()):
            raise ValueError("untrusted item identity or review state")
        seen.add(path)


def _activation(events: list[dict]) -> tuple[str | None, str | None]:
    """Return the active snapshot ID and the previous effective approval in this chain."""
    previous = {}
    active = approved = None
    for event in events:
        if event["action"] == "approve":
            previous[event["revision"]] = approved
            active = approved = event["revision"]
        elif event["action"] == "rollback":
            if event["target"] not in previous:
                raise ValueError("unrecognized rollback target")
            approved, active = event["target"], event["revision"]
        elif event["action"] == "withdraw":
            if not active or event["withdrawn"] != active or previous[approved] is not None:
                raise ValueError("invalid withdrawal journal entry")
            previous.clear()
            active = approved = None
    return active, previous.get(approved)


class ReviewStore:
    """Append-only decisions with a separate active pointer and immutable snapshot files."""

    def __init__(self, directory: str | Path, *, host: str, caretaker: str):
        self.root = files._path(directory)
        self.binding = {"version": 1, "host": _text(host), "caretaker_id": _text(caretaker)}
        self.index = self.root / "review.json"
        files._ensure_directory(self.root, private=True)
        with self._locked(initialize=True):
            pass

    @contextmanager
    def _locked(self, *, initialize: bool = False) -> Iterator[dict]:
        files._owned_directory(files._path(self.root), private=True)
        descriptor = os.open(self.root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
            if initialize and not self.index.exists():
                if any(self.root.iterdir()):
                    raise ValueError("use a dedicated empty review directory")
                files._atomic_write(self.index, _encode({**self.binding, "history": []}))
            raw, _ = files._read_file(self.index, private=True)
            state = json.loads(raw)
            if any(state.get(k) != self.binding[k] for k in ("host", "caretaker_id")):
                raise ValueError("review store belongs to another machine or caretaker")
            events = state["history"]
            # V1 readers ignore withdrawal events and would expose a revoked index.
            # Fail closed on downgrade. No migration is needed for untouched journals.
            version = 2 if any(e["action"] == "withdraw" for e in events) else 1
            if type(state.get("version")) is not int or state["version"] != version:
                raise ValueError("unsupported or inconsistent review journal version")
            self.binding["version"] = version
            head = events[-1] if events else {}
            active, previous = _activation(events)
            pending = head.get("action") in ("submit", "correct")
            yield {"head": head.get("revision"), "pending": head.get("revision") if pending else None,
                   "active": active, "history": events, "rollback_target": None if pending else previous,
                   "can_withdraw": active is not None and previous is None and not pending}
        finally:
            os.close(descriptor)

    def status(self) -> dict:
        with self._locked() as status:
            return status

    def _save(self, state: dict, *, action: str, revision: str, actor: str, reason: str, **extra: Any) -> None:
        event = {"at": utc_now(), "action": action, "revision": revision,
                 "actor": actor, "reason": _text(reason), **extra}
        # Publish the event only after the referenced snapshot is durable.
        binding = {**self.binding, "version": 2 if action == "withdraw" else self.binding["version"]}
        files._atomic_write(self.index, _encode({**binding, "history": [*state["history"], event]}))
        self.binding = binding

    def _read_snapshot(self, digest: str) -> dict:
        if len(digest) != 64 or any(c not in "0123456789abcdef" for c in digest):
            raise ValueError("invalid review snapshot identifier")
        raw, _ = files._read_file(self.root / (digest + ".json"), private=True)
        if hashlib.sha256(raw).hexdigest() != digest:
            raise ValueError("review snapshot digest mismatch")
        return json.loads(raw)

    def _source(self, state: dict, revision: str) -> dict:
        # A correction of a rollback refers to the restored source, which
        # may differ from the most recent submission in chronological order.
        for event in reversed(state["history"]):
            if event["revision"] != revision:
                continue
            if event["action"] == "submit":
                return self._read_snapshot(event["source_sha256"])
            if event["action"] == "rollback":
                revision = event["target"]
            elif event["action"] == "correct":
                revision = event["base"]
        raise KeyError(revision)

    def source(self, revision: str) -> dict:
        """Return the original normalized submission including its scope and evidence."""
        with self._locked() as state:
            return self._source(state, revision)

    def _snapshot(self, state: dict, revision: str) -> dict:
        for e in state["history"]:
            if e["revision"] == revision and "sha256" in e:
                data = self._read_snapshot(e["sha256"])
                if data["machine"] != self.binding["host"] or data["active_revision_id"] != revision:
                    raise ValueError("snapshot binding mismatch")
                return data
        raise KeyError(revision)

    def _ledger(self, state: dict, revision: str | None) -> ReviewLedger:
        if revision is None:
            return ReviewLedger(self.binding["host"])
        return ReviewLedger.from_dict(self._snapshot(state, revision))

    def _record(self, state: dict, action: str, ledger: ReviewLedger, **extra: Any) -> str:
        row = ledger.revisions[-1]
        # Store each revision once. The journal retains all links to earlier revisions.
        snapshot = ReviewLedger(ledger.machine, [row]).to_dict()
        raw = _encode(snapshot)
        digest = hashlib.sha256(raw).hexdigest()
        files._atomic_write(self.root / (digest + ".json"), raw)
        self._save(state, action=action, revision=row.revision_id, actor=row.actor, reason=row.reason,
                   base=row.parent_revision_id, sha256=digest, **extra)
        return row.revision_id

    def entries(self, revision: str | None = None) -> list[dict]:
        """With no argument, only show the last approved index."""
        with self._locked() as state:
            target = state["active"] if revision is None else revision
            return self._ledger(state, target).effective_entries() if target is not None else []

    def submit(self, document: dict, *, task_id: str, receipt: str, base: str | None = None) -> str:
        """Import a complete snapshot. A retry of the same delivery returns its original ID."""
        task_id, receipt = _text(task_id), _text(receipt)
        raw = _encode(document)
        document = json.loads(raw)
        if not isinstance(document, dict):
            raise ValueError("expected a JSON object")
        if (document.get("host") != self.binding["host"] or document.get("caretaker_id") != self.binding["caretaker_id"]
                or document.get("task_id") != task_id):
            raise ValueError("wrong machine, caretaker or task")
        version = _text(document.get("revision"))
        _check_items(document)
        digest = hashlib.sha256(raw).hexdigest()
        with self._locked() as state:
            for e in state["history"]:
                if e.get("source_version") == version:
                    if e["source_sha256"] == digest and e["base"] == base and e["receipt"] == receipt:
                        return e["revision"]
                    raise ValueError("source version has already been used")
            if state["pending"] or base != state["head"]:
                raise ValueError("pending review or stale base")
            ledger = self._ledger(state, base)
            ledger.submit_snapshot(document["items"], reason=version)
            files._atomic_write(self.root / (digest + ".json"), raw)
            return self._record(state, "submit", ledger, task_id=task_id, receipt=receipt,
                                source_version=version, source_sha256=digest)

    def correct(self, revision: str, path: str, patch: dict, reason: str) -> str:
        """Record a user correction as a fresh draft requiring review."""
        if not patch or patch.keys() - {"role", "candidate_topic", "primary_category", "shared_references",
                                       "pending_confirmation", "pending_reason"}:
            raise ValueError("only classification fields may be corrected")
        with self._locked() as state:
            if _text(revision) != state["head"] or revision not in (state["pending"], state["active"]):
                raise ValueError("stale or returned revision")
            ledger = self._ledger(state, revision)
            ledger.correct(stable_item_id(ledger.machine, path), patch, reason=_text(reason))
            return self._record(state, "correct", ledger, path=path)

    def _decide(self, revision: str, action: str, reason: str) -> None:
        with self._locked() as state:
            if _text(revision) != state["pending"]:
                raise ValueError("decision requires the current pending revision")
            self._snapshot(state, revision)
            if action == "approve":
                self._source(state, revision)
            self._save(state, action=action, revision=revision, actor="reviewer", reason=reason)

    def return_for_revision(self, revision: str, reason: str) -> None:
        self._decide(revision, "return", reason)

    def approve(self, revision: str, reason: str) -> None:
        self._decide(revision, "approve", reason)

    def withdraw(self, revision: str, *, base: str, reason: str) -> str:
        """Undo the first effective approval without deleting any prior revision."""
        with self._locked() as state:
            if (not state["can_withdraw"] or _text(base) != state["head"]
                    or _text(revision) != state["active"]):
                raise ValueError("withdrawal requires the current head and first active approval with no pending draft")
            self._source(state, revision)
            ledger = self._ledger(state, base)
            if base != revision:
                self._snapshot(state, revision)
            ledger.withdraw(reason=_text(reason))
            return self._record(state, "withdraw", ledger, withdrawn=revision)

    def rollback(self, revision: str, *, base: str, reason: str) -> str:
        """Create an active recovery revision only from the preceding effective approval."""
        with self._locked() as state:
            if state["pending"] or _text(base) != state["head"]:
                raise ValueError("pending review or stale base")
            if _text(revision) != state["rollback_target"]:
                raise ValueError("rollback requires the preceding effective approval")
            self._source(state, revision)
            ledger = self._ledger(state, base)
            if base != revision:
                ledger.revisions.extend(self._ledger(state, revision).revisions)
            ledger.rollback(revision, reason=_text(reason))
            return self._record(state, "rollback", ledger, target=revision)
