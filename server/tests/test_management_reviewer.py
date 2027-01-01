"""Exercise the local reviewer command against disposable synthetic journals only."""
from __future__ import annotations

import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

if __package__ and __package__.startswith("server."):
    from ..management_review_store import ReviewStore
else:
    from management_review_store import ReviewStore


class ReviewerTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.directory = self.root / "reviews"
        self.store = ReviewStore(self.directory, host="fixture", caretaker="fixture-manager")

    def cli(self, *arguments, code=0, directory=None, host="fixture", caretaker="fixture-manager"):
        result = subprocess.run(
            [sys.executable, "-B", "-m", "server.management_reviewer", "--store", str(directory or self.directory),
             "--host", host, "--caretaker", caretaker, *arguments],
            cwd=Path(__file__).resolve().parents[2], stdin=subprocess.DEVNULL, capture_output=True, text=True,
            timeout=10,
        )
        self.assertEqual(result.returncode, code, result.stderr)
        if code:
            self.assertEqual(result.stdout, "")
            self.assertNotIn("Traceback", result.stderr)
            return result.stderr
        return json.loads(result.stdout)

    def submit(self, version, *, items=None, **extra):
        draft = dict(host="fixture", caretaker_id="fixture-manager", task_id="task", revision=version,
                     items=items or [{"path": "/one/sample", "candidate_topic": version}], **extra)
        return self.store.submit(draft, task_id="task", receipt="fixture-" + version,
                                 base=self.store.status()["head"])

    def files(self):
        return {p.name: (p.read_bytes(), p.stat().st_mtime_ns, p.stat().st_ino) for p in self.directory.iterdir()}

    def approve(self, revision):
        return self.cli("approve", "--revision", revision, "--reason", "已核对模拟样例")

    def test_status_and_preview_do_not_write_and_reject_wrong_binding(self):
        empty = self.cli("status")
        self.assertIsNone(empty["active"])
        self.assertIsNone(empty["rollback_target"])
        self.cli("pending", code=1)
        first = self.submit("v1", scan_source={"scope": {"truncated": True}})
        before = self.files()
        self.assertEqual(self.cli("status")["pending"], first)
        self.assertEqual(self.cli("pending")["source"]["scan_source"]["scope"], {"truncated": True})
        self.assertEqual(self.cli("show", "--revision", first)["source_version"], "v1")
        self.assertEqual(self.cli("diff")["counts"]["added"], 1)
        self.cli("status", host="other", code=1)
        self.cli("status", caretaker="other", code=1)
        self.cli("approve", "--revision", first, "--reason", "sample", host="other", code=1)
        self.assertEqual(self.files(), before)

    def test_missing_empty_symlink_and_non_private_paths_are_not_initialized(self):
        missing, empty, alias = self.root / "missing", self.root / "empty", self.root / "alias"
        empty.mkdir(mode=0o700)
        alias.symlink_to(self.directory)
        for path in (missing, empty, alias, "relative"):
            self.cli("status", directory=path, code=1)
        self.assertFalse(missing.exists())
        self.assertEqual(list(empty.iterdir()), [])
        self.directory.chmod(0o755)
        self.cli("status", code=1)
        self.directory.chmod(0o700)
        journal = self.directory / "review.json"
        journal.unlink()
        os.mkfifo(journal)
        self.cli("status", code=1)

    def test_return_and_resubmit_diff_active_fallback_and_stale_decisions(self):
        first = self.submit("v1", items=[{"path": "/one/sample", "role": "tool"},
                                         {"path": "/two/sample", "role": "unchanged"},
                                         {"path": "/third/sample"}], environment=[{"row": 1}])
        self.cli("return", "--revision", first, "--reason", "缺少证据")
        self.cli("approve", "--revision", first, "--reason", "stale", code=1)
        second = self.submit("v2", items=[{"path": "/two/sample", "role": "unchanged"},
                                          {"path": "/one/sample", "role": "repository", "basis": "metadata"},
                                          {"path": "/fourth/sample"}], environment=[{"row": 2}])
        diff = self.cli("diff")
        self.assertEqual((diff["base"], diff["revision"]), (first, second))
        self.assertEqual(diff["counts"], {"changed": 1, "added": 1, "removed": 1, "unchanged": 1})
        self.assertEqual(diff["changed"][0]["path"], "/one/sample")
        self.assertEqual(diff["changed"][0]["before"], {"role": "tool"})
        self.assertEqual(diff["added"][0]["path"], "/fourth/sample")
        self.assertEqual(diff["removed"][0]["path"], "/third/sample")
        self.assertEqual(diff["section_changes"]["environment"]["before"], [{"row": 1}])
        self.assertNotIn("changed", self.cli("diff", "--summary"))
        self.assertIsNone(self.cli("status")["active"])
        self.approve(second)
        self.assertEqual(self.cli("status")["active"], second)
        self.assertEqual(self.cli("diff", "--revision", second, "--base", first), {**diff, "active": second,
                                                                                  "pending": None})
        third = self.submit("v3")
        self.cli("return", "--revision", third, "--reason", "sample")
        self.submit("v4")
        self.assertEqual(self.cli("diff", "--summary")["base"], second)
        self.assertEqual(self.cli("diff", "--base", third, "--summary")["base"], third)

    def test_explicit_local_revision_and_nonblank_explanation_required(self):
        first = self.submit("v1")
        before = self.files()
        for action in ("approve", "return"):
            for args in ([], ["--reason", "sample"], ["--revision", first],
                         ["--revision", "v1", "--reason", "sample"], ["--revision", first, "--reason", " "],
                         ["--revision", first, "--reason", "line\nbreak"]):
                self.cli(action, *args, code=2)
        unknown = "review_" + "0" * 32
        self.cli("show", "--revision", unknown, code=1)
        self.cli("approve", "--revision", unknown, "--reason", "sample", code=1)
        self.cli("rollback", "--head", first, "--target", first, "--reason", "sample", code=1)
        self.assertEqual(before, self.files())

    def test_rollback_tracks_effective_chain_including_return_and_previous_rollback(self):
        first = self.submit("v1")
        self.approve(first)
        second = self.submit("v2")
        self.approve(second)
        third = self.submit("v3")
        self.assertIsNone(self.cli("status")["rollback_target"])
        self.cli("rollback", "--head", third, "--target", first, "--reason", "pending", code=1)
        self.approve(third)
        rejected = self.submit("v4")
        self.cli("return", "--revision", rejected, "--reason", "sample")
        self.assertEqual(self.cli("status")["rollback_target"], second)
        for head, target in ((third, second), (rejected, rejected), (rejected, first)):
            self.cli("rollback", "--head", head, "--target", target, "--reason", "sample", code=1)
        recovery = self.cli("rollback", "--head", rejected, "--target", second, "--reason", "撤销第三稿")
        self.assertEqual(self.store.entries(), self.store.entries(second))
        self.assertEqual(self.cli("status")["rollback_target"], first)
        self.cli("rollback", "--head", recovery["revision"], "--target", first, "--reason", "撤销第二稿")
        self.assertEqual(self.store.entries(), self.store.entries(first))
        self.assertIsNone(self.cli("status")["rollback_target"])
        self.assertEqual(self.cli("show", "--revision", third)["source_version"], "v3")

    def test_withdraw_first_approval_keeps_history_and_corrections_across_new_chain(self):
        first = self.submit("v1")
        corrected = self.store.correct(first, "/one/sample", {"candidate_topic": "confirmed"}, "user choice")
        self.assertFalse(self.cli("status")["can_withdraw"])
        self.approve(corrected)
        self.assertTrue(self.cli("status")["can_withdraw"])
        rejected = self.submit("v2")
        self.assertFalse(self.cli("status")["can_withdraw"])
        self.cli("withdraw", "--head", rejected, "--active", corrected, "--reason", "pending", code=1)
        self.cli("return", "--revision", rejected, "--reason", "sample")
        for head, active in ((corrected, corrected), (rejected, first), (rejected, rejected)):
            self.cli("withdraw", "--head", head, "--active", active, "--reason", "stale", code=1)
        args = ("withdraw", "--head", rejected, "--active", corrected)
        self.cli(*args, code=2)
        self.cli(*args, "--reason", " ", code=2)
        self.cli(*args, "--reason", "sample", host="other", code=1)
        self.assertEqual(self.store.status()["active"], corrected)
        withdrawn = self.cli(*args, "--reason", "撤回首次批准")["revision"]
        status = self.cli("status")
        self.assertEqual(status["head"], withdrawn)
        self.assertIsNone(status["active"])
        self.assertIsNone(status["pending"])
        self.assertIsNone(status["rollback_target"])
        self.assertFalse(status["can_withdraw"])
        self.assertEqual(status["history"][-1]["withdrawn"], corrected)
        self.assertEqual(self.store.entries(), [])
        self.assertEqual(self.cli("show", "--revision", withdrawn)["items"], [])
        self.assertEqual(self.cli("show", "--revision", corrected)["items"][0]["candidate_topic"], "confirmed")
        self.cli(*args, "--reason", "retry", code=1)
        self.cli("approve", "--revision", corrected, "--reason", "stale", code=1)
        self.cli("rollback", "--head", withdrawn, "--target", corrected, "--reason", "stale", code=1)
        fresh = self.submit("v3")
        self.assertEqual(self.cli("diff")["counts"]["added"], 1)
        self.assertEqual(self.cli("pending")["items"][0]["candidate_topic"], "confirmed")
        self.approve(fresh)
        status = self.cli("status")
        self.assertIsNone(status["rollback_target"])
        self.assertTrue(status["can_withdraw"])
        self.assertEqual(status["active"], fresh)

    def test_cannot_skip_approved_chain_and_latest_user_lock_survives_rollback(self):
        first = self.submit("v1")
        self.approve(first)
        corrected = self.store.correct(first, "/one/sample", {"candidate_topic": "confirmed"}, "user choice")
        self.approve(corrected)
        self.assertFalse(self.cli("status")["can_withdraw"])
        self.cli("withdraw", "--head", corrected, "--active", corrected, "--reason", "skip", code=1)
        recovery = self.cli("rollback", "--head", corrected, "--target", first, "--reason", "恢复原目录集")
        current = recovery["revision"]
        self.assertEqual(self.store.entries()[0]["candidate_topic"], "confirmed")
        self.assertEqual(self.store.entries(first)[0]["candidate_topic"], "v1")
        self.assertTrue(self.cli("status")["can_withdraw"])
        self.cli("withdraw", "--head", current, "--active", current, "--reason", "撤回")
        self.assertIsNone(self.cli("status")["active"])
        self.assertEqual(self.store.entries(), [])

    def test_correction_is_effective_and_damaged_source_cannot_be_approved(self):
        first = self.submit("v1")
        self.approve(first)
        corrected = self.store.correct(first, "/one/sample", {"candidate_topic": "confirmed"}, "sample")
        self.assertEqual(self.cli("pending")["items"][0]["candidate_topic"], "confirmed")
        self.assertEqual(self.cli("diff")["changed"][0]["after"], {"candidate_topic": "confirmed"})
        original = self.store.status()["history"][0]["source_sha256"]
        (self.directory / (original + ".json")).write_bytes(b"{}")
        self.cli("pending", code=1)
        self.cli("approve", "--revision", corrected, "--reason", "sample", code=1)
        self.assertEqual(self.store.status()["active"], first)


if __name__ == "__main__":
    unittest.main()
