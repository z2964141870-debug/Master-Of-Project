"""Bounded Linux procfs observations for the existing hardware endpoint.

Only kernel counters and the service user's device handles are sampled. No
argv, environ, cwd, file contents behind handles, background work or history.
"""
from __future__ import annotations

import hashlib
import math
import os
from pathlib import Path
import re
import stat
import sys
import time
from typing import Any


_PROC = Path("/proc")
_MAX_ENTRIES = 8192
_MAX_PROCESSES = 1024
_MAX_FDS_PER_PID = 512
_MAX_FDS = 32768
_MAX_SECONDS = 0.35
_MAX_COUNTER = (1 << 53) - 1  # exact integer in a JS client
_DIRECTORY = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_NONBLOCK
_GPU = re.compile(r"/dev/(?:nvidia[0-9]+|dxg)")
_BOOT = re.compile(rb"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}")

# comm is user-settable. Do not copy arbitrary labels or executable paths
# into a remote client, even if they look like a filename.
_PUBLIC_COMMAND = re.compile(
    r"python(?:[23](?:\.\d{1,2})?)?|pypy3?|ipykernel|jupyter(?:-lab|-noteboo)?|"
    r"pythonw|torchrun|pt_main_thread|pt_data_worker|cuda_launch_blo|"
    r"accelerate|deepspeed|raylet|ray|vllm|tritonserver|ollama|train|"
    r"tensorboard|nvcc|nvidia-smi|Xorg|Xwayland|gnome-shell|"
    r"tmux|systemd|sshd?|zsh|bash|sh|fish|ps|node|npm|java|uv|uvicorn|"
    r"docker|code|codex|claude|git|rsync|make|cmake|ninja|ffmpeg|sleep"
)


def public_command(name: str) -> str:
    return name if _PUBLIC_COMMAND.fullmatch(name) else "unknown"


def _read(path: str | Path, size: int, *, parent: int | None = None) -> bytes:
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=parent)
    try:
        if not stat.S_ISREG(os.fstat(fd).st_mode):
            raise ValueError("not a procfs file")
        data = os.read(fd, size + 1)
        if len(data) > size:
            raise ValueError("oversized procfs record")
        return data
    finally:
        os.close(fd)


def _counter(raw: bytes) -> int:
    if not raw.isdigit() or len(raw) > 16 or (value := int(raw)) > _MAX_COUNTER:
        raise ValueError("invalid counter")
    return value


def _record(parent: int, pid: int) -> tuple[str, str, int, int, int, int]:
    # Same post-comm field offsets as agent_server.procfs_process_rows, but
    # never read the command line. comm itself can contain ')' and newlines.
    data = _read("stat", 4096, parent=parent)
    prefix = f"{pid} (".encode()
    right = data.rindex(b") ")
    fields = data[right + 2:].split()
    if not data.startswith(prefix) or right < len(prefix) or len(fields) < 22 or fields[0] not in (
            b"R", b"S", b"D", b"Z", b"T", b"t", b"W", b"X", b"x", b"K", b"P", b"I"):
        raise ValueError("invalid process record")
    ticks = _counter(fields[11]) + _counter(fields[12])
    if ticks > _MAX_COUNTER:
        raise ValueError("invalid CPU ticks")
    return (public_command(data[len(prefix):right].decode("ascii", "replace")),
            fields[0].decode(), _counter(fields[1]), _counter(fields[19]), ticks, _counter(fields[21]))


def _io(parent: int) -> tuple[int | None, int | None]:
    values = {}
    try:
        for line in _read("io", 2048, parent=parent).splitlines():
            key, sep, value = line.partition(b":")
            if sep and key in (b"read_bytes", b"write_bytes"):
                values[key] = _counter(value.strip())
    except (OSError, ValueError):
        pass
    return values.get(b"read_bytes"), values.get(b"write_bytes")


def _device(parent: int, deadline: float, budget: int) -> tuple[bool | None, int, bool]:
    """Return evidence of a numbered NVIDIA or WSL GPU handle, cost and truncation."""
    count = 0
    result: bool | None = False
    if not budget:
        return None, count, True
    try:
        fd = os.open("fd", _DIRECTORY, dir_fd=parent)
        try:
            with os.scandir(fd) as handles:
                for entry in handles:
                    if count >= min(budget, _MAX_FDS_PER_PID) or time.monotonic() >= deadline:
                        return None, count, True
                    count += 1
                    if not entry.name.isdecimal():
                        continue
                    try:
                        if _GPU.fullmatch(os.readlink(entry.name, dir_fd=fd)):
                            return True, count, False
                    except OSError:
                        # A descriptor may close while the table is being read.
                        result = None
        finally:
            os.close(fd)
    except OSError:
        result = None
    return result, count, False


def _elapsed(seconds: int) -> str:
    days, rem = divmod(seconds, 86400)
    hours, rem = divmod(rem, 3600)
    minutes, seconds = divmod(rem, 60)
    return (f"{days}-" if days else "") + f"{hours:02d}:{minutes:02d}:{seconds:02d}"


def process_activity(timeout: float, memory_bytes: int | None) -> tuple[dict[int, dict[str, Any]], dict[str, Any] | None] | None:
    """One independent sample. An unavailable boot marker disables comparisons."""
    if sys.platform != "linux":
        return None
    deadline = time.monotonic() + min(timeout, _MAX_SECONDS)
    try:
        boot = _read(_PROC / "sys/kernel/random/boot_id", 64).strip().lower()
        boot_id = hashlib.sha256(boot).hexdigest()[:16] if _BOOT.fullmatch(boot) else None
    except (OSError, ValueError):
        boot_id = None
    try:
        uptime = float(_read(_PROC / "uptime", 128).split()[0])
        if not math.isfinite(uptime) or not 0 < uptime <= _MAX_COUNTER:
            uptime = None
    except (OSError, ValueError, IndexError):
        uptime = None
    hz, page_size = os.sysconf("SC_CLK_TCK"), os.sysconf("SC_PAGE_SIZE")
    uid = os.geteuid()
    processes: dict[int, dict[str, Any]] = {}
    examined = inaccessible = 0
    limited = False
    budget = _MAX_FDS
    try:
        with os.scandir(_PROC) as entries:
            for count, entry in enumerate(entries):
                if count >= _MAX_ENTRIES or examined >= _MAX_PROCESSES or time.monotonic() >= deadline:
                    limited = True
                    break
                if not entry.name.isdecimal() or len(entry.name) > 10:
                    continue
                pid = int(entry.name)
                try:
                    if entry.stat(follow_symlinks=False).st_uid != uid:
                        continue
                except OSError:
                    continue
                examined += 1
                try:
                    parent = os.open(entry.path, _DIRECTORY)
                    try:
                        # Keep one directory descriptor across all reads. Linux
                        # does not retarget it if the PID exits and is reused.
                        if os.fstat(parent).st_uid != uid:
                            raise ValueError("process changed owner")
                        before = _record(parent, pid)
                        read, written = _io(parent)
                        device, cost, truncated = _device(parent, deadline, budget)
                        budget -= cost
                        limited |= truncated
                        name, state, ppid, start, ticks, rss = _record(parent, pid)
                        if os.fstat(parent).st_uid != uid or before[3] != start or before[4] > ticks:
                            raise ValueError("process changed")
                    finally:
                        os.close(parent)
                except (OSError, ValueError):
                    inaccessible += 1
                    continue
                if read is None or written is None or (device is None and not truncated):
                    inaccessible += 1
                elapsed = max(0.0, uptime - start / hz) if uptime and hz > 0 else None
                row = processes[pid] = {
                    "pid": pid, "ppid": ppid, "user": str(uid), "state": state, "command": name,
                    "elapsed": _elapsed(int(elapsed)) if elapsed is not None else "unknown",
                    "cpu_percent": round(ticks * 100 / (hz * elapsed), 1) if elapsed else None,
                    "memory_percent": round(rss * page_size * 100 / memory_bytes, 1) if memory_bytes else None,
                }
                if boot_id:
                    row["activity"] = {"start_ticks": start, "cpu_ticks": ticks, "read_bytes": read,
                                       "write_bytes": written, "gpu_device": device}
    except OSError:
        if not examined:
            return None
        limited = True
    activity = {
        "source": "procfs", "boot_id": boot_id, "examined": examined,
        "limited": limited, "inaccessible": inaccessible, "device_pids": [],
    } if boot_id else None
    return processes, activity
