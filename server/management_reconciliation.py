"""Validate a caretaker's grouped reply against fixed, caller-supplied snapshots.

The caller authenticates the task and receipt. This transformation performs
no filesystem access, classification, approval or updates. Numbering is
one-based in the original scan order. Cross-project references are allowed,
but an existing same-path registration must always be cited explicitly.
"""
from __future__ import annotations

from copy import deepcopy
from datetime import datetime
import json
import re
from typing import Any

if __package__:
    from .management_review_store import _check_items
else:
    from management_review_store import _check_items


_STATUSES = ("verified", "assumption", "unknown")
_FIELDS = ("primary_category", "role", "topic", "basis", "uncertainty")
_BINDING = ("host", "caretaker_id", "task_id", "revision")


class ReconciliationError(ValueError):
    """Structural issues by group or row number, without project contents."""

    def __init__(self, issues: list[str]):
        self.issues = issues
        super().__init__("; ".join(issues))


def _text(value: Any) -> bool:
    return isinstance(value, str) and bool(value.strip()) and "\x00" not in value


def _records(value: Any) -> bool:
    return isinstance(value, list) and all(isinstance(x, dict) for x in value)


def _references(value: Any) -> bool:
    return isinstance(value, list) and all(_text(x) for x in value) and len(set(value)) == len(value)


def _rows(value: Any, size: int, label: str, issues: list[str]) -> list[int]:
    # Bound the count before expanding ranges, including repeated intervals.
    result = []
    if isinstance(value, str):
        for token in value.split(","):
            if not re.fullmatch(r"[0-9]{1,9}(-[0-9]{1,9})?", token):
                break
            start, _, end = token.partition("-")
            lo, hi = int(start), int(end or start)
            if not 1 <= lo <= hi <= size or len(result) + hi - lo + 1 > size:
                break
            result.extend(range(lo, hi + 1))
        else:
            if len(result) == len(set(result)):
                return result
    issues.append(f"{label}: invalid or repeated row range")
    return []


def _check_sources(draft: dict, inventory: dict, previous: dict, task: dict | None) -> None:
    if not all(isinstance(x, dict) for x in (draft, inventory, previous)):
        raise ReconciliationError(["expected three JSON objects"])
    machine = inventory.get("machine")
    if (not all(_text(draft.get(k)) for k in _BINDING) or not isinstance(machine, dict)
            or machine.get("hostname") != draft["host"]
            or any(previous.get(k) != draft[k] for k in ("host", "caretaker_id"))):
        raise ReconciliationError(["missing identity or mismatched machine or caretaker"])
    if not _records(inventory.get("projects")) or not _records(previous.get("items")):
        raise ReconciliationError(["invalid source records"])
    if task is not None and (
        not isinstance(task, dict) or any(task.get(k) != draft[k] for k in _BINDING)
        or "parent" in draft and draft["parent"] != task.get("parent")
        or type(task.get("row_count")) is not int or task["row_count"] != len(inventory["projects"])
        or not _text(task.get("source_time")) or task["source_time"] != inventory.get("generated_at")
        or not isinstance(task.get("scope"), dict) or task["scope"] != inventory.get("scan")
    ):
        raise ReconciliationError(["task, source time, scope or row count mismatch"])
    if "items" in draft or "scan_source" in draft or draft.get("isolated_test"):
        raise ReconciliationError(["unexpected pre-expanded or isolated data"])
    for key in ("groups", "inferred_parents", "environment", "pending_review"):
        if not _records(draft.get(key)):
            raise ReconciliationError([f"{key}: missing or invalid records"])
    if not _references([x.get("id") for x in previous["items"]]):
        raise ReconciliationError(["invalid or duplicate registration ID"])
    # Reuse the reviewer's literal-path, duplicate and isolation rules.
    for key, records in (("scan", inventory["projects"]), ("registry", previous["items"])):
        if key == "registry" and not records:
            continue
        try:
            _check_items({"items": records})
        except ValueError as exc:
            raise ReconciliationError([f"{key}: {exc}"]) from exc
    for number, record in enumerate(inventory["projects"], 1):
        if (not _references(record.get("markers")) or "dirty" not in record
                or record["dirty"] is not None and type(record["dirty"]) is not bool):
            raise ReconciliationError([f"row {number}: invalid source markers or Git state"])


def _check_cards(cards: Any, environment: list[dict], issues: list[str], by_id: dict | None = None) -> None:
    if not _records(cards) or not cards or not _references([card.get("id") for card in cards]):
        issues.append("topic_cards: missing cards or invalid or repeated ID")
        return
    valid_rows = {v["row"] for v in environment if type(v.get("row")) is int}
    for idx, card in enumerate(cards, 1):
        label = f"topic card {idx}"
        if not all(_text(card.get(k)) for k in ("name", "entry", "progress", "next", "basis")):
            issues.append(f"{label}: missing name, entry, progress, next step or evidence")
        if not _references(card.get("refs")) or by_id is not None and any(r not in by_id for r in card["refs"]):
            issues.append(f"{label}: invalid registration references")
        rows = card.get("env_rows")
        if (not isinstance(rows, list) or any(type(n) is not int or n not in valid_rows for n in rows)
                or len(rows) != len(set(rows))):
            issues.append(f"{label}: invalid environment row references")


def _patch_groups(v1: dict, patch: dict, *, evidence: bool) -> dict:
    """Bind the reply to one task and apply only explicitly allowed changes to exact group keys."""
    expected = {*_BINDING, "parent", "recovery", "group_updates", "changes", "handoff"}
    expected.update({"scan_request"} if evidence else {"levels", "environment", "topic_cards"})
    status_fields = {"role_status", "topic_status"}
    allowed = set(_FIELDS)
    if evidence:
        allowed.update(status_fields)
    if (not isinstance(v1, dict) or not isinstance(patch, dict) or set(patch) != expected
            or "items" in v1 or "scan_source" in v1 or not _records(v1.get("groups")) or not v1["groups"]):
        raise ReconciliationError(["expected an unexpanded reply and a complete patch"])
    if (not all(_text(patch.get(k)) for k in (*_BINDING, "parent"))
            or any(v1.get(k) != patch[k] for k in ("host", "caretaker_id", "task_id"))
            or patch["parent"] != v1.get("revision") or patch["revision"] == patch["parent"]):
        raise ReconciliationError(["patch identity, task or parent version mismatch"])
    if not all(_text(patch[k]) or isinstance(patch[k], (dict, list)) and patch[k]
               for k in ("recovery", "changes", "handoff")):
        raise ReconciliationError(["missing recovery, response or handoff"])
    out = deepcopy(v1)
    groups = out["groups"]
    if not _references([g.get("rows") for g in groups]) or not _records(patch["group_updates"]):
        raise ReconciliationError(["invalid base groups or updates"])
    lookup = {g["rows"]: g for g in groups}
    seen = set()
    issues: list[str] = []
    for idx, update in enumerate(patch["group_updates"], 1):
        rows = update.get("rows")
        fields = update.keys() - {"rows"}
        if (not _text(rows) or rows not in lookup or rows in seen or not fields
                or fields - allowed or not all(_text(update[k]) for k in fields)
                or any(update[k] not in _STATUSES for k in fields & status_fields)):
            issues.append(f"update {idx}: invalid or repeated group key or unsupported change")
            continue
        seen.add(rows)
        lookup[rows].update({k: update[k] for k in fields})

    if issues:
        raise ReconciliationError(issues)
    return out


def apply_evidence_corrections(merged: dict, correction: dict) -> dict:
    """Revise evidence on an unexpanded reply without replacing any groups or source relationships.

    scan_request is inert, untrusted data. The caller must independently
    validate it before any use and expand this reply against the original scan.
    """
    out = _patch_groups(merged, correction, evidence=True)
    if not correction["group_updates"] or (correction["scan_request"] is not None
                                            and not isinstance(correction["scan_request"], dict)):
        raise ReconciliationError(["expected evidence updates and an object or null for scan_request"])
    out.update({k: deepcopy(v) for k, v in correction.items() if k != "group_updates"})
    return out


def apply_reconciliation_patch(v1: dict, patch: dict) -> dict:
    """Apply a strict group-preserving revision to an unexpanded reply.

    The caller separately retains the raw patch and receipt. Validate the
    returned draft with expand_reconciliation against the original sources.
    """
    out = _patch_groups(v1, patch, evidence=False)
    groups = out["groups"]
    issues: list[str] = []
    levels = patch["levels"]
    codes = {"V": "verified", "A": "assumption", "U": "unknown"}
    if not isinstance(levels, dict) or set(levels) != {"role_status", "topic_status"}:
        raise ReconciliationError(["expected separate role and topic levels"])
    for key, values in levels.items():
        if (not isinstance(values, list) or len(values) != len(groups)
                or any(not isinstance(code, str) or code not in codes for code in values)):
            issues.append(f"{key}: incorrect number of levels or invalid code")
            continue
        for group, code in zip(groups, values):
            group[key] = codes[code]

    env = patch["environment"]
    if (not _records(env) or not _records(v1.get("environment"))
            or any(type(e.get("row")) is not int or e["row"] < 1 for e in env + v1["environment"])
            or {e["row"] for e in env} != {e["row"] for e in v1["environment"]}
            or any(e.get("status") not in _STATUSES or not all(_text(e.get(k)) for k in
                   ("scope", "env", "target", "basis")) for e in env)):
        issues.append("environment: invalid scope, relation or incomplete row coverage")
    else:
        _check_cards(patch["topic_cards"], env, issues)
    if issues:
        raise ReconciliationError(issues)
    out.update({k: deepcopy(v) for k, v in patch.items() if k not in ("group_updates", "levels")})
    return out


def _check_related(draft: dict, scan: list[dict], by_id: dict, environment_rows: int | None,
                   issues: list[str]) -> None:
    if "topic_cards" in draft:
        _check_cards(draft["topic_cards"], draft["environment"], issues, by_id)
    paths = {x["path"] for x in scan}
    extra = draft.get("extra_items")
    if not _references(extra) or set(extra) != {key for key, x in by_id.items() if x["path"] not in paths}:
        issues.append("extra_items: expected exactly the registrations absent from this scan")

    pending = draft["pending_review"]
    ids = [x.get("id") for x in pending]
    if not _references(ids) or set(ids) != {key for key, x in by_id.items() if x.get("pending_confirmation")}:
        issues.append("pending_review: missing, repeated or unexpected registration")
    elif any(x.get("path") != by_id[x["id"]]["path"] for x in pending):
        issues.append("pending_review: registration path mismatch")

    parents = set()
    for idx, parent in enumerate(draft["inferred_parents"], 1):
        label = f"parent {idx}"
        path = parent.get("path")
        if (not _text(path) or path in paths or path in parents or not _text(parent.get("basis"))
                or not path.startswith("/") or any(t in ("", ".", "..") for t in path.split("/")[1:])):
            issues.append(f"{label}: invalid, repeated or scanned parent path or missing evidence")
            continue
        parents.add(path)
        ref = parent.get("ref")
        if ref is not None and (not _text(ref) or ref not in by_id or by_id[ref]["path"] != path):
            issues.append(f"{label}: registration path mismatch")
        for n in _rows(parent.get("child_rows"), len(scan), label, issues):
            if not scan[n - 1]["path"].startswith(path + "/"):
                issues.append(f"{label}: row {n} is outside parent")

    covered = set()
    for idx, entry in enumerate(draft["environment"], 1):
        number = entry.get("row")
        if (type(number) is not int or number < 1 or entry.get("status") not in _STATUSES
                or not all(_text(entry.get(k)) for k in ("env", "target", "basis"))):
            issues.append(f"environment {idx}: invalid row, relation, status or evidence")
        else:
            covered.add(number)
    if environment_rows is not None and (type(environment_rows) is not int or environment_rows < 0
                                         or len(covered) != environment_rows or max(covered, default=0) != environment_rows):
        issues.append("environment: incomplete or unexpected source rows")


def expand_reconciliation(draft: dict, inventory: dict, previous: dict, *,
                          environment_rows: int | None = None, task: dict | None = None) -> dict:
    """Return a new ReviewStore submission or raise ReconciliationError with no partial result.

    Pass the trusted task to check row count, scope, timestamp and task binding.
    Pass the original number of environment rows to require exact coverage,
    allowing multiple relationships per row. No inferred parent is counted.
    """
    _check_sources(draft, inventory, previous, task)
    scan = inventory["projects"]
    by_id = {x["id"]: x for x in previous["items"]}
    by_path = {x["path"]: x["id"] for x in previous["items"]}
    assigned = {}
    issues: list[str] = []
    for idx, group in enumerate(draft["groups"], 1):
        label = f"group {idx}"
        numbers = _rows(group.get("rows"), len(scan), label, issues)
        if set(group) - {*_FIELDS, "rows", "refs", "role_status", "topic_status"}:
            issues.append(f"{label}: unsupported group fields")
        if not all(_text(group.get(k)) for k in _FIELDS):
            issues.append(f"{label}: missing classification, evidence or uncertainty")
        for key in ("role_status", "topic_status"):
            if key in group and group[key] not in _STATUSES:
                issues.append(f"{label}: invalid {key}")
        refs = group.get("refs")
        if not _references(refs) or any(ref not in by_id for ref in refs):
            issues.append(f"{label}: invalid registration references")
            refs = []
        for number in numbers:
            if number in assigned:
                issues.append(f"row {number}: duplicate assignment")
                continue
            assigned[number] = group
            source = scan[number - 1]
            exact = by_path.get(source["path"])
            if exact and exact not in refs:
                issues.append(f"row {number}: missing exact registration reference")
            if source["dirty"] and len(numbers) != 1:
                issues.append(f"row {number}: changed repository needs an individual explanation")
    missing = [n for n in range(1, len(scan) + 1) if n not in assigned]
    if missing:
        issues.append(f"unassigned rows: {missing}")
    _check_related(draft, scan, by_id, environment_rows, issues)
    if issues:
        raise ReconciliationError(issues)

    output = deepcopy(draft)
    output["scan_source"] = {"generated_at": inventory.get("generated_at"), "scope": deepcopy(inventory.get("scan"))}
    output["items"] = []
    for number, source in enumerate(scan, 1):
        group = assigned[number]
        item = {k: deepcopy(group[k]) for k in (*_FIELDS, "refs", "role_status", "topic_status") if k in group}
        item.update(row=number, path=source["path"], markers=deepcopy(source["markers"]),
                    git_branch=source.get("git_branch"), dirty=source["dirty"], source=deepcopy(source),
                    candidate_topic=group["topic"], deletable=False)
        output["items"].append(item)
    try:
        _check_items(output)
    except ValueError as exc:
        raise ReconciliationError([str(exc)]) from exc
    return output


def build_review_preview(expanded: dict, *, registry_revision: str, response_sha256: str) -> dict:
    """Project a validated submission into the read-only preview contract.

    The caller supplies the bound registry version and authenticated reply
    digest. Serialize with UTF-8, ensure_ascii=False and compact separators.
    The original response, approval ledger and unrelated metadata stay local.
    """
    if (not isinstance(expanded, dict) or not all(_text(expanded.get(k)) for k in _BINDING)
            or not _text(registry_revision) or not isinstance(response_sha256, str)
            or not re.fullmatch("[0-9a-f]{64}", response_sha256)
            or any(not _records(expanded.get(k)) for k in ("items", "groups", "environment", "topic_cards"))):
        raise ReconciliationError(["invalid preview identity, reply digest or records"])
    try:
        _check_items(expanded)
    except ValueError as exc:
        raise ReconciliationError([str(exc)]) from exc

    scan = expanded.get("scan_source")
    if not isinstance(scan, dict) or not _text(scan.get("generated_at")) or not isinstance(scan.get("scope"), dict):
        raise ReconciliationError(["missing preview scan metadata"])
    try:
        timestamp = datetime.fromisoformat(scan["generated_at"].replace("Z", "+00:00"))
    except ValueError as exc:
        raise ReconciliationError(["invalid preview timestamp"]) from exc
    scope = scan["scope"]
    limits = ("max_depth", "max_projects", "excluded_directory_count")
    required = {*limits, "roots", "truncated"}
    optional = {"excluded_directory_names", "skips_hidden_and_linked_directories", "necessary_walk"}
    if (timestamp.tzinfo is None or not required <= scope.keys() <= required | optional
            or not _references(scope["roots"]) or type(scope["truncated"]) is not bool
            or any(type(scope[k]) is not int or scope[k] < 0 for k in limits)
            or scope["max_projects"] < len(expanded["items"])):
        raise ReconciliationError(["invalid preview scan scope"])
    if "excluded_directory_names" in scope:
        names = scope["excluded_directory_names"]
        if not _references(names) or len(names) != scope["excluded_directory_count"]:
            raise ReconciliationError(["invalid excluded directory names"])
    if "skips_hidden_and_linked_directories" in scope and type(scope["skips_hidden_and_linked_directories"]) is not bool:
        raise ReconciliationError(["invalid scan directory policy"])
    if "necessary_walk" in scope:
        walk = scope["necessary_walk"]
        if (not isinstance(walk, dict)
                or set(walk) != {"visited", "depth_boundary_visits", "permission_errors", "other_errors"}
                or any(type(n) is not int or n < 0 for n in walk.values())
                or walk["depth_boundary_visits"] > walk["visited"]):
            raise ReconciliationError(["invalid necessary file walk diagnostics"])

    issues: list[str] = []
    items, groups = expanded["items"], expanded["groups"]
    levels = ("role_status", "topic_status")
    assigned = set()
    for idx, group in enumerate(groups, 1):
        label = f"group {idx}"
        if (set(group) != {*_FIELDS, "rows", "refs", *levels}
                or not all(_text(group[k]) for k in _FIELDS) or not _references(group["refs"])
                or any(group[k] not in _STATUSES for k in levels)):
            issues.append(f"{label}: invalid preview fields or levels")
            continue
        numbers = _rows(group["rows"], len(items), label, issues)
        for number in numbers:
            item = items[number - 1]
            if (number in assigned or item.get("dirty") and len(numbers) != 1
                    or any(item.get(k) != group[k] for k in (*_FIELDS, "refs", *levels))):
                issues.append(f"row {number}: preview group disagrees with submission")
            assigned.add(number)
    if len(assigned) != len(items):
        issues.append("preview groups do not cover the complete snapshot")

    rows = []
    for number, item in enumerate(items, 1):
        source = item.get("source")
        keys = ("path", "dirty", "markers", "git_branch")
        if (type(item.get("row")) is not int or item["row"] != number or not isinstance(source, dict)
                or not _references(source.get("markers")) or "dirty" not in source
                or source["dirty"] is not None and type(source["dirty"]) is not bool
                or source.get("git_branch") is not None and not _text(source["git_branch"])
                or any(k not in item or item[k] != source.get(k) for k in keys)
                or item["dirty"] is not source["dirty"]):
            issues.append(f"row {number}: preview source mismatch")
            continue
        rows.append({k: item[k] for k in keys})

    env, cards = expanded["environment"], expanded["topic_cards"]
    _check_cards(cards, env, issues)
    if any(set(c) != {"id", "name", "entry", "refs", "env_rows", "progress", "next", "basis"} for c in cards):
        issues.append("unsupported preview card fields")
    if any(set(e) != {"row", "env", "target", "status", "basis", "scope"}
           or type(e["row"]) is not int or e["row"] < 1 or e["status"] not in _STATUSES
           or not all(_text(e[k]) for k in ("env", "target", "basis", "scope")) for e in env):
        issues.append("invalid preview environment fields")
    if issues:
        raise ReconciliationError(issues)

    preview = {
        "schema_version": "starwharf.preview.v1", **{k: expanded[k] for k in _BINDING},
        "registry_revision": registry_revision, "response_sha256": response_sha256,
        "scan_source": {"generated_at": scan["generated_at"], "scope": scope},
        "groups": groups, "rows": rows, "environment": env, "topic_cards": cards,
    }
    if len(json.dumps(preview, ensure_ascii=False, separators=(",", ":")).encode()) >= 256 * 1024:
        raise ReconciliationError(["preview exceeds the 256 KiB management file limit"])
    return deepcopy(preview)
