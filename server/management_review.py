"""Small, durable review contract for the StarWharf project index.

The machine scanner remains read-only.  This module models the separate review
layer used by a caretaker proposal and by a user correction.  Every operation
creates a new revision, so a rejected classification can be inspected and
rolled back without changing the raw scan or silently merging same-named paths.
"""

from __future__ import annotations

from copy import deepcopy
from dataclasses import dataclass
from datetime import datetime, timezone
import hashlib
import json
from typing import Any, Iterable, Mapping
import uuid


REVIEW_SCHEMA_VERSION = 1


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def stable_item_id(machine: str, path: str) -> str:
    """Keep same-named directories separate by binding the ID to the full path."""

    value = f"{machine}\0{path}".encode("utf-8", errors="surrogatepass")
    return f"item_{hashlib.sha256(value).hexdigest()[:24]}"


def _entry_with_id(machine: str, entry: Mapping[str, Any]) -> dict[str, Any]:
    value = deepcopy(dict(entry))
    path = str(value.get("path") or "").strip()
    if not path:
        raise ValueError("review entry requires a path")
    value["path"] = path
    value["item_id"] = str(value.get("item_id") or stable_item_id(machine, path))
    return value


def _revision_id() -> str:
    return f"review_{uuid.uuid4().hex}"


@dataclass(frozen=True)
class ReviewRevision:
    revision_id: str
    parent_revision_id: str | None
    created_at: str
    actor: str
    reason: str
    entries: list[dict[str, Any]]
    manager_proposals: dict[str, dict[str, Any]]
    user_corrections: dict[str, dict[str, Any]]
    rolled_back_from: str | None = None

    def to_dict(self) -> dict[str, Any]:
        return {
            "revision_id": self.revision_id,
            "parent_revision_id": self.parent_revision_id,
            "created_at": self.created_at,
            "actor": self.actor,
            "reason": self.reason,
            "entries": deepcopy(self.entries),
            "manager_proposals": deepcopy(self.manager_proposals),
            "user_corrections": deepcopy(self.user_corrections),
            "rolled_back_from": self.rolled_back_from,
        }


class ReviewLedger:
    """Immutable-style revisions for proposals, corrections and rollback."""

    def __init__(self, machine: str, revisions: Iterable[ReviewRevision] | None = None,
                 active_revision_id: str | None = None) -> None:
        self.machine = str(machine).strip() or "unknown"
        self.revisions: list[ReviewRevision] = list(revisions or [])
        self.active_revision_id = active_revision_id or (self.revisions[-1].revision_id if self.revisions else None)

    @classmethod
    def from_entries(cls, machine: str, entries: Iterable[Mapping[str, Any]], *, actor: str = "scan",
                     reason: str = "initial scan") -> "ReviewLedger":
        normalized = [_entry_with_id(machine, entry) for entry in entries]
        revision = ReviewRevision(
            revision_id=_revision_id(), parent_revision_id=None, created_at=utc_now(),
            actor=actor, reason=reason, entries=normalized,
            manager_proposals={}, user_corrections={},
        )
        return cls(machine, [revision], revision.revision_id)

    @classmethod
    def from_dict(cls, value: Mapping[str, Any]) -> "ReviewLedger":
        if int(value.get("schema_version", 0)) != REVIEW_SCHEMA_VERSION:
            raise ValueError("unsupported review schema")
        revisions = []
        for raw in value.get("revisions", []):
            revisions.append(ReviewRevision(
                revision_id=str(raw["revision_id"]),
                parent_revision_id=raw.get("parent_revision_id"),
                created_at=str(raw.get("created_at") or ""),
                actor=str(raw.get("actor") or "unknown"),
                reason=str(raw.get("reason") or ""),
                entries=deepcopy(list(raw.get("entries") or [])),
                manager_proposals=deepcopy(dict(raw.get("manager_proposals") or {})),
                user_corrections=deepcopy(dict(raw.get("user_corrections") or {})),
                rolled_back_from=raw.get("rolled_back_from"),
            ))
        return cls(str(value.get("machine") or "unknown"), revisions, value.get("active_revision_id"))

    def to_dict(self) -> dict[str, Any]:
        return {
            "schema_version": REVIEW_SCHEMA_VERSION,
            "machine": self.machine,
            "active_revision_id": self.active_revision_id,
            "revisions": [revision.to_dict() for revision in self.revisions],
        }

    def _active(self) -> ReviewRevision:
        if not self.active_revision_id:
            raise ValueError("review ledger has no active revision")
        for revision in self.revisions:
            if revision.revision_id == self.active_revision_id:
                return revision
        raise ValueError("active review revision is missing")

    def _find(self, revision_id: str) -> ReviewRevision:
        for revision in self.revisions:
            if revision.revision_id == revision_id:
                return revision
        raise KeyError(revision_id)

    def effective_entries(self, revision_id: str | None = None) -> list[dict[str, Any]]:
        revision = self._active() if revision_id is None else self._find(revision_id)
        result = []
        for entry in revision.entries:
            item_id = entry["item_id"]
            effective = deepcopy(entry)
            effective.update(revision.manager_proposals.get(item_id, {}))
            # User corrections always win over a caretaker proposal.
            correction = revision.user_corrections.get(item_id, {})
            effective.update(correction)
            # Expanded groups expose the same topic under two field names.
            if "topic" in entry and "candidate_topic" in correction:
                effective["topic"] = correction["candidate_topic"]
            effective["item_id"] = item_id
            result.append(effective)
        return result

    def _append(self, *, actor: str, reason: str, entries: list[dict[str, Any]],
                manager_proposals: dict[str, dict[str, Any]],
                user_corrections: dict[str, dict[str, Any]],
                rolled_back_from: str | None = None) -> str:
        revision = ReviewRevision(
            revision_id=_revision_id(), parent_revision_id=self.active_revision_id,
            created_at=utc_now(), actor=actor, reason=reason, entries=deepcopy(entries),
            manager_proposals=deepcopy(manager_proposals),
            user_corrections=deepcopy(user_corrections), rolled_back_from=rolled_back_from,
        )
        self.revisions.append(revision)
        self.active_revision_id = revision.revision_id
        return revision.revision_id

    def propose(self, item_id: str, patch: Mapping[str, Any], *, reason: str = "manager proposal") -> str:
        current = self._active()
        if not any(entry["item_id"] == item_id for entry in current.entries):
            raise KeyError(item_id)
        proposals = deepcopy(current.manager_proposals)
        proposals[item_id] = {**proposals.get(item_id, {}), **dict(patch)}
        return self._append(
            actor="caretaker", reason=reason, entries=current.entries,
            manager_proposals=proposals, user_corrections=current.user_corrections,
        )

    def correct(self, item_id: str, patch: Mapping[str, Any], *, reason: str = "user correction") -> str:
        current = self._active()
        if not any(entry["item_id"] == item_id for entry in current.entries):
            raise KeyError(item_id)
        corrections = deepcopy(current.user_corrections)
        corrections[item_id] = {**corrections.get(item_id, {}), **dict(patch)}
        return self._append(
            actor="user", reason=reason, entries=current.entries,
            manager_proposals=current.manager_proposals, user_corrections=corrections,
        )

    def submit_snapshot(self, entries: Iterable[Mapping[str, Any]], *, reason: str) -> str:
        """Replace the proposed inventory, retaining corrections even for temporarily absent paths."""
        normalized = [_entry_with_id(self.machine, entry) for entry in entries]
        return self._append(
            actor="caretaker", reason=reason, entries=normalized, manager_proposals={},
            user_corrections=self._active().user_corrections if self.active_revision_id else {},
        )

    def incremental_scan(self, entries: Iterable[Mapping[str, Any]], *, reason: str = "incremental scan") -> str:
        current = self._active()
        by_id = {entry["item_id"]: deepcopy(entry) for entry in current.entries}
        for entry in entries:
            normalized = _entry_with_id(self.machine, entry)
            by_id[normalized["item_id"]] = normalized
        return self._append(
            actor="scan", reason=reason, entries=list(by_id.values()),
            manager_proposals=current.manager_proposals, user_corrections=current.user_corrections,
        )

    def withdraw(self, *, reason: str) -> str:
        """Leave a new empty snapshot so the next draft retains explicit user corrections."""
        return self._append(
            actor="reviewer", reason=reason, entries=[], manager_proposals={},
            user_corrections=self._active().user_corrections,
        )

    def rollback(self, revision_id: str, *, reason: str = "rollback") -> str:
        target = self._find(revision_id)
        # A reviewer can restore a prior proposal, but cannot undo a user's later choices.
        corrections = deepcopy(target.user_corrections)
        for key, fields in self._active().user_corrections.items():
            corrections.setdefault(key, {}).update(fields)
        return self._append(
            actor="reviewer", reason=reason, entries=target.entries,
            manager_proposals=target.manager_proposals, user_corrections=corrections,
            rolled_back_from=revision_id,
        )


def dumps(ledger: ReviewLedger) -> str:
    return json.dumps(ledger.to_dict(), ensure_ascii=False, indent=2) + "\n"


__all__ = ["REVIEW_SCHEMA_VERSION", "ReviewLedger", "ReviewRevision", "dumps", "stable_item_id"]
