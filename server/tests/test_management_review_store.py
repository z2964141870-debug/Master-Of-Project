from __future__ import annotations

import json
import tempfile
from pathlib import Path
import unittest
from unittest.mock import patch

if __package__ and __package__.startswith("server."):
    from .. import management_review_store as review
else:
    import management_review_store as review


class ReviewStoreTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.directory = Path(temp.name).resolve() / "reviews"
        self.store = self.reopen()
        self.draft = {
            "host": "lab", "caretaker_id": "lab-manager", "task_id": "T1",
            "revision": "v1", "items": [{"path": "/projects/sample", "candidate_topic": "first"}],
            "snapshot_scope": {"items_checked": 1},
        }

    def reopen(self):
        return review.ReviewStore(self.directory, host="lab", caretaker="lab-manager")

    def submit(self, base=None, **changes):
        document = {**self.draft, **changes}
        return self.store.submit(document, task_id="T1", receipt="evidence/receipt", base=base)

    def test_return_resubmit_after_reopen_and_rollback(self):
        first = self.submit()
        self.assertEqual(self.store.entries(), [])
        self.assertEqual(self.reopen().source(first), self.draft)
        self.store.approve(first, "Initial scope checked")
        second = self.submit(first, revision="v2", items=[{"path": "/new"}])
        self.store.return_for_revision(second, "Missing dependency and repository evidence")
        self.store = self.reopen()
        self.assertEqual(self.store.status()["active"], first)
        self.assertIsNone(self.store.status()["pending"])
        self.assertEqual(self.store.entries(), self.store.entries(first))
        with self.assertRaises(ValueError):
            self.store.approve(second, "stale")
        with self.assertRaises(ValueError):
            self.submit(first, revision="v3")
        revised = self.submit(second, revision="v3", items=[
            *self.draft["items"],
            {"path": "/new", "role": "repository", "candidate_topic": "second"},
            {"path": "/new/vendor/sample", "role": "dependency"},
            {"path": "/another/sample", "role": "repository"},
        ])
        entries = self.store.entries(revised)
        self.assertEqual(len({entry["item_id"] for entry in entries}), 4)
        self.assertEqual(entries[0]["item_id"], self.store.entries(first)[0]["item_id"])
        self.assertEqual(len(self.store.entries()), 1)
        self.store.approve(revised, "Scope checked against scan")
        with self.assertRaises(ValueError):
            self.store.rollback(second, base=revised, reason="returned version")
        recovery = self.store.rollback(first, base=revised, reason="Restore original scope")
        self.assertNotEqual(recovery, first)
        self.assertEqual(self.reopen().entries(), self.store.entries(first))
        self.assertEqual(len(self.store.entries(revised)), 4)
        self.assertEqual(self.store.status()["history"][-1]["target"], first)
        self.assertEqual(self.store.status()["active"], recovery)
        self.assertEqual(self.store.source(recovery), self.draft)
        corrected = self.store.correct(recovery, "/projects/sample", {"role": "tool"}, "User correction")
        self.assertEqual(self.store.source(corrected), self.draft)
        self.assertEqual(self.store.entries(), self.store.entries(first))

    def test_user_override_survives_missing_entry_and_fresh_submission(self):
        first = self.submit()
        self.store.approve(first, "checked")
        changed = self.store.correct(first, "/projects/sample", {"candidate_topic": "confirmed"}, "user choice")
        self.assertEqual(self.store.entries()[0]["candidate_topic"], "first")
        self.store.approve(changed, "Confirmed correction")
        missing = self.submit(changed, revision="v2", items=[{"path": "/elsewhere"}])
        self.store.return_for_revision(missing, "Scope incomplete")
        third = self.submit(missing, revision="v3")
        self.assertEqual(self.store.source(third)["items"][0]["candidate_topic"], "first")
        self.assertEqual(self.reopen().entries(third)[0]["candidate_topic"], "confirmed")
        self.assertEqual(self.reopen().entries(first)[0]["candidate_topic"], "first")

    def test_group_topic_and_candidate_topic_agree_after_correction_and_resubmit(self):
        first = self.submit(items=[{**self.draft["items"][0], "topic": "first"}])
        path = self.draft["items"][0]["path"]
        corrected = self.store.correct(first, path, {"candidate_topic": "confirmed"}, "user choice")
        self.store.approve(corrected, "checked user choice")
        later = self.submit(corrected, revision="v2", items=[{**self.draft["items"][0], "topic": "first"}])
        for revision in (corrected, later):
            entry = self.reopen().entries(revision)[0]
            self.assertEqual(entry["topic"], "confirmed")
            self.assertEqual(entry["candidate_topic"], "confirmed")
            self.assertEqual(self.store.source(revision)["items"][0]["topic"], "first")

    def test_retry_is_idempotent_and_cannot_overwrite_prior_review(self):
        first = self.submit()
        self.assertEqual(self.submit(), first)
        with self.assertRaises(ValueError):
            self.submit(items=[{"path": "/changed"}])
        with self.assertRaises(ValueError):
            self.submit(first, revision="v2")
        self.store.return_for_revision(first, "Missing evidence")
        self.assertEqual(self.submit(), first)
        self.assertEqual(len(self.store.status()["history"]), 2)
        self.assertIsNone(self.store.status()["pending"])

    def test_caretaker_cannot_approve_correct_or_cross_machines(self):
        for mismatch in [
            {"host": "other"}, {"caretaker_id": "other"}, {"task_id": "other"},
            {"acceptance_status": "approved"}, {"active_revision_id": "self"},
            {"actor": "reviewer"}, {"approved": True}, {"user_corrections": {}},
            {"items": [{"path": "/x", "item_id": "another-machine"}]},
            {"items": [{"path": "/x", "deletable": True}]},
            {"items": [{"path": "/x", "isolated_test": True}]},
            {"items": [{"path": "/x"}, {"path": "/x"}]},
            {"items": [{"path": "/x/../y"}]},
        ]:
            with self.subTest(mismatch=mismatch), self.assertRaises(ValueError):
                self.submit(**mismatch)
        self.assertEqual(self.store.status()["history"], [])
        with self.assertRaises(ValueError):
            review.ReviewStore(self.directory, host="other", caretaker="lab-manager")
        with self.assertRaises(ValueError):
            review.ReviewStore(self.directory, host="lab", caretaker="other")
        first = self.submit()
        with self.assertRaises(ValueError):
            self.store.correct(first, "/projects/sample", {"path": "/forged"}, "bad")
        with self.assertRaises(KeyError):
            self.store.correct(first, "/absent", {"role": "main"}, "bad")

    def test_private_storage_and_snapshot_tampering(self):
        first = self.submit()
        self.assertEqual(self.directory.stat().st_mode & 0o777, 0o700)
        for file in self.directory.iterdir():
            self.assertEqual(file.stat().st_mode & 0o777, 0o600)
        event = self.store.status()["history"][0]
        snapshot = self.directory / (event["sha256"] + ".json")
        snapshot.write_text("{}")
        with self.assertRaises(ValueError):
            self.store.approve(first, "changed draft")
        self.assertIsNone(self.store.status()["active"])
        linked = self.directory.with_name("alias")
        linked.symlink_to(self.directory)
        with self.assertRaises(ValueError):
            review.ReviewStore(linked, host="lab", caretaker="lab-manager")
        self.directory.chmod(0o755)
        with self.assertRaises(PermissionError):
            self.reopen()

    def test_missing_source_prevents_approval_even_after_correction(self):
        first = self.submit()
        corrected = self.store.correct(first, "/projects/sample", {"role": "tool"}, "User correction")
        event = self.store.status()["history"][0]
        source = self.directory / (event["source_sha256"] + ".json")
        source.unlink()
        with self.assertRaises(FileNotFoundError):
            self.store.approve(corrected, "source missing")
        self.assertIsNone(self.store.status()["active"])
        self.store.return_for_revision(corrected, "Restore source before re-review")

    def test_withdraw_only_from_first_effective_approval_and_keep_locks_on_retry(self):
        first = self.submit()
        self.store.approve(first, "first")
        second = self.submit(first, revision="v2")
        self.store.approve(second, "second")
        before = self.store.status()
        with self.assertRaises(ValueError):
            self.store.withdraw(second, base=second, reason="cannot skip")
        self.assertEqual(self.store.status(), before)
        restored = self.store.rollback(first, base=second, reason="prior")
        base = self.reopen().status()
        for active, head in ((first, restored), (restored, first)):
            with self.assertRaises(ValueError):
                self.store.withdraw(active, base=head, reason="stale")
        original = review.files._atomic_write

        def interrupt(path, raw):
            if path == self.store.index:
                raise OSError("synthetic write failure")
            original(path, raw)

        with patch.object(review.files, "_atomic_write", interrupt), self.assertRaises(OSError):
            self.store.withdraw(restored, base=restored, reason="attempt")
        self.assertEqual(self.reopen().status(), base)
        withdrawn = self.store.withdraw(restored, base=restored, reason="verified")
        self.assertIsNone(self.reopen().status()["active"])
        self.assertEqual(self.reopen().entries(), [])
        with self.assertRaises(ValueError):
            self.store.rollback(first, base=withdrawn, reason="cannot revive")
        with self.assertRaises(ValueError):
            self.store.withdraw(restored, base=withdrawn, reason="replayed")
        self.assertEqual(self.reopen().entries(first), self.store.entries(restored))

    def test_first_withdrawal_versions_the_journal_and_rejects_downgrade(self):
        first = self.submit()
        self.store.approve(first, "verified")
        self.assertEqual(json.loads(self.store.index.read_bytes())["version"], 1)
        stale_reader = self.reopen()
        withdrawn = self.store.withdraw(first, base=first, reason="withdraw")
        self.assertIsNone(stale_reader.status()["active"])
        self.assertEqual(stale_reader.binding["version"], 2)
        self.submit(withdrawn, revision="v2")
        record = json.loads(self.store.index.read_bytes())
        self.assertEqual(record["version"], 2)
        self.store.index.write_text(json.dumps({**record, "version": 1}))
        with self.assertRaises(ValueError):
            self.reopen()

    def test_interrupted_write_keeps_previous_index_and_allows_retry(self):
        first = self.submit()
        self.store.approve(first, "Checked")
        original = review.files._atomic_write
        def interrupted(path, raw):
            if path == self.store.index:
                raise OSError("simulated full disk")
            original(path, raw)
        with patch.object(review.files, "_atomic_write", interrupted), self.assertRaises(OSError):
            self.submit(first, revision="v2")
        self.assertEqual(self.reopen().status()["head"], first)
        self.assertEqual(self.reopen().status()["active"], first)
        new = self.submit(first, revision="v2")
        self.assertEqual(self.reopen().status()["pending"], new)


if __name__ == "__main__":
    unittest.main()
