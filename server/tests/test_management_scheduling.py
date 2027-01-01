"""Two independent disposable ledgers. All data and effects are synthetic."""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from copy import deepcopy
import json
from pathlib import Path
import sqlite3
import tempfile
import threading
import unittest
from unittest.mock import patch

from .test_management_dispatch import JOB, NOW, TASK, dispatch, machine
if __package__ and __package__.startswith("server."):
    from .. import management_scheduling as schedule
else:
    import management_scheduling as schedule


class SchedulingTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        for target, name in ((dispatch.jobs, "api_request"), (dispatch.inventory, "hardware_snapshot")):
            guard = patch.object(target, name, side_effect=AssertionError("real access"))
            mock = guard.start()
            self.addCleanup(guard.stop)
            self.addCleanup(mock.assert_not_called)
        self.reconnect()
        dispatch.initialize(self.controller)
        schedule.initialize_worker(self.worker)
        self.machine = machine()
        with self.controller:
            self.controller.execute("BEGIN IMMEDIATE")
            self.task = dispatch.register(self.controller, job=JOB, now=NOW, **TASK)

    def reconnect(self):
        def connect(name):
            db = sqlite3.connect(self.root / name)
            self.addCleanup(db.close)
            return db
        if hasattr(self, "worker"):
            self.controller.close()
            self.worker.close()
        self.controller = connect("controller.db")
        self.worker = connect("worker.db")

    def reserve(self):
        with self.controller:
            self.controller.execute("BEGIN IMMEDIATE")
            lease = dispatch.reserve(self.controller, self.task, [self.machine], job=JOB, now=NOW)
        return lease["lease_id"]

    def admit(self, lease=None):
        return schedule.admit_once(self.controller, self.task, job=JOB, machine=self.machine,
                                   lease_id=lease or self.reserve(), now=NOW + 1)

    def claim(self, ticket, **changes):
        return schedule.claim_once(self.worker, ticket, **{"machine": self.machine, "job": JOB,
                                                          "now": NOW + 2, **changes})

    def report(self):
        return schedule.read_receipt(self.worker, self.task, scope=self.machine)

    def finish(self, ticket, **changes):
        return schedule.record_result(self.worker, self.task, **{
            "scope": self.machine, "lease_id": ticket["lease_id"], "outcome": "completed",
            "receipt": "fixture-output", "now": NOW + 3, **changes})

    def sync(self, **changes):
        return schedule.reconcile(self.controller, self.task, **{
            "scope": self.machine, "report": self.report(), "now": NOW + 4, **changes})

    def panel(self, machines=None, now=NOW + 4):
        return schedule.panel(self.controller, self.task, machines or [], now=now)

    def test_read_only_preview_and_frozen_reservation_without_private_data(self):
        bad = machine("lab-b", load=3)
        bad["dependencies"]["torch"] = "unknown"
        small = machine("lab-c", load=4, total=8192)
        busy = machine("lab-d", load=35)
        self.machine["hardware"]["processes"][0]["name"] = "excluded-process-name"
        self.controller.execute("PRAGMA query_only=ON")
        view = self.panel([bad, small, busy, self.machine])
        self.assertEqual("lab-a", view["recommended"])
        self.assertEqual("preview", view["decision_source"])
        self.assertIsNone(view["owner"])
        self.assertEqual(["torch"], view["candidates"][0]["dependencies"])
        self.assertIn("显存不足", view["candidates"][1]["explanation"])
        self.assertEqual(35, view["candidates"][2]["load_percent"])
        self.assertIn("CPU", view["ranking"])
        self.assertIn("4 台中有 2 台符合要求", view["explanation"])
        self.assertIn("24448 MiB", view["explanation"])
        self.assertIsNone(self.panel([bad])["recommended"])
        self.assertIn("没有满足要求", self.panel([bad])["explanation"])
        self.controller.execute("PRAGMA query_only=OFF")
        ticket = self.admit()
        self.controller.execute("PRAGMA query_only=ON")
        frozen = self.panel([machine("lab-x", load=1)])
        self.assertTrue(frozen["read_only"])
        self.assertEqual("reservation", frozen["decision_source"])
        self.assertEqual("lab-a", frozen["owner"])
        self.assertEqual("lab-a-manager", frozen["worker"])
        self.assertEqual("admitted", frozen["state"])
        self.assertNotIn("excluded-", json.dumps([ticket, view, frozen]))
        self.assertNotIn(ticket["lease_id"], json.dumps(frozen))

    def test_lost_ticket_is_not_reissued_on_reconnect(self):
        ticket = self.admit()
        self.reconnect()
        self.assertIsNone(self.report())
        self.assertEqual("admitted", self.sync())
        with self.assertRaises(ValueError):
            self.admit(ticket["lease_id"])
        with self.assertRaises(ValueError):
            self.reserve()
        self.assertIsNone(self.panel()["receipt"])

    def test_one_synthetic_effect_across_disconnects_and_lost_acks(self):
        ticket = self.admit()
        # A disposable counter stands in for work. No execution hook in the production module.
        counter = self.root / "synthetic-count"
        for _ in range(4):
            self.reconnect()
            if self.claim(ticket):
                with counter.open("a") as out:
                    out.write("fixture\n")
                self.assertEqual("admitted", self.sync())
                self.finish(ticket)
                self.reconnect()
            self.assertEqual("completed", self.sync())
            self.assertEqual("fixture-output", self.panel()["receipt"])
        self.assertEqual(["fixture"], counter.read_text().splitlines())
        self.assertEqual("completed", self.sync(now=NOW + 1000))

    def test_process_loss_after_claim_is_not_proof_of_completion_or_a_retry_signal(self):
        ticket = self.admit()
        self.assertTrue(self.claim(ticket))
        self.reconnect()
        self.assertFalse(self.claim(ticket))
        self.assertIsNone(self.report()["receipt"])
        self.assertEqual("admitted", self.sync())
        self.assertEqual("review_required", self.sync(now=ticket["expires_at"]))
        with self.assertRaises(ValueError):
            self.finish(ticket, now=ticket["expires_at"])
        self.assertIsNone(self.report()["outcome"])

    def test_worker_revalidates_resources_job_lease_and_scope_at_claim(self):
        ticket = self.admit()
        for changes in ({"machine": machine("lab-z")}, {"machine": {**self.machine, "worker": "other"}},
                        {"machine": {**self.machine, "project": "other"}},
                        {"machine": {**self.machine, "backend": "other"}},
                        {"machine": {**self.machine, "online": False}}, {"machine": machine(load=91)},
                        {"machine": machine(sampled=NOW - 1)}, {"job": {**JOB, "_revision": "next"}},
                        {"now": NOW}, {"now": ticket["expires_at"], "machine": machine(sampled=ticket["expires_at"])}):
            with self.subTest(keys=list(changes)), self.assertRaises(ValueError):
                self.claim(ticket, **changes)
        self.assertIsNone(self.report())
        self.assertTrue(self.claim(ticket))
        with self.assertRaises(ValueError):
            self.claim({**ticket, "lease_id": "another"})
        self.assertFalse(self.claim(ticket))

    def test_wrong_project_host_worker_backend_or_receipt_rejected(self):
        ticket = self.admit()
        self.claim(ticket)
        for field in ("project", "host", "worker", "backend"):
            wrong = {**self.machine, field: "other"}
            with self.subTest(field=field), self.assertRaises(ValueError):
                self.finish(ticket, scope=wrong)
            with self.assertRaises(ValueError):
                self.sync(scope=wrong)
        with self.assertRaises(ValueError):
            self.finish(ticket, lease_id="other")
        self.finish(ticket, outcome="failed")
        with self.assertRaises(ValueError):
            self.finish(ticket)
        report = self.report()
        for key in ("lease_id", "task_id", "scope", "spec"):
            wrong = deepcopy(report)
            wrong["ticket"][key] = "other"
            with self.subTest(field=key), self.assertRaises(ValueError):
                self.sync(report=wrong)
        with self.assertRaises(ValueError):
            self.sync(now=NOW + 2)
        self.assertEqual("failed", self.sync())
        self.assertEqual("failed", self.sync())
        for changes in ({"receipt": "other"}, {"outcome": "completed"}):
            with self.assertRaises(ValueError):
                self.sync(report={**report, **changes})
        self.assertEqual("failed", self.panel()["state"])

    def test_late_reconnect_freezes_even_a_locally_completed_result(self):
        ticket = self.admit()
        self.claim(ticket)
        self.finish(ticket)
        self.reconnect()
        late = ticket["expires_at"]
        self.assertEqual("completed", self.report()["outcome"])
        self.assertEqual("review_required", self.sync(now=late))
        view = self.panel(now=late)
        self.assertIsNone(view["receipt"])
        self.assertEqual("lab-a", view["owner"])

    def test_concurrent_worker_connections_return_one_new_claim(self):
        ticket = self.admit()
        barrier = threading.Barrier(2)

        def competing_claim(_):
            with closing(sqlite3.connect(self.root / "worker.db")) as db:
                barrier.wait(timeout=5)
                return schedule.claim_once(db, ticket, machine=self.machine, job=JOB, now=NOW + 2)

        with ThreadPoolExecutor(max_workers=2) as pool:
            self.assertEqual([False, True], sorted(pool.map(competing_claim, range(2))))
        self.assertFalse(self.claim(ticket))

    def test_failed_worker_commit_never_reports_a_successful_claim(self):
        ticket = self.admit()
        with closing(sqlite3.connect(self.root / "worker.db")) as reader:
            reader.execute("BEGIN")
            reader.execute("SELECT * FROM management_worker_receipts").fetchall()
            self.worker.execute("PRAGMA busy_timeout = 0")
            with self.assertRaises(sqlite3.OperationalError):
                self.claim(ticket)
        self.assertFalse(self.worker.in_transaction)
        self.assertIsNone(self.report())
        self.assertTrue(self.claim(ticket))

    def test_refuses_to_commit_callers_open_transactions(self):
        self.controller.execute("BEGIN IMMEDIATE")
        with self.assertRaises(RuntimeError):
            self.admit("unknown")
        self.assertTrue(self.controller.in_transaction)
        self.controller.rollback()
        ticket = self.admit()
        self.worker.execute("BEGIN IMMEDIATE")
        with self.assertRaises(RuntimeError):
            self.claim(ticket)
        self.assertTrue(self.worker.in_transaction)
        self.worker.rollback()
        self.assertIsNone(self.report())
