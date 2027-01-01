"""Local reviewer CLI for an existing private ReviewStore. No listener or remote input.

Run from the repository root with python -B -m server.management_reviewer --help.
Approval applies to one index revision only, never to operating permissions.
"""
from __future__ import annotations

import argparse
import json
import re
import stat
import sys

if __package__:
    from .management_review_store import ReviewStore, _text, files
else:
    from management_review_store import ReviewStore, _text, files


class _ExistingStore(ReviewStore):
    """Use the same locked journal and snapshot checks, never its initialization path."""

    def __init__(self, directory: str, host: str, caretaker: str):
        self.root = files._path(directory)
        self.binding = {"version": 1, "host": _text(host), "caretaker_id": _text(caretaker)}
        self.index = self.root / "review.json"
        files._owned_directory(self.root, private=True)
        if not stat.S_ISREG(self.index.lstat().st_mode):
            raise PermissionError("expected a private regular review journal")


def _revision(value: str) -> str:
    if not re.fullmatch(r"review_[0-9a-f]{32}", value):
        raise argparse.ArgumentTypeError("specify the full local review revision")
    return value


def _reason(value: str) -> str:
    return files._text(_text(value))


def _source(store: _ExistingStore, state: dict, revision: str) -> dict:
    # A withdrawal has an empty snapshot and no caretaker submission of its own.
    if any(e["action"] == "withdraw" and e["revision"] == revision for e in state["history"]):
        return {}
    return store._source(state, revision)


def _entries(store: _ExistingStore, state: dict, revision: str | None) -> list:
    return store._ledger(state, revision).effective_entries() if revision else []


def _diff(before: list, after: list, summary: bool) -> dict:
    old, new = ({row["item_id"]: row for row in rows} for rows in (before, after))
    added = [row for key, row in new.items() if key not in old]
    removed = [row for key, row in old.items() if key not in new]
    changed = []
    for key, row in new.items():
        if key not in old:
            continue
        prior = old[key]
        fields = sorted(name for name in prior.keys() | row.keys()
                        if name not in prior or name not in row or prior[name] != row[name])
        if fields:
            changed.append({"item_id": key, "path": row["path"], "fields": fields,
                            "before": {k: prior[k] for k in fields if k in prior},
                            "after": {k: row[k] for k in fields if k in row}})
    result = {"counts": {"added": len(added), "removed": len(removed), "changed": len(changed),
                         "unchanged": len(after) - len(added) - len(changed)}}
    if not summary:
        result.update(added=added, removed=removed, changed=changed)
    return result


def _read(store: _ExistingStore, state: dict, args: argparse.Namespace) -> dict:
    context = {**store.binding, "head": state["head"], "active": state["active"], "pending": state["pending"]}
    if args.action == "status":
        events = [{k: e[k] for k in ("at", "action", "actor", "revision", "reason", "base", "target",
                                    "withdrawn", "task_id", "source_version") if k in e} for e in state["history"]]
        return {**context, "rollback_target": state["rollback_target"], "can_withdraw": state["can_withdraw"],
                "history": events}
    revision = getattr(args, "revision", None) or state["pending"]
    if not revision:
        raise ValueError("no pending revision")
    source = _source(store, state, revision)
    rows = _entries(store, state, revision)
    context.update(revision=revision, source_version=source.get("revision"), task_id=source.get("task_id"),
                   item_count=len(rows))
    if args.action != "diff":
        return {**context, "items": rows, "source": {k: source[k] for k in (
            "scan_source", "environment", "topic_cards", "pending_review", "inferred_parents",
            "extra_items", "changes", "handoff") if k in source}}
    base = args.base or state["active"]
    if base is None:
        # A trial may have returned drafts but no active version yet.
        base = next(e.get("base") for e in state["history"] if e["revision"] == revision)
    previous = _source(store, state, base) if base else {}
    sections = [key for key in ("scan_source", "environment", "topic_cards", "pending_review",
                                "inferred_parents", "extra_items") if source.get(key) != previous.get(key)]
    result = {**context, "base": base, "base_source_version": previous.get("revision"),
              "changed_sections": sections, **_diff(_entries(store, state, base), rows, args.summary)}
    if not args.summary:
        result["section_changes"] = {
            k: {"before": previous.get(k), "after": source.get(k)} for k in sections}
    return result


def _run(args: argparse.Namespace) -> dict:
    store = _ExistingStore(args.store, args.host, args.caretaker)
    if args.action in ("status", "pending", "show", "diff"):
        with store._locked() as state:
            return _read(store, state, args)
    # ReviewStore checks the exact revision and recovery chain under its write lock.
    if args.action == "withdraw":
        revision = store.withdraw(args.active, base=args.head, reason=args.reason)
    elif args.action == "rollback":
        revision = store.rollback(args.target, base=args.head, reason=args.reason)
    elif args.action == "approve":
        revision = args.revision
        store.approve(revision, args.reason)
    elif args.action == "return":
        revision = args.revision
        store.return_for_revision(revision, args.reason)
    else:
        raise ValueError("unsupported action")
    return {**store.binding, "action": args.action, "revision": revision, "reason": args.reason}


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--store", required=True, help="absolute path to an existing private review directory")
    parser.add_argument("--host", required=True)
    parser.add_argument("--caretaker", required=True)
    actions = parser.add_subparsers(dest="action", required=True)
    actions.add_parser("status", help="list decisions and eligible rollback target")
    actions.add_parser("pending", help="show effective entries and evidence for the pending version")
    show = actions.add_parser("show", allow_abbrev=False, help="inspect an exact historical version")
    show.add_argument("--revision", type=_revision, required=True)
    diff = actions.add_parser("diff", allow_abbrev=False, help="compare effective entries by stable item ID")
    diff.add_argument("--revision", type=_revision, help="defaults to pending")
    diff.add_argument("--base", type=_revision, help="defaults to active, then parent draft, then empty")
    diff.add_argument("--summary", action="store_true")
    for action in ("return", "approve", "rollback", "withdraw"):
        write = actions.add_parser(action, allow_abbrev=False)
        if action in ("rollback", "withdraw"):
            write.add_argument("--head", type=_revision, required=True)
            write.add_argument("--target" if action == "rollback" else "--active", type=_revision, required=True)
        else:
            write.add_argument("--revision", type=_revision, required=True)
        write.add_argument("--reason", type=_reason, required=True)
    return parser


def main(argv=None) -> int:
    args = _parser().parse_args(argv)
    try:
        result = _run(args)
    except KeyError:
        print("unknown review revision or incomplete journal", file=sys.stderr)
        return 1
    except (OSError, RuntimeError, ValueError, TypeError) as error:
        print(f"review failed: {error}", file=sys.stderr)
        return 1
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
