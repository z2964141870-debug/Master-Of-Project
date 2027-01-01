from __future__ import annotations

if __package__ and __package__.startswith("server."):
    from .. import management_inventory
else:
    import management_inventory


def test_hardware_snapshot_is_bounded_and_read_only(monkeypatch):
    monkeypatch.setattr(management_inventory.shutil, "which", lambda _name: None)
    monkeypatch.setattr(management_inventory.management_activity, "process_activity", lambda *_: None)

    snapshot = management_inventory.hardware_snapshot()

    assert snapshot["version"] == management_inventory.HARDWARE_VERSION
    assert snapshot["read_only"] is True
    assert snapshot["summary"]["gpu_count"] == 0
    assert isinstance(snapshot["processes"], list)
    assert len(snapshot["processes"]) <= management_inventory.HARDWARE_PROCESS_LIMIT
    assert all("command" in process and "args" not in process for process in snapshot["processes"])


def test_process_status_distinguishes_activity_idle_and_blocked():
    assert management_inventory._process_status(
        "R", gpu_memory_mib=4096, gpu_utilization=75, cpu_percent=40,
    )[0] == "active"
    assert management_inventory._process_status(
        "S", gpu_memory_mib=4096, gpu_utilization=0, cpu_percent=0,
    )[0] == "idle"
    assert management_inventory._process_status(
        "D", gpu_memory_mib=None, gpu_utilization=None, cpu_percent=0,
    )[0] == "blocked"


def test_nvml_failure_is_visible_as_a_blocked_telemetry_alert(monkeypatch):
    def command_result(command, _timeout):
        if command[0] == "nvidia-smi":
            return None, "Failed to initialize NVML: Driver/library version mismatch"
        return [], None

    monkeypatch.setattr(management_inventory, "_command_lines_with_error", command_result)

    gpus, processes, alerts = management_inventory._gpu_snapshot(1.0, {})

    assert gpus == []
    assert processes == []
    assert alerts[0]["code"] == "gpu_telemetry_unavailable"
    assert "版本不匹配" in alerts[0]["message"]
