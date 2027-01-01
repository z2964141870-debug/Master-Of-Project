"""Synthetic hardware, disposable SQLite and admission receipts. No job runs."""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
import json
from pathlib import Path
import sqlite3
import tempfile
import threading
import unittest
from unittest.mock import patch

if __package__ and __package__.startswith("server."):
    from .. import management_dispatch as dispatch
else:
    import management_dispatch as dispatch

NOW = 1700000000
JOB = {"id": "job_fixture", "_revision": "job_rev_1", "enabled": True,
       "manual_run_pending": False, "backend": "codex", "prompt": "excluded-prompt",
       "chat_references": [{"session_id": "excluded-target"}], "session_id": "excluded-session"}
TASK = {"origin": "fixture-controller", "occurrence": "exp-1", "project": "fixture-topic",
        "requirements": {"python": "3.11", "torch": "2.4+cu121"}, "ram_mib": 8192, "vram_mib": 12000}


def machine(host="lab-a", *, load=15, total=24576, sampled=NOW):
    when = datetime.fromtimestamp(sampled, timezone.utc).isoformat().replace("+00:00", "Z")
    return {
        "host": host, "online": True, "verified": True, "verified_at": when, "worker": host + "-manager",
        "project": TASK["project"], "backend": JOB["backend"], "dependencies": dict(TASK["requirements"]),
        "hardware": {
            "version": 1, "read_only": True, "available": True, "generated_at": when, "reason": None,
            "cpu": {"load_percent": load}, "memory": {"available_bytes": 20000 * dispatch.MIB},
            "summary": {"training_process_count": 0, "blocked_process_count": 0, "dead_process_count": 0,
                        "idle_gpu_process_count": 0, "gpu_count": 1},
            "gpus": [{"index": 0, "memory_total_mib": total, "memory_used_mib": 128,
                      "utilization_percent": 1, "status": "free", "processes": []}],
            "processes": [{"status": "active"}],
        },
    }


class DispatchTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.path = Path(temp.name) / "synthetic.db"
        guard = patch.object(dispatch.jobs, "api_request", side_effect=AssertionError("real request"))
        self.api = guard.start()
        self.addCleanup(guard.stop)
        self.addCleanup(self.api.assert_not_called)
        self.open()
        self.task = self.register()

    def open(self):
        self.db = sqlite3.connect(self.path)
        self.addCleanup(self.db.close)
        dispatch.initialize(self.db)

    def write(self, action, *args, **kwargs):
        with self.db:
            self.db.execute("BEGIN IMMEDIATE")
            return action(self.db, *args, **{"now": NOW, **kwargs})

    def register(self, **changes):
        return self.write(dispatch.register, **{**TASK, "job": JOB, **changes})

    def reserve(self, **changes):
        return self.write(dispatch.reserve, self.task, [machine()], **{"job": JOB, **changes})

    def status(self, now=NOW):
        return dispatch.status(self.db, self.task, now=now)

    def admit(self, lease, **changes):
        self.write(dispatch.admit, self.task, **{"job": JOB, "machine": machine(),
                                                "lease_id": lease["lease_id"], **changes})

    def finish(self, lease, **changes):
        self.write(dispatch.finish, self.task, **{"outcome": "completed", "receipt": "receipt-1",
                   "host": lease["owner"], "worker": lease["worker"], "lease_id": lease["lease_id"], **changes})

    def test_occurrence_dedupe_conflict_identity_privacy(self):
        self.assertEqual(self.task, self.register(now=NOW + 5))
        self.assertNotIn("excluded-", json.dumps(self.status()))
        self.assertNotEqual(self.task, self.register(origin="fixture-other"))
        self.assertNotEqual(self.task, self.register(occurrence="exp-2"))
        for change in ({"ram_mib": 7}, {"job": {**JOB, "_revision": "other"}},
                       {"job": {**JOB, "enabled": False}}, {"job": {**JOB, "manual_run_pending": True}},
                       {"vram_mib": False}, {"occurrence": " "}, {"requirements": {}}):
            with self.subTest(change=list(change)), self.assertRaises(ValueError):
                self.register(**change)

    def test_ranks_load_then_free_single_card_and_records_evidence(self):
        options = [machine("lab-b", load=30), machine("lab-a", load=10, total=16000),
                   machine("lab-c", load=10), machine("lab-d", load=1, total=8000)]
        result = dispatch.recommend(self.db, self.task, options, now=NOW)
        self.assertEqual("lab-c", result["selected"]["host"])
        self.assertEqual(24448, result["selected"]["vram_free_mib"])
        self.assertEqual("insufficient_card_memory", result["candidates"][-1]["reason"])
        self.assertEqual("registered", self.status()["state"])
        lease = self.write(dispatch.reserve, self.task, options, job=JOB)
        self.assertEqual(result, lease["decision"])
        self.assertEqual("lab-c-manager", lease["worker"])

    def test_unknown_or_incompatible_never_selects(self):
        for field, bad in (
            ("online", None), ("verified", False), ("verified_at", "malformed"), ("project", "different"),
            ("backend", "other"), ("dependencies.torch", "wrong"), ("hardware.available", None),
            ("hardware.cpu.load_percent", float("nan")), ("hardware.cpu.load_percent", 82),
            ("hardware.memory.available_bytes", None), ("hardware.memory.available_bytes", 2048),
            ("hardware.summary.training_process_count", 1), ("hardware.summary.dead_process_count", None),
            ("hardware.summary.idle_gpu_process_count", 2), ("hardware.summary.blocked_process_count", True),
            ("hardware.processes", []), ("hardware.processes", [{"status": "training"}]),
            ("hardware.processes", [{"status": "unknown", "gpu_index": 0}]),
            ("hardware.processes", [{"status": "unrecognized"}]),
            ("hardware.reason", "driver unavailable"), ("hardware.gpus", []),
            ("hardware.gpus.0.utilization_percent", None), ("hardware.gpus.0.processes", [{"pid": 5}]),
            ("hardware.gpus.0.memory_used_mib", -1), ("hardware.gpus.0.status", "unknown"),
        ):
            under_test = machine()
            path = field.split(".")
            parent = under_test
            for key in path[:-1]:
                parent = parent[int(key) if key.isdigit() else key]
            parent[path[-1]] = bad
            with self.subTest(field=field, value=bad), self.assertRaises(ValueError):
                self.write(dispatch.reserve, self.task, [under_test], job=JOB)
        for options in ([], [machine(), machine()], [machine(sampled=NOW - 91)], [machine(sampled=NOW + 1)]):
            with self.assertRaises(ValueError):
                self.write(dispatch.reserve, self.task, options, job=JOB)
        self.assertEqual("registered", self.status()["state"])

    def test_same_second_fraction_is_current(self):
        sample = machine()
        sample["hardware"]["generated_at"] = sample["verified_at"].replace("Z", ".654321Z")
        choice = dispatch.recommend(self.db, self.task, [sample], now=NOW)["selected"]
        self.assertEqual("lab-a", choice["host"])

    def test_one_card_must_hold_entire_workload(self):
        dual = machine(total=8192)
        hw = dual["hardware"]
        hw["summary"]["gpu_count"] = 2
        hw["gpus"].append({**hw["gpus"][0], "index": 1})
        self.assertIsNone(dispatch.recommend(self.db, self.task, [dual], now=NOW)["selected"])
        hw["gpus"][1]["memory_total_mib"] = 16384
        hw["gpus"][1]["index"] = 0
        self.assertIsNone(dispatch.recommend(self.db, self.task, [dual], now=NOW)["selected"])
        hw["gpus"][1]["index"] = 1
        lease = self.write(dispatch.reserve, self.task, [dual], job=JOB)
        self.assertEqual(1, lease["decision"]["selected"]["gpu_index"])
        with self.assertRaises(ValueError):
            self.admit(lease, machine=machine())

    def test_inventory_contract_with_only_synthetic_probes(self):
        fixture = machine()
        scanner = dispatch.inventory
        outputs = [(["801 1 user 21 2 R 00:20 synthetic"], None),
                   (["0, GPU-x, Test GPU, 500.0, 1, 1, 128, 24576, 40, 60, 350"], None),
                   ([], None)]
        with (patch.object(scanner.management_activity, "process_activity", return_value=None),
              patch.object(scanner, "_command_lines_with_error", side_effect=outputs),
              patch.object(scanner, "_read_memory_snapshot", return_value=fixture["hardware"]["memory"]),
              patch.object(scanner, "utc_now", return_value=fixture["verified_at"]),
              patch.object(scanner.os, "getloadavg", return_value=(2, 2, 2)),
              patch.object(scanner.os, "cpu_count", return_value=8)):
            fixture["hardware"] = scanner.hardware_snapshot()
        choice = dispatch.recommend(self.db, self.task, [fixture], now=NOW)["selected"]
        self.assertEqual(24448, choice["vram_free_mib"])
        self.assertEqual(25, choice["load_percent"])

    def test_cpu_only_machine_is_eligible_only_for_cpu_task(self):
        cpu = machine()
        cpu["hardware"].update(gpus=[], reason="No GPU")
        cpu["hardware"]["summary"]["gpu_count"] = 0
        self.assertIsNone(dispatch.recommend(self.db, self.task, [cpu], now=NOW)["selected"])
        task = self.register(vram_mib=0, occurrence="cpu")
        lease = self.write(dispatch.reserve, task, [cpu], job=JOB)
        self.assertEqual("lab-a", lease["owner"])

    def test_offline_reconnect_lost_ack_and_reopened_receipt(self):
        lease = self.reserve()
        with self.assertRaises(ValueError):
            self.admit(lease, machine={**machine(), "online": False})
        self.assertEqual("reserved", self.status()["state"])
        self.db.close()
        self.open()
        self.assertEqual(self.task, self.register())
        self.assertEqual(lease, self.status())
        self.admit(lease, now=NOW + 1)
        self.db.close()
        self.open()
        with self.assertRaises(ValueError):
            self.admit(lease, now=NOW + 2)
        self.finish(lease, now=NOW + 3)
        self.db.close()
        self.open()
        self.assertEqual("completed", self.status(NOW + 500)["state"])
        self.assertEqual("receipt-1", self.status()["receipt"])
        self.assertEqual(self.task, self.register())
        with self.assertRaises(ValueError):
            self.finish(lease, now=NOW + 4)
        with self.assertRaises(ValueError):
            self.reserve(now=NOW + 4)

    def test_rechecks_job_worker_and_current_resources(self):
        lease = self.reserve()
        for changes in ({"machine": machine("lab-b")}, {"machine": {**machine(), "worker": "other"}},
                        {"job": {**JOB, "_revision": "next"}}, {"machine": machine(load=99)},
                        {"machine": machine(sampled=NOW - 2)}, {"lease_id": "wrong"}, {"now": NOW - 1}, {"now": NOW + 95}):
            with self.assertRaises(ValueError):
                self.admit(lease, **changes)
        with self.assertRaises(ValueError):
            self.finish(lease)
        self.admit(lease)
        for changes in ({"host": "lab-b"}, {"worker": "other"}, {"lease_id": "wrong"}, {"outcome": "unknown"}):
            with self.assertRaises(ValueError):
                self.finish(lease, **changes)
        self.finish(lease, outcome="failed")
        self.assertEqual("failed", self.status()["state"])
        with self.assertRaises(ValueError):
            self.reserve()

    def test_lease_expiry_freezes_owner_and_host_instead_of_redispatch(self):
        lease = self.reserve()
        late = NOW + dispatch.LEASE_SECONDS
        self.assertEqual("review_required", self.status(late)["state"])
        with self.assertRaises(ValueError):
            self.admit(lease, machine=machine(sampled=late), now=late)
        with self.assertRaises(ValueError):
            self.write(dispatch.reserve, self.task, [machine("lab-b", sampled=late)], job=JOB, now=late)
        second = self.register(occurrence="exp-2", now=late)
        result = dispatch.recommend(self.db, second, [machine(sampled=late)], now=late)
        self.assertIsNone(result["selected"])
        self.assertEqual("outstanding_lease", result["candidates"][0]["reason"])

    def test_late_result_requires_review_and_no_reassignment(self):
        lease = self.reserve()
        self.admit(lease)
        with self.assertRaises(ValueError):
            self.finish(lease, now=NOW + dispatch.LEASE_SECONDS)
        with self.assertRaises(ValueError):
            self.reserve(now=NOW + dispatch.LEASE_SECONDS)
        self.assertIsNone(self.status()["receipt"])

    def test_duplicate_receipt_never_moves_to_a_different_task(self):
        first = self.reserve()
        self.admit(first)
        self.finish(first)
        self.task = self.register(occurrence="exp-2")
        second = self.reserve()
        self.admit(second)
        with self.assertRaises(sqlite3.IntegrityError):
            self.finish(second)
        self.assertEqual("admitted", self.status()["state"])

    def test_two_connections_only_one_admission(self):
        lease = self.reserve()
        barrier = threading.Barrier(2)
        def attempt(_):
            connection = sqlite3.connect(self.path)
            try:
                barrier.wait(timeout=5)
                with connection:
                    connection.execute("BEGIN IMMEDIATE")
                    dispatch.admit(connection, self.task, machine=machine(), job=JOB,
                                   lease_id=lease["lease_id"], now=NOW)
                return True
            except ValueError:
                return False
            finally:
                connection.close()
        with ThreadPoolExecutor(max_workers=2) as pool:
            self.assertEqual(sorted(pool.map(attempt, range(2))), [False, True])
        self.assertEqual("admitted", self.status()["state"])

    def test_writes_require_caller_transaction_and_rollback_is_clean(self):
        with self.assertRaises(RuntimeError):
            dispatch.reserve(self.db, self.task, [machine()], job=JOB, now=NOW)
        self.db.execute("BEGIN IMMEDIATE")
        dispatch.reserve(self.db, self.task, [machine()], job=JOB, now=NOW)
        self.db.rollback()
        self.assertEqual("registered", self.status()["state"])
