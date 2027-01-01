"""Bounded venv directory metadata for a caretaker-requested, read-only mount.

No Python from the project is started. No .pth, activation script, config,
package metadata contents or user-defined paths are evaluated. Distribution
names and directory timestamps are clues, not proof of import or successful use.
"""
from __future__ import annotations

from datetime import datetime, timezone
from itertools import islice
from pathlib import Path
import os
import re
import stat


def _entries(root: Path, limit: int):
    with os.scandir(root) as rows:
        names = [r.name for r in islice(rows, limit + 1)]
    if len(names) > limit:
        raise ValueError("directory limit reached")
    return sorted(names)


def _directory(path: Path, device: int | None = None):
    info = path.lstat()
    if (not stat.S_ISDIR(info.st_mode) or path.resolve(strict=True) != path
            or (device is not None and info.st_dev != device)):
        raise ValueError("outside mounted environment")
    return info.st_dev


def venv_metadata(root: Path, packages: tuple[str, ...]) -> dict:
    """Caller pins one authorized absolute root and a list of public package names."""
    if not root.is_absolute() or not 1 <= len(packages) <= 32:
        raise ValueError("bad request")
    allowed = set(packages)
    if len(allowed) != len(packages) or any(not re.fullmatch(r"[a-z0-9_]{1,64}", n) for n in allowed):
        raise ValueError("bad package name")
    _directory(root)
    # The supervisor mounts only lib into a synthetic empty venv root.
    lib = root / "lib"
    device = _directory(lib)
    records = []
    for python in _entries(lib, 64):
        if not re.fullmatch(r"python3\.\d{1,2}", python):
            continue
        site = lib / python / "site-packages"
        _directory(site.parent, device)
        _directory(site, device)
        rows = []
        names = _entries(site, 4096)
        for name in names:
            match = re.fullmatch(r"([A-Za-z0-9_.]+)-([0-9][A-Za-z0-9_.+]{0,63})\.dist-info", name)
            if not match:
                continue
            package = re.sub(r"[._]+", "_", match[1]).lower()
            if package not in allowed:
                continue
            folder = site / name
            _directory(folder, device)
            editable = site / ("__editable__." + name[:-10] + ".pth")
            marker = editable.name in names and stat.S_ISREG(editable.lstat().st_mode)
            rows.append(dict(name=package, version=match[2], editable_marker=marker,
                             directory_mtime=datetime.fromtimestamp(folder.lstat().st_mtime, timezone.utc).isoformat()))
            if len(rows) > 64:
                raise ValueError("too many matching packages")
        records.append(dict(python_layout=python, distributions=rows))
    if not records:
        raise ValueError("no supported site-packages")
    return dict(layouts=records, basis="directory names only")
