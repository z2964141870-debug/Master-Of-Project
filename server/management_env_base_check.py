"""Offline, conditional root comparison for previously approved static hits.

The trusted caller binds a single read-only mount to its original lexical base
and pins the entry, line receipt and candidate rows. No project code runs.
"""
from __future__ import annotations

from contextlib import ExitStack
import os
from pathlib import Path
import re
import stat

if __package__:
    from . import management_env_line_check as lines
else:
    import management_env_line_check as lines

refs = lines.refs


def _absolute(value: str) -> bool:
    return (type(value) is str and 1 <= len(value) <= 1024
            and bool(re.fullmatch(r"/[A-Za-z0-9._/-]+", value))
            and all(part not in ("", ".", "..") for part in value.split("/")[1:]))


def _approved(previous: list[dict], allowed_rows: dict[int, str]) -> tuple[dict, str, dict]:
    """One direct component per call. Validate all inputs before opening the mount."""
    if (type(allowed_rows) is not dict or not 1 <= len(allowed_rows) <= 16
            or type(previous) is not list or not 1 <= len(previous) <= 32):
        raise ValueError("invalid approval")
    allowed = {}
    for row, path in allowed_rows.items():
        if (type(row) is not int or not 1 <= row <= 65535 or not _absolute(path)
                or path in allowed or not refs._CANDIDATE.fullmatch(path.rsplit("/", 1)[1])):
            raise ValueError("invalid approved row")
        allowed[path] = row
    names = {path.rsplit("/", 1)[1] for path in allowed}
    expected = {}
    candidate = None
    remaining = refs._MAX_HITS
    for item in previous:
        if type(item) is not dict or item.keys() != {"line", "candidate", "occurrences"}:
            raise ValueError("invalid line receipt")
        number, name, hits = item["line"], item["candidate"], item["occurrences"]
        if (type(number) is not int or not 1 <= number <= refs._MAX_LINES or number in expected
                or type(name) is not str or name not in names or candidate not in (None, name)
                or type(hits) is not list or not 1 <= len(hits) <= remaining):
            raise ValueError("invalid line receipt")
        for hit in hits:
            if (type(hit) is not dict or hit.keys() != {"context", "form", "literal_row"}
                    or type(hit["context"]) is not str or hit["context"] not in (
                        "interpreter", "activation", "assignment", "fallback", "reference", "shebang")
                    or type(hit["form"]) is not str or hit["form"] not in ("relative", "expression")
                    or hit["literal_row"] is not None):
                raise ValueError("unsupported occurrence")
        candidate = name
        expected[number] = hits
        remaining -= len(hits)
    return allowed, candidate, expected


def _verify(data: bytes, kind: str, allowed: dict, candidate: str, expected: dict) -> None:
    # Preserve line numbering and CRLF, but do not decode or tokenize any
    # other line. Match whole components with the first pass's boundaries.
    last = max(expected)
    raw_lines = data.split(b"\n", last)
    selected = [b""] * last
    for number in expected:
        if number > len(raw_lines):
            raise ValueError("missing line")
        raw = raw_lines[number - 1]
        # Earlier rows keep their newline in the sparse input for _hits.
        selected[number - 1] = raw.removesuffix(b"\r") if number == last < len(raw_lines) else raw
    sparse = b"\n".join(selected)
    names = {path.rsplit("/", 1)[1] for path in allowed}
    literals = "|".join(map(re.escape, sorted(names, key=len, reverse=True)))
    left = r"""(?<![^\s/\\:=({\[<>'"`;,|&!#])"""
    right = r"""(?=$|[\s/\\:;#'"`),}\]>|&!?]|\.(?=\s|$))"""
    pattern = re.compile("(?:" + left + r"|(?<=:-))(?:" + literals + ")" + right)
    observed = {number: [] for number in expected}

    def visit(number: int, text: str, match: re.Match, context: str) -> None:
        if match[0] != candidate:
            raise ValueError("changed candidate")
        prefix = re.split(r"[\s=;,|&]", text[:match.start()])[-1]
        if prefix[:1] in ("'", '"'):
            prefix = prefix[1:]
        form, row = lines._form(prefix, match[0], allowed)
        observed[number].append(dict(context=context, form=form, literal_row=row))

    refs._hits(sparse, kind, pattern, refs._MAX_HITS, visit)
    if observed != expected:
        raise ValueError("changed structure")


def _entry_type(directory: int, candidate: str) -> str:
    try:
        mode = os.lstat(candidate, dir_fd=directory).st_mode
    except FileNotFoundError:
        return "missing"
    if stat.S_ISLNK(mode):
        return "symlink"
    if stat.S_ISDIR(mode):
        return "directory"
    if stat.S_ISREG(mode):
        return "regular"
    return "other"


def check_reference_bases(root: Path, entry: str, base: str, previous: list[dict],
                          allowed_rows: dict[int, str]) -> dict:
    """Compare direct relative components under an assumed base, never a real cwd."""
    if (not isinstance(root, Path) or root.anchor != "/" or not 2 <= len(root.parts) <= 64
            or ".." in root.parts or any(part.casefold() in {"logs", ".ssh"}
                                         or part.casefold().startswith((".venv", ".env", ".git"))
                                         for part in root.parts)
            or not _absolute(base) or type(entry) is not str or "/" in entry
            or refs._kind(entry) not in ("makefile", "shell")):
        raise ValueError("invalid base check")
    allowed, candidate, expected = _approved(previous, allowed_rows)
    try:
        with ExitStack() as stack:
            directory = refs._open(stack, None, "/")
            for part in root.parts[1:]:
                directory = refs._open(stack, directory, part)
            data = refs._read(directory, entry, refs._MAX_FILE)
            _verify(data, refs._kind(entry), allowed, candidate, expected)
            root_entry = _entry_type(directory, candidate)
    except (OSError, ValueError, OverflowError):
        # Parser and OS exceptions may include file names or source text.
        raise ValueError("approved entry unavailable, unsafe or changed") from None

    # The existing 'relative' form is exactly a bare name or its ./ spelling.
    # Compare strings only, independently of whether the directory even exists.
    row = allowed.get(base + "/" + candidate)
    result = [
        dict(line=number, occurrences=[
            dict(context=hit["context"], form=hit["form"],
                 base_row=row if hit["form"] == "relative" else None)
            for hit in hits
        ]) for number, hits in expected.items()
    ]
    return dict(lines=result, root_entry=root_entry, runtime="unknown", occupancy="unknown",
                limitations=["approved_lines_only", "assumed_repository_root", "lexical_only",
                             "no_symlink_resolution", "no_expansion", "no_execution",
                             "no_retirement_decision"])
