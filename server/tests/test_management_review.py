from __future__ import annotations

import json
import unittest

from server import management_review


class ManagementReviewTests(unittest.TestCase):
    def setUp(self) -> None:
        self.ledger = management_review.ReviewLedger.from_entries(
            "hp3090",
            [
                {"path": "/home/yu/projects/alpha", "role": "仓库", "candidate_topic": "T-01"},
                {"path": "/home/yu/projects/tools/alpha", "role": "依赖", "candidate_topic": "INFRA"},
            ],
        )
        self.alpha_id = self.ledger.effective_entries()[0]["item_id"]

    def test_same_name_paths_have_distinct_stable_ids(self) -> None:
        entries = self.ledger.effective_entries()
        self.assertNotEqual(entries[0]["item_id"], entries[1]["item_id"])
        self.assertEqual(entries[0]["item_id"], management_review.stable_item_id("hp3090", "/home/yu/projects/alpha"))

    def test_user_correction_wins_over_later_manager_proposal(self) -> None:
        self.ledger.correct(self.alpha_id, {"candidate_topic": "T-04"})
        self.ledger.propose(self.alpha_id, {"candidate_topic": "T-99", "role": "示例"})
        item = self.ledger.effective_entries()[0]
        self.assertEqual(item["candidate_topic"], "T-04")
        self.assertEqual(item["role"], "示例")

    def test_incremental_scan_adds_new_path_and_preserves_correction(self) -> None:
        self.ledger.correct(self.alpha_id, {"candidate_topic": "T-04"})
        revision = self.ledger.incremental_scan([
            {"path": "/home/yu/projects/alpha", "role": "仓库", "candidate_topic": "T-01"},
            {"path": "/home/yu/projects/new", "role": "仓库", "candidate_topic": "T-05"},
        ])
        self.assertEqual(revision, self.ledger.active_revision_id)
        entries = self.ledger.effective_entries()
        self.assertEqual(len(entries), 3)
        self.assertEqual(next(x for x in entries if x["path"] == "/home/yu/projects/alpha")["candidate_topic"], "T-04")
        self.assertIn("/home/yu/projects/new", {x["path"] for x in entries})

    def test_rollback_creates_a_new_revision_and_restores_prior_state(self) -> None:
        accepted = self.ledger.active_revision_id
        self.ledger.propose(self.alpha_id, {"role": "错误分类"})
        self.assertEqual(self.ledger.effective_entries()[0]["role"], "错误分类")
        rollback = self.ledger.rollback(accepted)
        self.assertEqual(rollback, self.ledger.active_revision_id)
        self.assertEqual(self.ledger.effective_entries()[0]["role"], "仓库")
        self.assertEqual(self.ledger.revisions[-1].rolled_back_from, accepted)

    def test_serialization_preserves_revision_history(self) -> None:
        self.ledger.correct(self.alpha_id, {"candidate_topic": "T-04"})
        restored = management_review.ReviewLedger.from_dict(json.loads(management_review.dumps(self.ledger)))
        self.assertEqual(restored.active_revision_id, self.ledger.active_revision_id)
        self.assertEqual(restored.effective_entries(), self.ledger.effective_entries())
        self.assertEqual(len(restored.revisions), len(self.ledger.revisions))


if __name__ == "__main__":
    unittest.main()
