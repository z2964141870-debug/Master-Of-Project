"""Static environment clues for explicitly approved files on a read-only mount.

The supervisor pins a single isolated project tree and an exact file list.
No discovery, shell, project imports, environment expansion or source excerpts.
"""

from __future__ import annotations

from collections.abc import Callable
from contextlib import ExitStack
import io
import os
from pathlib import Path
import re
import stat
import tokenize


_FIXED = {"Makefile": "makefile", "pyproject.toml": "pyproject", "README.md": "readme"}
_SCRIPT_DIRS = {"scripts", "tools", "bin", "examples", "launch", "jobs"}
_SCRIPT = re.compile(r"([A-Za-z][A-Za-z0-9_-]{0,63})\.(py|bash|sh)")
_SENSITIVE = re.compile(
    r"auth|secret|token|cred|pass|private|cookie|config|settings|environment|envvars?|"
    r"dotenv|activate|key|ssh|proxy|history|git|"
    r"(?:^|[_-])(?:env|logs?|login|cert|pem|rc)(?:$|[_-])",
    re.I,
)
_CANDIDATE = re.compile(r"\.venv(?:[-_][A-Za-z0-9]{1,16}){0,3}")
_DIRECTORY = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
_MAX_FILE = 256 * 1024
_MAX_TOTAL = 1024 * 1024
_MAX_LINES = 8192
_MAX_LINE = 8192
_MAX_HITS = 256
_LIMITATIONS = (
    "approved_files_only", "literal_names_only", "heuristic_line_context",
    "no_variable_or_include_resolution", "runtime_default_unverified",
)


def _kind(path: str) -> str:
    if path in _FIXED:
        return _FIXED[path]
    folder, slash, name = path.rpartition("/")
    match = _SCRIPT.fullmatch(name)
    if (slash and folder not in _SCRIPT_DIRS) or not match or _SENSITIVE.search(match[1]):
        raise ValueError("unapproved entry")
    return "python" if match[2] == "py" else "shell"


def _open(stack: ExitStack, parent: int | None, name: str, flags: int = _DIRECTORY) -> int:
    fd = os.open(name, flags, dir_fd=parent)
    stack.callback(os.close, fd)
    return fd


def _signature(info: os.stat_result) -> tuple:
    return (info.st_dev, info.st_ino, info.st_mode, info.st_nlink,
            info.st_size, info.st_mtime_ns, info.st_ctime_ns)


def _read(root: int, path: str, remaining: int) -> bytes:
    # As in workspace_git.read_worktree, descend by held descriptors. Never
    # follow or return link targets; reject non-regular files before opening.
    device = os.fstat(root).st_dev
    with ExitStack() as stack:
        parent = root
        folder, slash, name = path.rpartition("/")
        if slash:
            parent = _open(stack, root, folder)
            if os.fstat(parent).st_dev != device:
                raise ValueError("unsafe directory")
        info = os.stat(name, dir_fd=parent, follow_symlinks=False)
        if info.st_dev != device or not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
            raise ValueError("unsafe file")
        limit = min(_MAX_FILE, remaining)
        if info.st_size > limit:
            raise ValueError("byte limit")
        fd = _open(stack, parent, name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        if _signature(info) != _signature(os.fstat(fd)):
            raise ValueError("changed file")
        with os.fdopen(fd, "rb", closefd=False) as handle:
            data = handle.read(limit + 1)
        if (len(data) != info.st_size or _signature(info) != _signature(os.fstat(fd))
                or _signature(info) != _signature(os.stat(name, dir_fd=parent, follow_symlinks=False))):
            raise ValueError("changed file")
        return data


def _hash_comment(line: str, kind: str) -> int:
    """Line-local comments for Make, TOML and shell, respecting quoted #."""
    quote = ""
    escaped = False
    for i, char in enumerate(line):
        if escaped:
            escaped = False
        elif char == "\\" and quote != "'":
            escaped = True
        elif quote:
            if char == quote:
                quote = ""
        elif char in "'\"":
            quote = char
        elif char == "#" and (kind != "shell" or not i or line[i - 1] in " \t;&|()"):
            return i
    return len(line)


def _context(kind: str, line: str, start: int, end: int) -> str:
    before, after = line[:start], line[end:]
    if (kind == "makefile" and re.fullmatch(r""" *(?:export\s+)?[\w.-]+\s*\?=\s*['"]?(?:\./)?""", before)
            and re.fullmatch(r"""(?:/bin/python(?:[23](?:\.\d+)?)?)?['"]?\s*(?:#.*)?""", after)):
        return "fallback"
    if (kind == "shell" and "'" not in before and
            re.search(r"""(?<!\\)\$\{[A-Za-z_]\w*:[-=]"?(?:\./)?$""", before)
            and re.match(r'(?:"?}|/)', after)):
        return "fallback"
    if re.match(r"/bin/activate(?:\b|$)", after):
        return "activation"
    if re.match(r"/bin/python(?:[23](?:\.\d+)?)?(?:\b|$)", after):
        return "interpreter"
    if re.fullmatch(r"""\s*(?:export\s+)?[\w.-]+\s*:?=\s*['"]?(?:\./)?""", before):
        return "assignment"
    return "reference"


_HitVisitor = Callable[[int, str, re.Match, str], None]


def _hits(data: bytes, kind: str, pattern: re.Pattern, remaining: int,
          visitor: _HitVisitor | None = None) -> list[dict]:
    text = data.decode("utf-8-sig").replace("\r\n", "\n")
    lines = text.split("\n")
    if (len(lines) > _MAX_LINES or any(len(line) > _MAX_LINE for line in lines)
            or re.search(r"[\x00-\x08\x0b-\x1f\x7f]", text)):
        raise ValueError("unsupported text")
    comments = {}
    if kind == "python":
        # Tokenize strings directly; never compile, import, resolve a coding
        # declaration, or run a script to distinguish comments from strings.
        comments = {t.start[0]: t.start[1] for t in tokenize.generate_tokens(io.StringIO(text).readline)
                    if t.type == tokenize.COMMENT}
    hits = []
    html_comment = False
    for number, line in enumerate(lines, 1):
        if kind == "readme":
            markers = iter(re.finditer(r"<!--|-->", line))
            marker = next(markers, None)
        elif kind == "python":
            comment = comments.get(number, len(line))
        else:
            comment = _hash_comment(line, kind)
        for match in pattern.finditer(line):
            if len(hits) >= remaining:
                raise ValueError("hit limit")
            if kind == "readme":
                while marker and marker.start() < match.start():
                    html_comment = marker[0] == "<!--"
                    marker = next(markers, None)
                context = "comment" if html_comment else "documentation"
            elif number == 1 and kind in ("python", "shell") and line.startswith("#!"):
                context = "shebang"
            elif match.start() >= comment:
                context = "comment"
            else:
                context = _context(kind, line, match.start(), match.end())
            if visitor is not None:
                visitor(number, line, match, context)
            hits.append(dict(line=number, candidate=match[0], context=context, default_hint=context == "fallback"))
        if kind == "readme":
            while marker:
                html_comment = marker[0] == "<!--"
                marker = next(markers, None)
    return hits


def environment_references(root: Path, candidates: tuple[str, ...], entries: tuple[str, ...]) -> dict:
    """All-or-nothing static check. The caller supplies an approved mount and relative names."""
    return _inspect(root, candidates, entries, None)


def _inspect(root: Path, candidates: tuple[str, ...], entries: tuple[str, ...],
             visitor: _HitVisitor | None) -> dict:
    if (not isinstance(root, Path) or root.anchor != "/" or not 2 <= len(root.parts) <= 64
            or ".." in root.parts or any(part.casefold() in {"logs", ".ssh"}
                                         or part.casefold().startswith((".venv", ".env", ".git"))
                                         for part in root.parts)):
        raise ValueError("invalid root")
    for names, limit in ((candidates, 16), (entries, 24)):
        if (type(names) is not tuple or not 1 <= len(names) <= limit
                or any(type(n) is not str or not 1 <= len(n) <= 96 for n in names)
                or len(set(names)) != len(names)):
            raise ValueError("invalid list")
    if not all(_CANDIDATE.fullmatch(n) for n in candidates):
        raise ValueError("invalid candidate")
    approved = [(name, _kind(name)) for name in entries]
    # Match whole literal components, never the prefix of .venv-jt2,
    # .venv.tmp, .venv_experimental or a variable-expanded suffix.
    literals = "|".join(map(re.escape, sorted(candidates, key=len, reverse=True)))
    left = r"""(?<![^\s/\\:=({\[<>'"`;,|&!#])"""
    right = r"""(?=$|[\s/\\:;#'"`),}\]>|&!?]|\.(?=\s|$))"""
    pattern = re.compile("(?:" + left + r"|(?<=:-))(?:" + literals + ")" + right)
    results = []
    remaining_bytes, remaining_hits = _MAX_TOTAL, _MAX_HITS
    try:
        with ExitStack() as stack:
            directory = _open(stack, None, "/")
            for part in root.parts[1:]:
                directory = _open(stack, directory, part)
            for name, kind in approved:
                data = _read(directory, name, remaining_bytes)
                hits = _hits(data, kind, pattern, remaining_hits, visitor)
                remaining_bytes -= len(data)
                remaining_hits -= len(hits)
                results.append(dict(path=name, kind=kind, hits=hits))
    except (OSError, ValueError, SyntaxError, tokenize.TokenError, OverflowError):
        # Parsing and OS exceptions can include paths or text.
        raise ValueError("entry unavailable, unsafe or over limit") from None
    return dict(entries=results, limitations=list(_LIMITATIONS))
