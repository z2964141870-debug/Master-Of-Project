"""Offline second pass for explicitly approved hits from management_env_references.

The trusted supervisor supplies a read-only mount and the previous receipt.
Return only syntax categories and exact approved row IDs, never source text.
No filesystem lookup of a referenced environment, evaluation or path expansion.
"""
from __future__ import annotations

from pathlib import Path
import re

if __package__:
    from . import management_env_references as refs
else:
    import management_env_references as refs


def _form(prefix: str, literal: str, allowed: dict[str, int]) -> tuple[str, int | None]:
    # A static lexeme only. Do not strip '..', unquote, or resolve links.
    if prefix in ("", "./"):
        return "relative", None
    if prefix.startswith("../"):
        return "parent_relative", None
    if any(c in prefix for c in ("$", "\\", "~", "{", "}", "(", ")", "[", "]", "*", "?")):
        return "expression", None
    if prefix.startswith("/"):
        row = allowed.get(prefix + literal)
        return ("absolute_match", row) if row is not None else ("other_absolute", None)
    return "prefixed", None


def check_reference_lines(root: Path, entry: str, candidates: tuple[str, ...],
                          requests: tuple[tuple[int, str, int], ...],
                          allowed_rows: dict[int, str]) -> dict:
    """Check (line, candidate, count) against an approved entry. Reject drift."""
    if (type(requests) is not tuple or not 1 <= len(requests) <= 32
            or type(candidates) is not tuple or type(allowed_rows) is not dict
            or not 1 <= len(allowed_rows) <= 16):
        raise ValueError("invalid request")
    allowed = {}
    for number, path in allowed_rows.items():
        if (type(number) is not int or not 1 <= number <= 65535 or type(path) is not str
                or not 1 <= len(path) <= 1024 or not re.fullmatch(r"/[A-Za-z0-9._/-]+", path)
                or any(p in ("", ".", "..") for p in path.split("/")[1:])
                or path.rsplit("/", 1)[-1] not in candidates or path in allowed):
            raise ValueError("invalid approved row")
        allowed[path] = number
    seen = set()
    for req in requests:
        if (type(req) is not tuple or len(req) != 3 or type(req[0]) is not int
                or not 1 <= req[0] <= refs._MAX_LINES or type(req[1]) is not str
                or req[1] not in candidates or type(req[2]) is not int
                or not 1 <= req[2] <= refs._MAX_HITS or req[:2] in seen):
            raise ValueError("invalid approved hit")
        seen.add(req[:2])
    # Reuse the first pass reader, bounds, literal matcher and comment rules.
    # The visitor only retains categories for previously approved lines.
    observed: dict[tuple[int, str], list[dict]] = {key: [] for key in seen}

    def visit(line: int, text: str, match: re.Match, context: str) -> None:
        key = (line, match[0])
        if key not in observed:
            return
        prefix = re.split(r"""[\s=;,|&]""", text[:match.start()])[-1]
        if prefix[:1] in ("'", '"'):
            prefix = prefix[1:]
        form, row = _form(prefix, match[0], allowed)
        if context in ("comment", "documentation"):
            form, row = "non_executable_text", None
        observed[key].append(dict(context=context, form=form, literal_row=row))

    refs._inspect(root, candidates, (entry,), visit)
    results = []
    for line, candidate, count in requests:
        forms = observed[line, candidate]
        if len(forms) != count:
            raise ValueError("approved count changed")
        results.append(dict(line=line, candidate=candidate, occurrences=forms))
    return dict(lines=results, runtime="unknown", occupancy="unknown",
                limitations=["approved_lines_only", "literal_comparison_only", "no_base_resolution",
                             "no_expansion", "no_execution", "no_retirement_decision"])
