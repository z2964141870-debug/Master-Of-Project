"""AMD SMI card samples must never imply ownership or scheduling availability."""
import json
from unittest.mock import patch

import pytest

if __package__ and __package__.startswith("server."):
    from .. import management_inventory as inventory
else:
    import management_inventory as inventory


def monitor(index=0, gfx=0):
    return dict(gpu=index, gfx=dict(value=gfx, unit="%"),
                vram_used=dict(value=120, unit="MB"), vram_total=dict(value=8192, unit="MB"),
                hotspot_temperature=dict(value=43, unit="C"),
                power_usage=dict(value=15, unit="W"), max_power=dict(value=0, unit="W"))


def metadata(index=0):
    return dict(gpu=index, asic=dict(market_name=f"AMD Radeon Test {index}", serial="private"),
                driver=dict(version="26.2.1-private"))


def snapshot(monitors, static=None, nvidia=None, error="nvidia-smi unavailable"):
    def query(command, timeout):
        assert 0 < timeout <= 2
        if command[0] == "nvidia-smi":
            return nvidia, error
        if command == ["amd-smi", "monitor", "-u", "-v", "-t", "-p", "--json"]:
            return monitors, None
        assert command == ["amd-smi", "static", "--asic", "--driver", "--json"]
        return static, None

    with patch.object(inventory.shutil, "which", return_value="amd-smi"), \
            patch.object(inventory, "_command_lines_with_error", side_effect=query) as run:
        result = inventory._gpu_snapshot(2, {12: {"pid": 12}})
        assert len(run.call_args_list) <= 3
        return result


def test_card_only_zero_activity_is_not_idle_free_or_a_process():
    cards, pids, alerts = snapshot([json.dumps([monitor()])], [json.dumps({"gpu_data": [metadata()]})])
    assert cards == [dict(index=0, name="AMD Radeon Test 0", driver_version="26.2.1",
                          utilization_percent=0, memory_utilization_percent=None,
                          memory_used_mib=120, memory_total_mib=8192, temperature_c=43,
                          power_draw_w=15, power_limit_w=None, status="unknown", processes=[])]
    assert not pids and not alerts[0]["pids"]
    assert alerts[0]["code"] == "gpu_processes_incomplete"
    assert "整卡" in alerts[0]["message"] and "private" not in json.dumps(cards)


def test_multiple_cards_use_indexes_and_never_share_card_load_with_processes():
    cards, pids, _ = snapshot([json.dumps([monitor(1, 99), monitor(0)])],
                              [json.dumps({"gpu_data": [metadata(0), metadata(1)]})], nvidia=[], error=None)
    assert [(c["name"], c["status"]) for c in cards] == [("AMD Radeon Test 1", "active"),
                                                          ("AMD Radeon Test 0", "unknown")]
    assert not pids and not any(c["processes"] for c in cards)


@pytest.mark.parametrize("bad", [None, [], ["{"], ["null"], ["[]"], ["1"], ['{"error":"private"}'],
                                 ["[" * 2000], [json.dumps([monitor(), monitor()])],
                                 [json.dumps([monitor(True)])], [json.dumps([{"gpu": 0, "gfx": "N/A"}])]])
def test_broken_or_partitioned_output_is_not_a_zero_sample(bad):
    cards, pids, alerts = snapshot(bad)
    assert not cards and not pids and alerts[0]["code"] == "gpu_telemetry_unavailable"
    assert "private" not in str(alerts)


def test_units_ranges_and_unknown_driver():
    m = monitor(gfx=101)
    m["vram_used"]["value"] = 99999
    m["hotspot_temperature"]["unit"] = "F"
    m["max_power"]["value"] = False
    cards, _, _ = snapshot([json.dumps([m])])
    assert cards[0]["name"] == "AMD GPU"
    assert all(cards[0][k] is None for k in ("driver_version", "temperature_c", "power_limit_w",
                                             "memory_used_mib", "memory_total_mib", "utilization_percent"))
    assert cards[0]["power_draw_w"] == 15


def test_version_mismatch_is_preserved_when_both_tools_exist():
    assert "NVML" in snapshot([json.dumps([monitor()])], error="Driver/library version mismatch")[2][0]["message"]


def test_environment_uses_same_bounded_identity_probe():
    with patch.object(inventory, "_run_version", return_value=None), \
            patch.object(inventory.shutil, "which", return_value="amd-smi"), \
            patch.object(inventory, "_command_lines", return_value=[json.dumps({"gpu_data": [metadata()]})]):
        assert inventory._environment_snapshot(inventory.ScanPolicy())["gpu"] == "AMD Radeon Test 0, 26.2.1"
