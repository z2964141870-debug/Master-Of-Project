"""Read-only machine and project inventory for the management workspace.

The first management slice deliberately stops at discovery. It never reads
secret-bearing file contents and never mutates the scanned filesystem. The
scanner is kept independent from ``agent_server`` so it can be tested against
temporary trees without booting a provider runtime.
"""

from __future__ import annotations

from dataclasses import asdict, dataclass
from datetime import datetime, timezone
import math
import os
from pathlib import Path
import platform
import re
import selectors
import stat as filemode
import shutil
import socket
import subprocess
import csv
import io
import json
import time
from typing import Any, Iterable

if __package__:
    from . import management_activity
else:
    import management_activity


INVENTORY_VERSION = 1
HARDWARE_VERSION = 1
DEFAULT_MAX_DEPTH = 4
DEFAULT_MAX_PROJECTS = 200
DEFAULT_COMMAND_TIMEOUT_SECONDS = 2.0
HARDWARE_PROCESS_LIMIT = 64
MANAGER_MEMORY_RELATIVE_ROOT = Path(".agentsdock/starwharf/manager-memory")
MANAGER_FILE_MAX_BYTES = 256 * 1024
MANAGER_FILE_EXTENSIONS = frozenset({".md", ".json", ".tsv", ".txt", ".yaml", ".yml"})

EXCLUDED_DIR_NAMES = frozenset({
    ".git",
    ".hg",
    ".svn",
    ".cache",
    ".local",
    ".npm",
    ".pnpm-store",
    ".tox",
    ".venv",
    "__pycache__",
    "build",
    "dist",
    "node_modules",
    "target",
    "venv",
})

PROJECT_MARKERS = (
    "pyproject.toml",
    "setup.py",
    "requirements.txt",
    "package.json",
    "pnpm-workspace.yaml",
    "Cargo.toml",
    "go.mod",
    "CMakeLists.txt",
    "Makefile",
)

DEPENDENCY_PARTS = frozenset({
    "site-packages", "node_modules", "pkg", "vendor", "third_party",
    "external", "external_sources", "envs", ".venv", "venv", "__pypackages__",
})
CACHE_PARTS = frozenset({
    ".cache", "cache", "build", "dist", "target", "__pycache__", "runs", "logs",
    "outputs", "results", "deliveries", "checkpoints", "wandb", ".ruff_cache",
})
EXAMPLE_PARTS = frozenset({
    "examples", "example", "demo", "demos", "samples", "sample", "tests", "test",
    "benchmarks", "benchmark",
})

@dataclass(frozen=True)
class ScanPolicy:
    """Bound the amount of work performed by one inventory request."""

    max_depth: int = DEFAULT_MAX_DEPTH
    max_projects: int = DEFAULT_MAX_PROJECTS
    command_timeout_seconds: float = DEFAULT_COMMAND_TIMEOUT_SECONDS

    def normalized(self) -> "ScanPolicy":
        return ScanPolicy(
            max_depth=max(0, min(int(self.max_depth), 8)),
            max_projects=max(1, min(int(self.max_projects), 1000)),
            command_timeout_seconds=max(0.2, min(float(self.command_timeout_seconds), 10.0)),
        )


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def _safe_resolve(path: Path) -> Path | None:
    try:
        resolved = path.expanduser().resolve()
    except OSError:
        return None
    return resolved if resolved.is_dir() else None


def _path_key(path: Path) -> tuple[int, int] | str:
    try:
        stat = path.stat()
        return stat.st_dev, stat.st_ino
    except OSError:
        return str(path).casefold()


def candidate_roots(default_cwd: str | Path, *, home: Path | None = None) -> list[Path]:
    """Return bounded, de-duplicated roots likely to contain user projects."""

    cwd = _safe_resolve(Path(default_cwd))
    home_path = _safe_resolve(home or Path.home())
    candidates: list[Path] = []
    if cwd is not None:
        candidates.append(cwd)
        for child in ("projects", "Projects", "workspace", "workspaces", "src"):
            candidates.append(cwd / child)
    scan_home_children = False
    if cwd is not None and home_path is not None:
        try:
            cwd.relative_to(home_path)
            scan_home_children = True
        except ValueError:
            scan_home_children = False
    if scan_home_children and home_path is not None:
        for child in ("projects", "Projects", "workspace", "workspaces", "src"):
            candidates.append(home_path / child)

    configured = os.environ.get("AGENTSDOCK_MANAGEMENT_ROOTS", "")
    if configured:
        candidates.extend(Path(item.strip()) for item in configured.split(os.pathsep) if item.strip())

    roots: list[Path] = []
    seen: set[tuple[int, int] | str] = set()
    for candidate in candidates:
        resolved = _safe_resolve(candidate)
        if resolved is None:
            continue
        key = _path_key(resolved)
        if key in seen:
            continue
        seen.add(key)
        roots.append(resolved)
    return roots


def _relative_depth(root: Path, path: Path) -> int:
    try:
        return len(path.relative_to(root).parts)
    except ValueError:
        return 0


@dataclass
class _WalkDiagnostics:
    # Counts are visits across all roots, including their overlapping subtrees.
    visited: int = 0
    depth_boundary_visits: int = 0
    permission_errors: int = 0
    other_errors: int = 0

    def record_error(self, error: OSError) -> None:
        if isinstance(error, PermissionError):
            self.permission_errors += 1
        else:
            self.other_errors += 1


def _iter_directories(root: Path, max_depth: int,
                      diagnostics: _WalkDiagnostics | None = None) -> Iterable[Path]:
    """Walk without following symlinks and prune known heavy directories."""

    counts = diagnostics or _WalkDiagnostics()
    pending = [root]
    while pending:
        current = pending.pop()
        counts.visited += 1
        yield current
        if _relative_depth(root, current) >= max_depth:
            counts.depth_boundary_visits += 1
            continue
        try:
            entries = sorted(current.iterdir(), key=lambda item: item.name.lower())
        except OSError as exc:
            counts.record_error(exc)
            continue
        for entry in reversed(entries):
            if entry.name in EXCLUDED_DIR_NAMES or entry.name.startswith("."):
                continue
            try:
                if entry.is_dir() and not entry.is_symlink():
                    pending.append(entry.resolve())
            except OSError as exc:
                counts.record_error(exc)
                continue


def _project_markers(path: Path) -> list[str]:
    markers: list[str] = []
    try:
        if (path / ".git").exists():
            markers.append(".git")
        for name in PROJECT_MARKERS:
            if (path / name).is_file():
                markers.append(name)
    except OSError:
        return markers
    return markers


def _run_version(command: list[str], timeout: float) -> str | None:
    executable = shutil.which(command[0])
    if not executable:
        return None
    try:
        result = subprocess.run(
            [executable, *command[1:]],
            capture_output=True,
            text=True,
            timeout=timeout,
            check=False,
            env={"PATH": os.environ.get("PATH", "")},
        )
    except (OSError, subprocess.SubprocessError):
        return None
    output = (result.stdout or result.stderr).strip().splitlines()
    return output[0][:256] if output else None


def _git_snapshot(path: Path, timeout: float) -> tuple[str | None, bool | None]:
    if not (path / ".git").exists():
        return None, None
    branch = _run_git(path, ["rev-parse", "--abbrev-ref", "HEAD"], timeout)
    status = _run_git(path, ["status", "--porcelain"], timeout)
    return branch, bool(status) if status is not None else None


def _run_git(path: Path, args: list[str], timeout: float) -> str | None:
    executable = shutil.which("git")
    if not executable:
        return None
    try:
        result = subprocess.run(
            [executable, *args],
            cwd=path,
            capture_output=True,
            text=True,
            timeout=timeout,
            check=False,
            env={"PATH": os.environ.get("PATH", ""), "GIT_OPTIONAL_LOCKS": "0"},
        )
    except (OSError, subprocess.SubprocessError):
        return None
    if result.returncode != 0:
        return None
    return result.stdout.strip()[:256]


def _project_kind(markers: list[str]) -> str:
    if ".git" in markers:
        return "git"
    if any(name in markers for name in ("pyproject.toml", "setup.py", "requirements.txt")):
        return "python"
    if any(name in markers for name in ("package.json", "pnpm-workspace.yaml")):
        return "node"
    if "Cargo.toml" in markers:
        return "rust"
    if "go.mod" in markers:
        return "go"
    return "unknown"


def _path_parts(path: Path) -> set[str]:
    return {part.casefold() for part in path.parts}


def _project_category(path: Path, markers: list[str]) -> tuple[str, str]:
    """Return a display hint while leaving research ownership to the manager."""

    parts = _path_parts(path)
    if parts & CACHE_PARTS:
        return "cache_or_output", "path contains a cache, build, run, log, or output directory"
    if parts & DEPENDENCY_PARTS:
        return "dependency_or_external", "path contains a dependency, vendor, environment, or external-source directory"
    if parts & EXAMPLE_PARTS:
        return "example_or_test", "path name suggests an example, test, benchmark, or sample"
    if ".git" in markers:
        return "repository", "directory has a Git marker"
    if markers:
        return "workspace", "directory has a recognized project marker"
    return "unknown", "no recognized project marker"


def _project_record(path: Path, markers: list[str], policy: ScanPolicy) -> dict[str, Any]:
    branch, dirty = _git_snapshot(path, policy.command_timeout_seconds)
    category, category_reason = _project_category(path, markers)
    record: dict[str, Any] = {
        "path": str(path),
        "name": path.name or str(path),
        "kind": _project_kind(markers),
        "markers": markers,
        "category": category,
        "category_reason": category_reason,
        "manager_review": "required",
        "git_branch": branch,
        "dirty": dirty,
    }
    try:
        record["modified_at"] = datetime.fromtimestamp(
            path.stat().st_mtime, timezone.utc,
        ).isoformat().replace("+00:00", "Z")
    except OSError:
        record["modified_at"] = None
    return record


def scan_projects(roots: Iterable[Path], policy: ScanPolicy) -> tuple[list[dict[str, Any]], bool]:
    projects: list[dict[str, Any]] = []
    seen: set[tuple[int, int] | str] = set()
    truncated = False
    for root in roots:
        for directory in _iter_directories(root, policy.max_depth):
            markers = _project_markers(directory)
            key = _path_key(directory)
            if not markers or key in seen:
                continue
            seen.add(key)
            if len(projects) >= policy.max_projects:
                truncated = True
                return projects, truncated
            projects.append(_project_record(directory, markers, policy))
    projects.sort(key=lambda item: str(item["path"]).lower())
    return projects, truncated


def find_necessary_files(roots: Iterable[Path], policy: ScanPolicy, *,
                         diagnostics: _WalkDiagnostics | None = None) -> list[dict[str, Any]]:
    counts = diagnostics or _WalkDiagnostics()
    results: list[dict[str, Any]] = []
    seen: set[tuple[int, int] | str] = set()
    for root in roots:
        for directory in _iter_directories(root, policy.max_depth, counts):
            try:
                candidates = sorted(directory.iterdir(), key=lambda item: item.name.lower())
            except OSError as exc:
                counts.record_error(exc)
                continue
            for path in candidates:
                name = path.name
                lowered = name.lower()
                if path.suffix.lower() not in {".yaml", ".yml"}:
                    continue
                if lowered.startswith("necessary"):
                    match_rule = "necessary-prefix"
                elif lowered.startswith("nessary"):
                    match_rule = "nessary-prefix-typo-variant"
                else:
                    continue
                try:
                    stat = path.lstat()
                except OSError as exc:
                    counts.record_error(exc)
                    continue
                key = (stat.st_dev, stat.st_ino)
                if not filemode.S_ISREG(stat.st_mode) or key in seen:
                    continue
                seen.add(key)
                results.append({
                    "path": str(path),
                    "name": name,
                    "match_rule": match_rule,
                    "size_bytes": stat.st_size,
                    "modified_at": datetime.fromtimestamp(
                        stat.st_mtime, timezone.utc,
                    ).isoformat().replace("+00:00", "Z"),
                })
    results.sort(key=lambda item: str(item["path"]).lower())
    return results


def _environment_snapshot(policy: ScanPolicy) -> dict[str, Any]:
    gpu = _run_version(
        ["nvidia-smi", "--query-gpu=name,driver_version", "--format=csv,noheader"],
        policy.command_timeout_seconds,
    )
    if not gpu and shutil.which("amd-smi"):
        info = _amd_info(policy.command_timeout_seconds)
        if info:
            name, version = info[min(info)]
            gpu = f"{name}, {version}" if version else name
    return {
        "python": _run_version(["python3", "--version"], policy.command_timeout_seconds)
        or _run_version(["python", "--version"], policy.command_timeout_seconds),
        "node": _run_version(["node", "--version"], policy.command_timeout_seconds),
        "cuda": _run_version(["nvcc", "--version"], policy.command_timeout_seconds),
        "gpu": gpu,
    }


def _command_lines(command: list[str], timeout: float) -> list[str] | None:
    """Run one fixed executable and return bounded stdout lines."""

    lines, _error = _command_lines_with_error(command, timeout)
    return lines


def _command_lines_with_error(command: list[str], timeout: float) -> tuple[list[str] | None, str | None]:
    """Run one fixed executable and retain a short, non-sensitive failure reason."""

    executable = shutil.which(command[0])
    if not executable:
        return None, f"{command[0]} unavailable"
    # subprocess.run(capture_output=True) would buffer unlimited output
    # before applying a line limit. Keep even a broken utility bounded.
    try:
        with subprocess.Popen(
            [executable, *command[1:]], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
            stderr=subprocess.PIPE, env={"PATH": os.environ.get("PATH", ""), "LC_ALL": "C", "PYTHONDONTWRITEBYTECODE": "1"},
        ) as probe, selectors.DefaultSelector() as streams:
            output, errors = bytearray(), bytearray()
            deadline = time.monotonic() + timeout
            try:
                streams.register(probe.stdout, selectors.EVENT_READ, output)
                streams.register(probe.stderr, selectors.EVENT_READ, errors)
                while streams.get_map():
                    remaining = deadline - time.monotonic()
                    if remaining <= 0:
                        return None, "probe timed out"
                    for key, _ in streams.select(remaining):
                        chunk = os.read(key.fd, 8192)
                        if not chunk:
                            streams.unregister(key.fd)
                        elif len(key.data) + len(chunk) > 128 * 1024:
                            return None, "probe output too large"
                        else:
                            key.data.extend(chunk)
                if probe.wait(timeout=max(0, deadline - time.monotonic())):
                    if any(b"Driver/library version mismatch" in part for part in (output, errors)):
                        return None, "Driver/library version mismatch"
                    return None, "probe failed"
            finally:
                if probe.poll() is None:
                    probe.kill()
    except (OSError, subprocess.SubprocessError):
        return None, f"{command[0]} could not be started"
    return output.decode("utf-8", "replace").splitlines()[:HARDWARE_PROCESS_LIMIT * 4], None


def _number(value: str | None, *, integer: bool = False) -> int | float | None:
    if value is None:
        return None
    cleaned = value.strip()
    if not cleaned or cleaned.upper() in {"N/A", "NA", "-"}:
        return None
    try:
        number = float(cleaned)
        if not math.isfinite(number) or abs(number) > (1 << 53) - 1:
            return None
        return int(number) if integer else number
    except ValueError:
        return None


def _read_memory_snapshot() -> dict[str, int | float | None]:
    values: dict[str, int] = {}
    try:
        with Path("/proc/meminfo").open(encoding="ascii", errors="replace") as meminfo:
            lines = meminfo.read(32768).splitlines()
        for line in lines:
            key, separator, raw = line.partition(":")
            if not separator:
                continue
            parts = raw.strip().split()
            if not parts:
                continue
            try:
                value = int(parts[0])
            except ValueError:
                continue
            # /proc/meminfo reports kB for the fields used here.
            values[key] = value * 1024 if len(parts) > 1 and parts[1].lower() == "kb" else value
    except OSError:
        # AgentsServer can also run on macOS or another Unix host. Keep the
        # same contract when /proc is absent and use the portable sysctl
        # total-memory value when available.
        total = _command_lines(["sysctl", "-n", "hw.memsize"], 0.5)
        total_bytes = _number(total[0], integer=True) if total else None
        return {
            "total_bytes": total_bytes,
            "used_bytes": None,
            "available_bytes": None,
            "used_percent": None,
        }
    total = values.get("MemTotal")
    available = values.get("MemAvailable", values.get("MemFree"))
    used = total - available if total is not None and available is not None else None
    used_percent = (used / total * 100.0) if total and used is not None else None
    return {
        "total_bytes": total,
        "used_bytes": used,
        "available_bytes": available,
        "used_percent": used_percent,
    }


def _process_status(state: str, *, gpu_memory_mib: int | None, gpu_utilization: float | None,
                    cpu_percent: float | None) -> tuple[str, str | None]:
    state_code = (state or "?").strip()[:1].upper()
    if state_code == "Z":
        return "dead", "zombie process"
    if state_code == "D":
        return "blocked", "uninterruptible sleep"
    if state_code == "T":
        return "stopped", "stopped process"
    if gpu_memory_mib and gpu_memory_mib >= 256:
        if gpu_utilization is not None and gpu_utilization >= 10:
            return "active", "GPU activity observed"
        if gpu_utilization is not None and gpu_utilization < 5 and cpu_percent is not None and cpu_percent < 5:
            return "idle", "GPU memory is held while utilization is low"
    if cpu_percent is not None and cpu_percent >= 20:
        return "active", "CPU-intensive process"
    return "unknown", None


def _process_snapshot(timeout: float) -> dict[int, dict[str, Any]]:
    lines = _command_lines(
        ["ps", "-U", str(os.geteuid()), "-o", "pid=,ppid=,uid=,pcpu=,pmem=,stat=,etime=,comm="],
        timeout,
    )
    if lines is None:
        return {}
    processes: dict[int, dict[str, Any]] = {}
    for line in lines:
        parts = line.split(None, 7)
        if len(parts) < 8:
            continue
        try:
            pid = int(parts[0])
        except ValueError:
            continue
        try:
            ppid = int(parts[1])
        except ValueError:
            ppid = 0
        if not (re.fullmatch(r"[A-Za-z][A-Za-z+<>=-]{0,7}", parts[5])
                and re.fullmatch(r"[0-9:-]{1,32}", parts[6])):
            continue
        raw_command = parts[7][:256].strip().split(None, 1)[0]
        # ``comm`` is executable-only on Linux, but macOS may still return a
        # full path. The management view promises a process name, never an
        # executable path or argv, so normalize both separators and strip it.
        command = raw_command.replace("\\", "/").rsplit("/", 1)[-1] or "unknown"
        processes[pid] = {
            "pid": pid,
            "ppid": ppid,
            "user": str(os.geteuid()),
            "cpu_percent": _number(parts[3]),
            "memory_percent": _number(parts[4]),
            "state": parts[5][:8],
            "elapsed": parts[6][:32],
            "command": management_activity.public_command(command),
        }
    return processes


def _amd_rows(args: list[str], timeout: float) -> list[dict[str, Any]]:
    """Accept the bounded AMD SMI monitor array and static gpu_data envelope."""
    if timeout <= 0:
        return []
    lines = _command_lines(["amd-smi", *args, "--json"], timeout)
    if not lines:
        return []
    try:
        data = json.loads("\n".join(lines))
    except (ValueError, RecursionError):
        return []
    rows = data.get("gpu_data") if isinstance(data, dict) else data
    if not isinstance(rows, list) or len(rows) > HARDWARE_PROCESS_LIMIT:
        return []
    seen: set[int] = set()
    for row in rows:
        index = row.get("gpu") if isinstance(row, dict) else None
        # Partition rows cannot be joined unambiguously by adapter index.
        if type(index) is not int or not 0 <= index < 65536 or index in seen:
            return []
        seen.add(index)
    return rows


def _amd_info(timeout: float) -> dict[int, tuple[str, str | None]]:
    info = {}
    for row in _amd_rows(["static", "--asic", "--driver"], timeout):
        asic, driver = row.get("asic"), row.get("driver")
        name = asic.get("market_name") if isinstance(asic, dict) else None
        version = driver.get("version") if isinstance(driver, dict) else None
        if not isinstance(name, str) or not re.fullmatch(r"AMD [a-zA-Z0-9 .()+_-]{1,120}", name):
            name = "AMD GPU"
        match = re.match(r"([0-9]+(?:\.[0-9]+){1,7})(?:-|$)", version) if isinstance(version, str) else None
        info[row["gpu"]] = (name, match[1] if match and len(match[1]) <= 64 else None)
    return info


def _amd_value(field: Any, units: tuple[str, ...], maximum: int, *, whole: bool = False) -> int | float | None:
    if not isinstance(field, dict) or field.get("unit") not in units:
        return None
    value = field.get("value")
    if type(value) not in (int, float) or not 0 <= value <= maximum:
        return None
    if whole and int(value) != value:
        return None
    return int(value) if whole else value


def _amd_cards(timeout: float) -> list[dict[str, Any]]:
    deadline = time.monotonic() + timeout
    rows = _amd_rows(["monitor", "-u", "-v", "-t", "-p"], timeout)
    if not rows:
        return []
    info = _amd_info(deadline - time.monotonic())
    cards = []
    for row in rows:
        index = row["gpu"]
        name, driver = info.get(index, ("AMD GPU", None))
        gfx = _amd_value(row.get("gfx"), ("%",), 100)
        # AMD SMI monitor labels binary MiB as MB. GFX is card-wide, even in WSL.
        used = _amd_value(row.get("vram_used"), ("MB", "MiB"), 2**30, whole=True)
        total = _amd_value(row.get("vram_total"), ("MB", "MiB"), 2**30, whole=True) or None
        if total is None or (used is not None and used > total):
            used = total = None
        temperature = _amd_value(row.get("hotspot_temperature"), ("C", "°C"), 200)
        power = _amd_value(row.get("power_usage"), ("W",), 10000)
        if all(v is None for v in (gfx, used, temperature, power)):
            continue
        cards.append({
            "index": index, "name": name, "driver_version": driver,
            "utilization_percent": gfx, "memory_utilization_percent": None,
            "memory_used_mib": used, "memory_total_mib": total,
            "temperature_c": temperature, "power_draw_w": power,
            "power_limit_w": _amd_value(row.get("max_power"), ("W",), 10000) or None,
            "status": "active" if gfx is not None and gfx >= 10 else "unknown",
            "processes": [],
        })
    return cards


def _gpu_snapshot(timeout: float, processes: dict[int, dict[str, Any]]) -> tuple[list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]]]:
    lines, query_error = _command_lines_with_error(
        [
            "nvidia-smi", "--query-gpu=index,uuid,name,driver_version,utilization.gpu,utilization.memory,"
            "memory.used,memory.total,temperature.gpu,power.draw,power.limit", "--format=csv,noheader,nounits",
        ],
        timeout,
    )
    if not lines:
        mismatch = bool(query_error and "Driver/library version mismatch" in query_error)
        if not mismatch and shutil.which("amd-smi"):
            cards = _amd_cards(timeout)
            if cards:
                return cards, [], [{"level": "warning", "code": "gpu_processes_incomplete",
                                    "message": "AMD SMI 显示整卡负载和热点温度，含宿主机活动。无法按进程分配显存或确认训练进度。",
                                    "pids": []}]
            message = "AMD SMI 未返回可用的显卡读数"
        elif mismatch:
            message = "NVIDIA GPU 采集被阻塞：驱动与 NVML 库版本不匹配"
        elif query_error and query_error.endswith(" unavailable"):
            message = "未找到可用的 nvidia-smi 或 amd-smi"
        else:
            message = "NVIDIA GPU 采集失败：nvidia-smi 当前不可用"
        return [], [], [{
            "level": "warning",
            "code": "gpu_telemetry_unavailable",
            "message": message,
            "pids": [],
        }]
    rows = list(csv.reader(io.StringIO("\n".join(lines)), skipinitialspace=True))
    gpus: list[dict[str, Any]] = []
    uuid_to_index: dict[str, int] = {}
    for row in rows:
        if len(row) < 11:
            continue
        index_value = _number(row[0], integer=True)
        if index_value is None:
            continue
        index = int(index_value)
        uuid = row[1].strip()
        uuid_to_index[uuid] = index
        utilization = _number(row[4])
        memory_used = _number(row[6], integer=True)
        memory_total = _number(row[7], integer=True)
        if utilization is not None and utilization >= 10:
            status = "active"
        elif memory_used is not None and memory_used >= 256 and utilization is not None and utilization < 5:
            status = "idle"
        elif utilization is not None and utilization < 5:
            status = "free"
        else:
            status = "unknown"
        gpus.append({
            "index": index,
            "name": row[2].strip() if re.fullmatch(r"[A-Za-z0-9 .()+_-]{1,128}", row[2].strip()) else "GPU",
            "driver_version": row[3].strip() if re.fullmatch(r"[0-9.]{1,64}", row[3].strip()) else None,
            "utilization_percent": utilization,
            "memory_utilization_percent": _number(row[5]),
            "memory_used_mib": memory_used,
            "memory_total_mib": memory_total,
            "temperature_c": _number(row[8], integer=True),
            "power_draw_w": _number(row[9]),
            "power_limit_w": _number(row[10]),
            "status": status,
            "processes": [],
        })

    if not gpus:
        return [], [], [{"level": "warning", "code": "gpu_telemetry_unavailable",
                         "message": "未读取到有效的 NVIDIA GPU 数据", "pids": []}]
    # GPU ownership is per PID, but utilization in this query is per card.
    # Do not request executable paths or copy card utilization into every row.
    app_lines = _command_lines(
        ["nvidia-smi", "--query-compute-apps=gpu_uuid,pid,used_memory", "--format=csv,noheader,nounits"],
        timeout,
    )
    gpu_by_index = {gpu["index"]: gpu for gpu in gpus}
    gpu_processes: list[dict[str, Any]] = []
    alerts: list[dict[str, Any]] = []
    incomplete = app_lines is None or len(app_lines) >= HARDWARE_PROCESS_LIMIT * 4
    for row in csv.reader(io.StringIO("\n".join(app_lines or [])), skipinitialspace=True):
        if len(row) != 3 or not re.fullmatch(r"[0-9]{1,10}", row[1].strip()):
            incomplete = True
            continue
        pid = int(row[1].strip())
        gpu_index = uuid_to_index.get(row[0].strip())
        gpu = gpu_by_index.get(gpu_index)
        if gpu is None:
            incomplete = True
            continue
        if gpu["status"] == "free":
            gpu["status"] = "unknown"
        if pid not in processes:
            # Other users, exited PIDs and table truncation are indistinguishable.
            # Keep only the card-level uncertainty. Do not expose their PIDs.
            incomplete = True
            continue
        current = dict(processes[pid])
        current["gpu_index"] = gpu_index
        current["gpu_memory_mib"] = _number(row[2], integer=True)
        current["gpu_utilization_percent"] = None
        current["status"], current["reason"] = _process_status(
            current.get("state", ""), gpu_memory_mib=current["gpu_memory_mib"],
            gpu_utilization=None, cpu_percent=current.get("cpu_percent"),
        )
        gpu_processes.append(current)
        gpu["processes"].append(current)
    if incomplete:
        for card in gpus:
            if card["status"] == "free":
                card["status"] = "unknown"
        alerts.append({"level": "warning", "code": "gpu_processes_incomplete",
                       "message": "部分 GPU 进程无法核实，暂不能确认显卡空闲", "pids": []})
    return gpus, gpu_processes, alerts


def hardware_snapshot(*, policy: ScanPolicy | None = None) -> dict[str, Any]:
    """Build a bounded, read-only hardware and process snapshot."""

    normalized = (policy or ScanPolicy()).normalized()
    started = time.perf_counter()
    memory = _read_memory_snapshot()
    total = memory.get("total_bytes")
    sample = management_activity.process_activity(normalized.command_timeout_seconds, total if isinstance(total, int) else None)
    processes, activity = sample if sample is not None else (_process_snapshot(normalized.command_timeout_seconds), None)
    gpus, gpu_processes, alerts = _gpu_snapshot(normalized.command_timeout_seconds, processes)
    all_processes: list[dict[str, Any]] = []
    gpu_pids = {item["pid"] for item in gpu_processes}
    for process in processes.values():
        if process["pid"] in gpu_pids:
            continue
        status, reason = _process_status(
            process.get("state", ""),
            gpu_memory_mib=None,
            gpu_utilization=None,
            cpu_percent=process.get("cpu_percent") if isinstance(process.get("cpu_percent"), (int, float)) else None,
        )
        process["gpu_index"] = None
        process["gpu_memory_mib"] = None
        process["gpu_utilization_percent"] = None
        process["status"] = status
        process["reason"] = reason
        all_processes.append(process)
    all_processes.extend(gpu_processes)
    all_processes.sort(key=lambda item: (
        not (item.get("activity", {}).get("gpu_device") or item["status"] in ("dead", "blocked", "stopped")),
        item["status"] not in ("dead", "blocked"),
        item["gpu_index"] is None,
        -(item.get("gpu_memory_mib") or 0),
        -(item.get("cpu_percent") or 0),
        item.get("pid", 0),
    ))
    dead = sorted({p["pid"] for p in all_processes if p["status"] == "dead"})
    blocked = sorted({p["pid"] for p in all_processes if p["status"] == "blocked"})
    if activity:
        activity["limited"] |= len(all_processes) > HARDWARE_PROCESS_LIMIT
    all_processes = all_processes[:HARDWARE_PROCESS_LIMIT]
    if activity:
        activity["device_pids"] = sorted({p["pid"] for p in all_processes if p["activity"]["gpu_device"] is True})
    idle_gpu = [item for item in gpu_processes if item.get("status") == "idle"]
    training = [item for item in gpu_processes if item.get("status") == "training"]
    if dead:
        alerts.append({"level": "warning", "code": "dead_processes", "message": f"发现 {len(dead)} 个僵尸或疑似残留进程", "pids": dead[:16]})
    if blocked:
        alerts.append({"level": "warning", "code": "blocked_processes", "message": f"发现 {len(blocked)} 个不可中断进程", "pids": blocked[:16]})
    for gpu in gpus:
        if gpu["status"] == "idle" and gpu["memory_used_mib"]:
            alerts.append({"level": "warning", "code": "gpu_idle_with_memory", "message": f"GPU {gpu['index']} 占用显存但利用率很低", "pids": [item["pid"] for item in gpu["processes"][:16]]})

    try:
        load1, load5, load15 = os.getloadavg()
    except (OSError, AttributeError):
        load1 = load5 = load15 = 0.0
    cores = max(1, os.cpu_count() or 1)
    gpu_blocker = next((item for item in alerts if item.get("code") == "gpu_telemetry_unavailable"), None)
    return {
        "version": HARDWARE_VERSION,
        **({"activity": activity} if activity else {}),
        "generated_at": utc_now(),
        "read_only": True,
        "sampling_ms": round((time.perf_counter() - started) * 1000),
        "available": bool(gpus) or bool(processes),
        "reason": None if gpus else (gpu_blocker["message"] if gpu_blocker else "nvidia-smi unavailable; CPU, memory, and process data may still be available"),
        "summary": {
            "training_process_count": len(training),
            "idle_gpu_process_count": len(idle_gpu),
            "dead_process_count": len(dead),
            "blocked_process_count": len(blocked),
            "gpu_count": len(gpus),
        },
        "cpu": {
            "logical_cores": cores,
            "load1": load1,
            "load5": load5,
            "load15": load15,
            "load_percent": load1 / cores * 100.0,
        },
        "memory": memory,
        "gpus": gpus,
        "processes": all_processes,
        "alerts": alerts[:32],
    }


def scan_inventory(
    *,
    default_cwd: str | Path,
    agentdock_version: str,
    server_name: str,
    policy: ScanPolicy | None = None,
) -> dict[str, Any]:
    """Build one authenticated, read-only inventory snapshot."""

    normalized = (policy or ScanPolicy()).normalized()
    roots = candidate_roots(default_cwd)
    projects, truncated = scan_projects(roots, normalized)
    necessary_walk = _WalkDiagnostics()
    necessary_files = find_necessary_files(roots, normalized, diagnostics=necessary_walk)
    category_counts: dict[str, int] = {}
    for project in projects:
        category = str(project.get("category") or "unknown")
        category_counts[category] = category_counts.get(category, 0) + 1
    return {
        "version": INVENTORY_VERSION,
        "generated_at": utc_now(),
        "read_only": True,
        "machine": {
            "hostname": socket.gethostname(),
            "os": platform.platform(),
            "arch": platform.machine(),
            "agentdock_version": agentdock_version,
            "server_name": server_name,
            "service": "running",
        },
        "manager": manager_status(),
        "projects": projects,
        "project_summary": {
            "raw_hit_count": len(projects),
            "category_counts": category_counts,
            "ownership_status": "manager_review_required",
        },
        "environment": {
            **_environment_snapshot(normalized),
            "necessary_files": necessary_files,
        },
        "scan": {
            "roots": [str(root) for root in roots],
            "max_depth": normalized.max_depth,
            "max_projects": normalized.max_projects,
            "truncated": truncated,
            "excluded_directory_count": len(EXCLUDED_DIR_NAMES),
            "excluded_directory_names": sorted(EXCLUDED_DIR_NAMES),
            "skips_hidden_and_linked_directories": True,
            "necessary_walk": asdict(necessary_walk),
        },
    }


_MEMORY_SECTIONS = frozenset({"agents", "projects", "history", "evidence", "isolated-drill"})
_DIRECTORY_FLAGS = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW


def _read_manager_text(directory: int, name: str, limit: int) -> tuple[os.stat_result, bytes]:
    # Follow the descriptor-relative read pattern used by workspace_git.
    fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory)
    with os.fdopen(fd, "rb") as handle:
        info = os.fstat(fd)
        if not filemode.S_ISREG(info.st_mode) or info.st_nlink != 1:
            raise FileNotFoundError(name)
        return info, handle.read(limit)


@dataclass(frozen=True)
class _ManagerDirectory:
    path: Path
    directory: os.stat_result
    index: os.stat_result


def _manager_memory_directory(*, memory_root: str | Path | None = None) -> _ManagerDirectory | None:
    """Require a unique host partition or an explicit legacy index binding."""
    configured_root = memory_root or os.environ.get("AGENTSDOCK_MANAGER_MEMORY_ROOT")
    storage = Path(configured_root).expanduser() if configured_root else Path.home() / MANAGER_MEMORY_RELATIVE_ROOT
    hostname = socket.gethostname().casefold()
    selected = None
    try:
        if storage.is_symlink() or not hostname:
            return None
        storage = storage.resolve(strict=True)
        for candidate in (storage, *storage.iterdir()):
            try:
                directory = os.open(candidate, _DIRECTORY_FLAGS)
                try:
                    binding = os.fstat(directory)
                    index, raw = _read_manager_text(directory, "00-index.md", 2048)
                finally:
                    os.close(directory)
            except OSError:
                continue
            title = raw.decode("utf-8-sig", errors="replace").partition("\n")[0].strip()
            # Old caretaker indexes put the exact hostname in the title.
            match = re.fullmatch(r"#+ .*?\(`([^`]+)`\) 机器大管家记忆索引", title)
            if match:
                if match[1].casefold() != hostname:
                    if candidate.name.casefold() == hostname:
                        return None
                    continue
            elif candidate.name.casefold() != hostname:
                continue
            if selected is not None:
                return None
            selected = _ManagerDirectory(candidate, binding, index)
    except (OSError, RuntimeError):
        return None
    return selected


def _manager_artifacts(root: _ManagerDirectory) -> Iterable[tuple[str, int, os.stat_result]]:
    """List and read the same bounded set through pinned directory descriptors."""
    count = 0
    descriptor = os.open(root.path, _DIRECTORY_FLAGS)
    try:
        index = os.stat("00-index.md", dir_fd=descriptor, follow_symlinks=False)
        if (not os.path.samestat(root.directory, os.fstat(descriptor))
                or not os.path.samestat(root.index, index) or index.st_ctime_ns != root.index.st_ctime_ns):
            raise FileNotFoundError("manager registration changed")
        for folder, children, names, directory in os.fwalk(".", dir_fd=descriptor):
            parent = Path(folder)
            if parent.parts and ("00-index.md" in names or "00-index.md" in children):
                children.clear()
                continue
            if not parent.parts:
                children[:] = sorted(_MEMORY_SECTIONS.intersection(children))
            elif len(parent.parts) >= 3:
                children.clear()
            else:
                children.sort()
            for name in sorted(names, key=lambda value: (value != "00-index.md", value)):
                if Path(name).suffix.casefold() not in MANAGER_FILE_EXTENSIONS:
                    continue
                try:
                    info = os.stat(name, dir_fd=directory, follow_symlinks=False)
                except OSError:
                    continue
                if filemode.S_ISREG(info.st_mode) and info.st_nlink == 1:
                    yield str(parent / name), directory, info
                    count += 1
                    if count >= 200:
                        return
    finally:
        os.close(descriptor)


def manager_status(*, memory_root: str | Path | None = None) -> dict[str, Any]:
    """Read manager registration and artifact metadata without reading reports."""

    root = _manager_memory_directory(memory_root=memory_root)
    files: list[dict[str, Any]] = []
    text = None
    if root is not None:
        try:
            for relative, directory, info in _manager_artifacts(root):
                if relative == "00-index.md":
                    _, raw = _read_manager_text(directory, relative, 16_384)
                    text = raw.decode("utf-8", errors="replace")
                files.append({
                    "path": str(root.path / relative),
                    "relative_path": relative,
                    "size_bytes": info.st_size,
                    "modified_at": datetime.fromtimestamp(info.st_mtime, timezone.utc).isoformat().replace("+00:00", "Z"),
                })
        except OSError:
            text = None
    status = "planned"
    phase = None
    next_action = None
    if text is None:
        files.clear()
    else:
        status = "trial"
        for line in text.splitlines():
            lowered = line.casefold()
            if phase is None and ("phase" in lowered or "阶段" in line):
                phase = line.lstrip("# -*").strip()[:240]
            if next_action is None and ("next action" in lowered or "下一步" in line):
                next_action = line.lstrip("# -*").strip()[:240]
    evidence = [item for item in files if item["relative_path"].startswith("evidence/")]
    history = [item for item in files if item["relative_path"].startswith("history/")]
    return {
        "configured": text is not None,
        "status": status,
        "name": f"{socket.gethostname()} 机器大管家",
        "memory_layout_version": 1,
        "memory_root": str(root.path) if text is not None and root else "",
        "current_phase": phase,
        "next_action": next_action,
        "file_count": len(files),
        "evidence_count": len(evidence),
        "history_count": len(history),
        "files": files,
    }


def manager_file(relative_path: str, *, memory_root: str | Path | None = None,
                 max_bytes: int = MANAGER_FILE_MAX_BYTES) -> dict[str, Any]:
    """Read one bounded text artifact from the manager's private memory directory.

    The caller supplies a relative path returned by ``manager_status``.  The
    path must remain inside the selected machine directory and use a known text
    extension.  This endpoint is intentionally read-only and never follows a
    symlink outside the memory root.
    """

    requested = str(relative_path or "")
    path = Path(requested)
    if (not requested or path.is_absolute() or str(path) != requested
            or ".." in path.parts or "\x00" in requested or len(path.parts) > 4):
        raise ValueError("invalid manager artifact path")
    if path.suffix.casefold() not in MANAGER_FILE_EXTENSIONS:
        raise ValueError("manager file type is not readable")
    root = _manager_memory_directory(memory_root=memory_root)
    if root is None:
        raise FileNotFoundError(requested)
    bounded = max(1, min(int(max_bytes), MANAGER_FILE_MAX_BYTES))
    try:
        for relative, directory, _ in _manager_artifacts(root):
            if relative == requested:
                stat, raw = _read_manager_text(directory, path.name, bounded + 1)
                break
        else:
            raise FileNotFoundError(requested)
    except OSError as exc:
        raise FileNotFoundError(requested) from exc
    truncated = len(raw) > bounded
    content = raw[:bounded].decode("utf-8", errors="replace")
    return {
        "version": 1,
        "read_only": True,
        "relative_path": requested,
        "size_bytes": stat.st_size,
        "modified_at": datetime.fromtimestamp(stat.st_mtime, timezone.utc).isoformat().replace("+00:00", "Z"),
        "truncated": truncated,
        "content": content,
    }


__all__ = [
    "DEFAULT_MAX_DEPTH",
    "DEFAULT_MAX_PROJECTS",
    "HARDWARE_VERSION",
    "INVENTORY_VERSION",
    "ScanPolicy",
    "candidate_roots",
    "find_necessary_files",
    "scan_inventory",
    "scan_projects",
    "hardware_snapshot",
    "manager_file",
    "manager_status",
]
