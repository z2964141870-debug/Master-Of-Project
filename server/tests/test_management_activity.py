"""Only synthetic procfs fixtures and isolated command streams."""
from __future__ import annotations

import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

if __package__ and __package__.startswith("server."):
    from .. import management_activity as activity, management_inventory as inventory
else:
    import management_activity as activity
    import management_inventory as inventory


BOOT = "11111111-2222-3333-4444-555555555555"


class ProcessActivityTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.proc = Path(directory.name)
        self.boot = self.proc / "sys/kernel/random/boot_id"
        self.boot.parent.mkdir(parents=True)
        self.boot.write_text(BOOT)
        (self.proc / "uptime").write_text("500.50 12.00")
        for mock in (
            patch.object(activity, "_PROC", self.proc),
            patch.object(activity, "sys", platform="linux"),
            patch.object(inventory, "_read_memory_snapshot", return_value={"total_bytes": 1048576}),
            patch.object(inventory, "_command_lines_with_error", return_value=(None, "nvidia-smi unavailable")),
        ):
            mock.start()
            self.addCleanup(mock.stop)

    def process(self, pid=18, *, name="python3.11", start=240, ticks=50, state="S", read=30, write=40,
                handles=()):
        directory = self.proc / str(pid)
        (directory / "fd").mkdir(parents=True, exist_ok=True)
        # Fields 3, 4, 14, 15, 22 and 24 of proc_pid_stat.
        fields = [state, "1"] + ["0"] * 9 + [str(ticks), "3"] + ["0"] * 6 + [str(start), "0", "2"]
        (directory / "stat").write_text(f"{pid} ({name}) " + " ".join(fields))
        (directory / "io").write_text(f"rchar: 123\nread_bytes: {read}\nwrite_bytes: {write}\ncancelled_write_bytes: 999\n")
        for index, target in enumerate(handles):
            (directory / "fd" / str(index)).symlink_to(target)
        return directory

    def test_two_manual_reads_expose_counters_not_content(self):
        directory = self.process(handles=("/private/hidden", "/dev/nvidia0"))
        (directory / "cmdline").write_text("secret")
        (directory / "environ").write_text("secret")
        seen = []
        original = activity._read

        def observe(path, *args, **kwargs):
            seen.append(Path(path).name)
            return original(path, *args, **kwargs)

        with patch.object(activity, "_read", side_effect=observe):
            first = inventory.hardware_snapshot()
            self.process(ticks=70, read=300, write=410)
            second = inventory.hardware_snapshot()
        self.assertEqual({"boot_id", "uptime", "stat", "io"}, set(seen))
        self.assertEqual(first["activity"]["boot_id"], second["activity"]["boot_id"])
        self.assertRegex(first["activity"]["boot_id"], r"^[a-f0-9]{16}$")
        self.assertEqual(first["activity"]["device_pids"], [18])
        self.assertEqual(first["activity"]["examined"], 1)
        self.assertEqual(first["activity"]["inaccessible"], 0)
        self.assertFalse(first["activity"]["limited"])
        self.assertTrue(first["available"])
        self.assertEqual(first["alerts"][0]["code"], "gpu_telemetry_unavailable")
        self.assertEqual(first["gpus"], [])
        row = first["processes"][0]
        self.assertEqual(row["command"], "python3.11")
        self.assertEqual(row["activity"], {"start_ticks": 240, "cpu_ticks": 53, "read_bytes": 30,
                                           "write_bytes": 40, "gpu_device": True})
        self.assertEqual(second["processes"][0]["activity"], dict(row["activity"], cpu_ticks=73,
                                                                  read_bytes=300, write_bytes=410))
        for marker in ("secret", "hidden", BOOT, "/dev/", str(self.proc)):
            self.assertNotIn(marker, json.dumps(first, allow_nan=False))

    def test_matching_device_paths_and_neutral_status(self):
        for pid, handle in enumerate(("/dev/dxg", "/dev/nvidia1", "/dev/nvidiactl", "/dev/nvidia-uvm",
                                      "/dev/nvidia0 (deleted)", "/tmp/dev/nvidia0", "/dev/dri/renderD128"), 1):
            self.process(pid, handles=(handle,))
        result = inventory.hardware_snapshot()
        self.assertEqual(result["activity"]["device_pids"], [1, 2])
        self.assertEqual(result["summary"]["training_process_count"], 0)
        self.assertTrue(all(row["status"] == "unknown" for row in result["processes"]))

    def test_procfs_takes_precedence_over_ps_and_preserves_low_cpu_device_users_and_anomalies(self):
        for pid in range(80, 153):
            self.process(pid, ticks=1000)
        for pid, state in enumerate(("D", "Z", "T", "t"), 220):
            self.process(pid, state=state)
        self.process(330, handles=("/dev/nvidia3",))
        with patch.object(inventory, "_process_snapshot", side_effect=AssertionError):
            result = inventory.hardware_snapshot()
        self.assertEqual(len(result["processes"]), inventory.HARDWARE_PROCESS_LIMIT)
        self.assertTrue({220, 221, 222, 223, 330} <= {p["pid"] for p in result["processes"]})
        self.assertEqual(result["activity"]["device_pids"], [330])
        self.assertTrue(result["activity"]["limited"])
        self.assertEqual(result["summary"]["blocked_process_count"], 1)
        self.assertEqual(result["summary"]["dead_process_count"], 1)

    def test_absent_boot_marker_disables_comparison(self):
        self.process()
        for broken in ("", "private-hostname", "1" * 66):
            self.boot.write_text(broken)
            result = inventory.hardware_snapshot()
            self.assertNotIn("activity", result)
            self.assertNotIn("activity", result["processes"][0])
        self.boot.unlink()
        self.assertNotIn("activity", inventory.hardware_snapshot())

    def test_pid_reuse_and_boot_change_produce_distinct_identities(self):
        self.process()
        a = inventory.hardware_snapshot()
        self.process(start=250)
        b = inventory.hardware_snapshot()
        self.boot.write_text(BOOT.replace("1", "e"))
        c = inventory.hardware_snapshot()
        self.assertNotEqual(a["processes"][0]["activity"]["start_ticks"], b["processes"][0]["activity"]["start_ticks"])
        self.assertNotEqual(b["activity"]["boot_id"], c["activity"]["boot_id"])

    def test_skip_process_that_changes_during_read(self):
        self.process()
        before = ("python", "R", 1, 57, 25, 0)
        for after in (("python", "R", 1, 60, 25, 0), ("python", "R", 1, 57, 24, 0), ProcessLookupError()):
            with patch.object(activity, "_record", side_effect=[before, after]):
                snapshot = inventory.hardware_snapshot()
            self.assertFalse(snapshot["processes"])
            self.assertEqual(snapshot["activity"]["inaccessible"], 1)

    def test_skip_foreign_owner_before_reading_process(self):
        self.process()
        with patch.object(activity.os, "geteuid", return_value=os.geteuid() + 1), \
                patch.object(activity, "_record", side_effect=AssertionError):
            snapshot = inventory.hardware_snapshot()
        self.assertEqual(snapshot["activity"]["examined"], 0)
        self.assertEqual(snapshot["processes"], [])

    def test_untrusted_names_and_broken_io_are_safe(self):
        d = self.process(name="/private/key) --token\nuser", read=-3, write=1 << 60)
        (d / "fd").rmdir()
        snapshot = inventory.hardware_snapshot()
        self.assertEqual(snapshot["activity"]["inaccessible"], 1)
        row = snapshot["processes"][0]
        self.assertEqual(row["command"], "unknown")
        self.assertNotIn("token", json.dumps(snapshot))
        self.assertIsNone(row["activity"]["gpu_device"])
        self.assertIsNone(row["activity"]["read_bytes"])
        self.assertIsNone(row["activity"]["write_bytes"])
        self.assertEqual(row["activity"]["cpu_ticks"], 53)

    def test_unreadable_descriptor_does_not_claim_no_gpu(self):
        self.process(handles=("/dev/nvidia0",))
        with patch.object(activity.os, "readlink", side_effect=PermissionError):
            snapshot = inventory.hardware_snapshot()
        self.assertIsNone(snapshot["processes"][0]["activity"]["gpu_device"])
        self.assertEqual(snapshot["activity"]["inaccessible"], 1)

    def test_skip_malformed_stat_and_links(self):
        original = self.process(18)
        (self.proc / "19").symlink_to(original)
        (self.process(20) / "stat").write_text("20 (bad) Z 1")
        (self.process(21) / "stat").write_bytes(b"x" * 4097)
        linked = self.process(22) / "stat"
        linked.unlink()
        linked.symlink_to(original / "stat")
        self.process(23, ticks=1 << 53)
        snapshot = inventory.hardware_snapshot()
        self.assertEqual([row["pid"] for row in snapshot["processes"]], [18])
        self.assertEqual(snapshot["activity"]["inaccessible"], 5)

    def test_limits_handle_reads_and_scan_work(self):
        self.process(18, handles=("/dev/null",) * 3)
        self.process(20, handles=("/dev/null",) * 2)
        for bound in ("_MAX_FDS", "_MAX_FDS_PER_PID"):
            with patch.object(activity, bound, 1):
                snapshot = inventory.hardware_snapshot()
                self.assertTrue(snapshot["activity"]["limited"])
                self.assertTrue(all(p["activity"]["gpu_device"] is None for p in snapshot["processes"]))
        for bound in ("_MAX_PROCESSES", "_MAX_ENTRIES", "_MAX_SECONDS"):
            with patch.object(activity, bound, 0):
                snapshot = inventory.hardware_snapshot()
                self.assertTrue(snapshot["activity"]["limited"])
                self.assertEqual(snapshot["activity"]["examined"], 0)

    def test_two_cards_one_pid_no_per_process_utilization_or_training_inference(self):
        self.process(handles=("/dev/nvidia0", "/dev/nvidia1"))
        cards = [f"{i}, GPU-{i}, Test GPU, 500.0, 95, 33, 3000, 24576, 40, 60, 350" for i in range(2)]
        apps = ["GPU-0, 18, 1024", "GPU-1, 18, 2048"]
        with patch.object(inventory, "_command_lines_with_error", side_effect=[(cards, None), (apps, None)]) as run:
            snapshot = inventory.hardware_snapshot()
        self.assertNotIn("process_name", str(run.call_args))
        self.assertEqual(snapshot["activity"]["device_pids"], [18])
        self.assertEqual([g["status"] for g in snapshot["gpus"]], ["active", "active"])
        self.assertEqual(len(snapshot["processes"]), 2)
        self.assertEqual(snapshot["processes"][0]["activity"], snapshot["processes"][1]["activity"])
        for p in snapshot["processes"]:
            self.assertEqual(p["status"], "unknown")
            self.assertIsNone(p["gpu_utilization_percent"])

    def test_external_pid_omitted_and_incomplete_probe_is_not_free(self):
        self.process()
        cards = ["0, GPU-0, Test GPU, 500.0, 1, 1, 16, 24576, 40, 60, 350"]
        for apps in (["GPU-0, 999990, 32"], None, ["bad row"]):
            with patch.object(inventory, "_command_lines_with_error", side_effect=[(cards, None), (apps, None)]):
                snapshot = inventory.hardware_snapshot()
            self.assertNotIn("999990", json.dumps(snapshot))
            self.assertEqual(snapshot["gpus"][0]["status"], "unknown")
            self.assertEqual(snapshot["summary"]["dead_process_count"], 0)
            self.assertEqual(snapshot["alerts"][0]["code"], "gpu_processes_incomplete")

    def test_missing_or_failed_gpu_probe_redacts_details(self):
        self.process()
        for lines, error in (([], None), (["error"], None), (None, "/private/key --token test")):
            with patch.object(inventory, "_command_lines_with_error", return_value=(lines, error)):
                result = inventory.hardware_snapshot()
            self.assertNotIn("token", json.dumps(result))
            self.assertEqual(result["alerts"][0]["code"], "gpu_telemetry_unavailable")
            self.assertIn("activity", result)


class ProbeLimitsTests(unittest.TestCase):
    def probe(self, program, timeout=2):
        return inventory._command_lines_with_error([sys.executable, "-I", "-B", "-S", "-c", program], timeout)

    def test_normal_failure_and_timeout(self):
        self.assertEqual(self.probe("print('hello')"), (["hello"], None))
        self.assertEqual(self.probe("import sys;sys.exit('private')"), (None, "probe failed"))
        self.assertEqual(self.probe("import time;time.sleep(5)", 0.05)[0], None)
        self.assertEqual(self.probe("import sys;sys.exit('Driver/library version mismatch')")[1],
                         "Driver/library version mismatch")

    def test_stream_bound_applies_to_both_streams(self):
        self.assertEqual(len(self.probe("print('x\\n'*400)")[0]), inventory.HARDWARE_PROCESS_LIMIT * 4)
        for stream in ("stdout", "stderr"):
            self.assertEqual(self.probe(f"import sys;sys.{stream}.write('x'*200000)"), (None, "probe output too large"))


if __name__ == "__main__":
    unittest.main()
