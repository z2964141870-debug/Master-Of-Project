"""Offline, disposable file-organization rehearsal, never a production executor.

Only the fixed synthetic files below can be moved. No existing root, project,
command, route, provider or reviewer store is accepted. ReviewStore approves
the preview document only. Its active revision alone cannot authorize a move.
"""
from __future__ import annotations

import base64
from contextlib import ExitStack
from copy import deepcopy
import ctypes
import hashlib
import os
from pathlib import Path
import stat
import sys
from tempfile import TemporaryDirectory
import uuid

if __package__ and __package__.startswith("server."):
    from .. import execution_install as files
    from ..management_review import utc_now
    from ..management_review_store import ReviewStore
else:
    import execution_install as files
    from management_review import utc_now
    from management_review_store import ReviewStore


_NAMES = ("notes.txt", "metrics.csv", "plot.txt")
_GUARD = "inbox/untouched.txt"
_REVIEWER = "fixture-reviewer"


def _digest(value: dict) -> str:
    return hashlib.sha256(files._json_bytes(value)).hexdigest()


def _identity(info: os.stat_result) -> tuple[int, int]:
    return info.st_dev, info.st_ino


def _rename_no_replace(source_fd: int, name: str, destination_fd: int) -> None:
    # Adapted from AgentsDock agent_server.configure_atomic_workspace_rename
    # and atomic_rename_workspace_entry. Separate directory descriptors here.
    # Importing the entire live server would initialize unrelated runtime state.
    libc = ctypes.CDLL(None, use_errno=True)
    if sys.platform.startswith("linux"):
        rename, flag = getattr(libc, "renameat2", None), 1
    elif sys.platform == "darwin":
        rename, flag = getattr(libc, "renameatx_np", None), 0x00000004
    else:
        raise NotImplementedError("atomic exclusive rename is unavailable")
    if rename is None:
        raise NotImplementedError("atomic exclusive rename is unavailable")
    rename.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
    rename.restype = ctypes.c_int
    encoded = os.fsencode(name)
    if rename(source_fd, encoded, destination_fd, encoded, flag):
        error = ctypes.get_errno()
        raise OSError(error, os.strerror(error))


class Rehearsal:
    """One preview per action. Both organization and recovery need fresh confirmation."""

    def __init__(self):
        self._temp = TemporaryDirectory(prefix="synthetic-organizer-")
        self._root = Path(self._temp.name).resolve()
        self._host = "fixture-" + uuid.uuid4().hex
        self._dirs = {}
        for name in ("", "inbox", "archive", "backup", "control"):
            path = self._root / name
            files._ensure_directory(path, private=True)
            self._dirs[name] = _identity(path.lstat())
        self._review = ReviewStore(self._root / "control" / "reviews", host=self._host,
                                   caretaker="fixture-caretaker")
        for name in (*_NAMES, "untouched.txt"):
            files._atomic_write(self._root / "inbox" / name, f"synthetic {name}\n".encode())
        self._baseline = self._tree()
        self._expected = deepcopy(self._baseline)
        self._state = "new"
        self._events = []
        self._preview = self._approved = None
        self._moved = []

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self._temp.cleanup()

    def _check_dirs(self, *, audit_only: bool = False):
        for name, expected in self._dirs.items():
            if audit_only and name not in ("", "control"):
                continue
            path = files._path(self._root / name)
            files._owned_directory(path, private=True)
            if _identity(path.lstat()) != expected:
                raise RuntimeError("fixture directory replaced")

    def _tree(self) -> dict:
        self._check_dirs()
        result = {}
        for folder in ("inbox", "archive"):
            for entry in sorted((self._root / folder).iterdir()):
                if entry.name not in _NAMES and f"{folder}/{entry.name}" != _GUARD:
                    raise RuntimeError("unexpected entry in fixture")
                info = entry.lstat()
                if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
                    raise PermissionError("unexpected file type or extra link")
                data, mode = files._read_file(entry, private=True)
                after = entry.lstat()
                if _identity(info) != _identity(after) or info.st_ctime_ns != after.st_ctime_ns:
                    raise RuntimeError("fixture changed during inspection")
                result[f"{folder}/{entry.name}"] = {
                    "device": info.st_dev, "inode": info.st_ino, "mode": mode,
                    "mtime_ns": info.st_mtime_ns, "size": len(data), "sha256": hashlib.sha256(data).hexdigest(),
                }
        return result

    def _check_tree(self):
        if self._tree() != self._expected:
            raise RuntimeError("fixture differs from approved state")

    def _record(self, event: str, **fields):
        row = dict(at=utc_now(), event=event, **fields)
        if self._preview:
            row.update(plan=self._preview["sha256"], review_revision=self._preview["review_revision"])
        self._events.append(row)
        self._check_dirs(audit_only=True)
        files._atomic_write(self._root / "control" / "events.json", files._json_bytes(self._events))

    def report(self) -> dict:
        """Export metadata only. Never export the saved file contents or temporary path."""
        self._check_dirs(audit_only=True)
        try:
            tree = self._tree()
        except (OSError, RuntimeError, ValueError):
            tree = None
        return dict(synthetic_only=True, phase=self._state, events=deepcopy(self._events),
                    reviews=self._review.status()["history"], tree=tree,
                    original_restored=tree == self._baseline if tree is not None else None,
                    guard_unchanged=tree.get(_GUARD) == self._baseline[_GUARD] if tree is not None else None)

    def preview(self, action: str) -> dict:
        if action == "organize" and self._state == "new":
            names, src, dst = _NAMES, "inbox", "archive"
        elif action == "restore" and self._state in ("organized", "stopped") and self._moved:
            names, src, dst = reversed(self._moved), "archive", "inbox"
        else:
            raise ValueError("no eligible action")
        try:
            self._check_tree()
        except (OSError, RuntimeError, ValueError) as error:
            self._state = "stopped"
            self._record("stopped", action=action, error=type(error).__name__, remaining_in_archive=list(self._moved))
            raise
        items = [{"path": f"/{src}/{name}", "destination": f"/{dst}/{name}",
                  **self._expected[f"{src}/{name}"]} for name in names]
        document = dict(host=self._host, caretaker_id="fixture-caretaker", task_id="fixture-organization",
                        revision=uuid.uuid4().hex, project="synthetic-only", action=action, items=items,
                        affected_bytes=sum(item["size"] for item in items), guard=_GUARD,
                        before_sha256=_digest(self._expected), restore_order="reverse", overwrite=False)
        digest = _digest(document)
        revision = self._review.submit(document, task_id=document["task_id"], receipt="fixture/" + digest,
                                       base=self._review.status()["head"])
        self._preview = dict(document=document, sha256=digest, review_revision=revision)
        self._state = "pending"
        self._record("preview", action=action, count=len(items), affected_bytes=document["affected_bytes"])
        return deepcopy(self._preview)

    def approve(self, preview: dict, *, actor: str, confirmation: str):
        """Simulate a separate reviewer's explicit, action-specific decision."""
        self._check_dirs()
        if (self._state != "pending" or actor != _REVIEWER or preview != self._preview
                or confirmation != f'APPROVE {preview["document"]["action"]} {preview["sha256"]}'
                or _digest(preview["document"]) != preview["sha256"]):
            self._record("approval_denied")
            raise PermissionError("explicit fixture reviewer confirmation required for this plan")
        self._review.approve(preview["review_revision"], confirmation)
        self._record("approved", actor=actor)
        self._approved = deepcopy(preview)
        self._state = "approved"

    def _backup(self, name: str):
        self._check_tree()
        here = self._root / "inbox" / name
        snapshot = files._snapshot(here)
        expected = self._baseline[f"inbox/{name}"]
        if not snapshot["exists"] or snapshot["sha256"] != expected["sha256"] or snapshot["mode"] != expected["mode"]:
            raise RuntimeError("snapshot input changed")
        files._atomic_write(self._root / "backup" / name, base64.b64decode(snapshot["data"], validate=True))

    def _verify_backup(self, name: str):
        saved = self._root / "backup" / name
        if not stat.S_ISREG(saved.lstat().st_mode):
            raise PermissionError("unsafe snapshot")
        data, _ = files._read_file(saved, private=True)
        if hashlib.sha256(data).hexdigest() != self._baseline[f"inbox/{name}"]["sha256"]:
            raise RuntimeError("snapshot corrupted")

    def _move(self, src: str, dst: str, name: str):
        with ExitStack() as stack:
            descriptors = []
            for folder in (src, dst):
                fd = os.open(self._root / folder, os.O_RDONLY | os.O_NOFOLLOW | os.O_DIRECTORY)
                stack.callback(os.close, fd)
                if _identity(os.fstat(fd)) != self._dirs[folder]:
                    raise RuntimeError("folder identity changed")
                descriptors.append(fd)
            self._check_tree()
            _rename_no_replace(descriptors[0], name, descriptors[1])
            self._expected[f"{dst}/{name}"] = self._expected.pop(f"{src}/{name}")
            if src == "inbox":
                self._moved.append(name)
            else:
                self._moved.pop()
            for fd in descriptors:
                os.fsync(fd)
            self._check_tree()

    def execute(self, preview: dict):
        self._check_dirs(audit_only=True)
        if self._state != "approved" or preview != self._approved or _digest(preview["document"]) != preview["sha256"]:
            self._record("execution_denied")
            raise PermissionError("no unused confirmation for this exact plan")
        approved, self._approved = self._approved, None
        self._state = "executing"
        doc = approved["document"]
        action = doc["action"]
        try:
            self._check_dirs()
            revision = approved["review_revision"]
            status = self._review.status()
            if (status["active"] != revision or status["head"] != revision or status["pending"] is not None
                    or self._review.source(revision) != doc):
                raise PermissionError("approval no longer matches")
            self._record("checking", action=action)
            self._check_tree()
            if _digest(self._expected) != doc["before_sha256"]:
                raise RuntimeError("stale approval")
            if action == "organize":
                names, src, dst = list(_NAMES), "inbox", "archive"
                for name in names:
                    self._backup(name)
            else:
                names, src, dst = list(reversed(self._moved)), "archive", "inbox"
            for name in names:
                self._verify_backup(name)
            self._record("snapshot_verified", count=len(names))
            for name in names:
                self._record("moving", source=f"{src}/{name}", destination=f"{dst}/{name}")
                self._verify_backup(name)
                self._move(src, dst, name)
                self._record("moved", name=name)
            self._state = "organized" if action == "organize" else "restored"
            self._record(self._state, tree_sha256=_digest(self._expected))
        except Exception as error:
            self._state = "stopped"
            self._record("stopped", action=action, error=type(error).__name__, remaining_in_archive=list(self._moved))
            raise
