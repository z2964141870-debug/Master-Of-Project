"""Use only the fixed, private temporary fixture. No live server imports."""
from copy import deepcopy
import json
import os
import unittest
from unittest.mock import patch

if __package__ and __package__.startswith("server."):
    from ..test_support import management_rehearsal as drill
else:
    from test_support import management_rehearsal as drill


def approve(demo, plan):
    demo.approve(plan, actor="fixture-reviewer",
                 confirmation=f'APPROVE {plan["document"]["action"]} {plan["sha256"]}')


class RehearsalTests(unittest.TestCase):
    def setUp(self):
        self.demo = drill.Rehearsal()
        self.addCleanup(self.demo.__exit__)
        self.root = self.demo._root
        self.plan = self.demo.preview("organize")

    def test_preview_only_approval_and_restore_are_independent(self):
        initial = self.demo.report()
        self.assertTrue(initial["original_restored"])
        self.assertEqual(len(self.plan["document"]["items"]), 3)
        self.assertFalse(self.plan["document"]["overwrite"])
        self.assertFalse(list((self.root / "backup").iterdir()))
        with self.assertRaises(PermissionError):
            self.demo.execute(self.plan)
        approve(self.demo, self.plan)
        self.assertTrue(self.demo.report()["original_restored"])
        self.demo.execute(self.plan)
        organized = self.demo.report()
        self.assertTrue(organized["guard_unchanged"])
        self.assertEqual(len(list((self.root / "backup").iterdir())), 3)
        for event in organized["events"]:
            self.assertEqual(event["review_revision"], self.plan["review_revision"])
        with self.assertRaises(PermissionError):
            self.demo.execute(self.plan)
        restore = self.demo.preview("restore")
        self.assertEqual([x["path"] for x in restore["document"]["items"]],
                         [x["destination"] for x in reversed(self.plan["document"]["items"])])
        with self.assertRaises(PermissionError):
            self.demo.execute(restore)
        approve(self.demo, restore)
        self.demo.execute(restore)
        result = self.demo.report()
        self.assertEqual(result["tree"], initial["tree"])
        self.assertEqual(result["phase"], "restored")
        self.assertEqual(json.loads((self.root / "control/events.json").read_text()), result["events"])
        with self.assertRaises(PermissionError):
            self.demo.execute(restore)

    def test_no_existing_root_or_cross_run_approval_or_modified_preview(self):
        with self.assertRaises(TypeError):
            drill.Rehearsal(self.root)
        with drill.Rehearsal() as other:
            other_plan = other.preview("organize")
            approve(other, other_plan)
            with self.assertRaises(PermissionError):
                approve(self.demo, other_plan)
        self.assertFalse(other._root.exists())
        forged = deepcopy(self.plan)
        forged["document"]["items"][0]["destination"] = "/outside"
        with self.assertRaises(PermissionError):
            approve(self.demo, forged)
        with self.assertRaises(PermissionError):
            self.demo.approve(self.plan, actor="fixture-caretaker",
                              confirmation="APPROVE organize " + self.plan["sha256"])
        with self.assertRaises(PermissionError):
            self.demo.approve(self.plan, actor="fixture-reviewer", confirmation="YES")
        approve(self.demo, self.plan)
        with self.assertRaises(PermissionError):
            self.demo.execute(forged)
        self.assertTrue(self.demo.report()["original_restored"])

    def test_approved_index_alone_does_not_authorize_action(self):
        self.demo._review.approve(self.plan["review_revision"], "synthetic review only")
        with self.assertRaises(PermissionError):
            self.demo.execute(self.plan)
        self.assertTrue(self.demo.report()["original_restored"])

    def test_changed_source_stops_before_first_move_and_cannot_retry(self):
        approve(self.demo, self.plan)
        last = self.root / "inbox/plot.txt"
        last.write_bytes(b"changed by fixture")
        with self.assertRaises(RuntimeError):
            self.demo.execute(self.plan)
        self.assertEqual(self.demo.report()["events"][-1]["event"], "stopped")
        self.assertFalse(list((self.root / "archive").iterdir()))
        self.assertEqual(last.read_bytes(), b"changed by fixture")
        with self.assertRaises(PermissionError):
            self.demo.execute(self.plan)

    def test_destination_created_during_move_is_never_overwritten(self):
        approve(self.demo, self.plan)
        original = drill._rename_no_replace
        target = self.root / "archive/notes.txt"

        def occupy(*args):
            drill.files._atomic_write(target, b"occupied")
            original(*args)

        with patch.object(drill, "_rename_no_replace", side_effect=occupy), self.assertRaises(FileExistsError):
            self.demo.execute(self.plan)
        self.assertEqual(target.read_bytes(), b"occupied")
        self.assertTrue((self.root / "inbox/notes.txt").exists())
        self.assertEqual(self.demo.report()["events"][-1]["remaining_in_archive"], [])

    def test_links_and_replaced_directories_stop_and_record(self):
        for kind in ("symlink", "hardlink", "folder", "fifo"):
            with self.subTest(kind=kind), drill.Rehearsal() as demo:
                plan = demo.preview("organize")
                approve(demo, plan)
                folder = demo._root / "archive"
                guard = demo._root / "inbox/untouched.txt"
                target = folder / "plot.txt"
                original = guard.read_bytes()
                if kind == "symlink":
                    target.symlink_to(guard)
                elif kind == "hardlink":
                    os.link(guard, target)
                elif kind == "fifo":
                    os.mkfifo(target)
                else:
                    folder.rename(folder.with_name("previous"))
                    folder.mkdir(mode=0o700)
                with self.assertRaises((RuntimeError, PermissionError)):
                    demo.execute(plan)
                self.assertEqual(guard.read_bytes(), original)
                self.assertEqual(demo.report()["events"][-1]["event"], "stopped")
                self.assertIsNone(demo.report()["tree"])

    def test_second_move_fails_then_restores_only_first(self):
        approve(self.demo, self.plan)
        original = drill._rename_no_replace
        attempted = []

        def interrupted(src, name, dst):
            attempted.append(name)
            if len(attempted) == 2:
                raise OSError("simulated failure")
            original(src, name, dst)

        with patch.object(drill, "_rename_no_replace", side_effect=interrupted), self.assertRaises(OSError):
            self.demo.execute(self.plan)
        self.assertEqual(attempted, ["notes.txt", "metrics.csv"])
        self.assertTrue(self.demo.report()["guard_unchanged"])
        restore = self.demo.preview("restore")
        self.assertEqual(len(restore["document"]["items"]), 1)
        approve(self.demo, restore)
        self.demo.execute(restore)
        self.assertTrue(self.demo.report()["original_restored"])

    def test_backup_corruption_or_archived_edits_prevent_any_restore(self):
        for folder in ("backup", "archive"):
            with self.subTest(folder=folder), drill.Rehearsal() as demo:
                plan = demo.preview("organize")
                approve(demo, plan)
                demo.execute(plan)
                restore = demo.preview("restore")
                approve(demo, restore)
                changed = demo._root / folder / "notes.txt"
                changed.write_bytes(b"new data")
                with self.assertRaises(RuntimeError):
                    demo.execute(restore)
                self.assertEqual(changed.read_bytes(), b"new data")
                self.assertEqual(len(list((demo._root / "archive").iterdir())), 3)
                self.assertTrue(demo.report()["guard_unchanged"])

    def test_unrelated_edit_blocks_entire_plan_without_touching_changed_file(self):
        approve(self.demo, self.plan)
        guard = self.root / "inbox/untouched.txt"
        guard.write_bytes(b"edited")
        with self.assertRaises(RuntimeError):
            self.demo.execute(self.plan)
        self.assertEqual(guard.read_bytes(), b"edited")
        self.assertFalse(list((self.root / "archive").iterdir()))


if __name__ == "__main__":
    unittest.main()
