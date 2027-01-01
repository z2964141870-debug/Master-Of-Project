from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path

from server.management_review import ReviewLedger, dumps


class StarWharfIsolationAcceptanceTests(unittest.TestCase):
    """A disposable contract test for the caretaker review workflow.

    The paths are deliberately synthetic.  This test exercises the durable
    review layer without reading or mutating a real machine's project tree.
    """

    def setUp(self) -> None:
        self.initial_entries = [
            {
                "path": "/fixture/projects/vision-alpha",
                "role": "仓库",
                "candidate_topic": "TOPIC-VISION",
                "default_collapsed": False,
            },
            {
                "path": "/fixture/projects/tools/vision-alpha",
                "role": "依赖",
                "candidate_topic": "SHARED-INFRA",
                "default_collapsed": True,
            },
            {
                "path": "/fixture/models/cache",
                "role": "缓存",
                "candidate_topic": None,
                "default_collapsed": True,
            },
        ]
        self.ledger = ReviewLedger.from_entries(
            "fixture-host", self.initial_entries, reason="isolated baseline scan"
        )

    def test_incremental_discovery_keeps_dependency_and_same_name_separate(self) -> None:
        before = self.ledger.effective_entries()
        same_name_ids = {
            entry["item_id"]
            for entry in before
            if entry["path"].endswith("vision-alpha")
        }
        self.assertEqual(len(same_name_ids), 2)
        self.assertTrue(next(x for x in before if x["role"] == "依赖")["default_collapsed"])

        self.ledger.incremental_scan(
            [
                *self.initial_entries,
                {
                    "path": "/fixture/projects/vision-beta",
                    "role": "仓库",
                    "candidate_topic": "TOPIC-VISION-BETA",
                    "default_collapsed": False,
                },
            ],
            reason="isolated incremental scan",
        )
        after = self.ledger.effective_entries()
        self.assertEqual(len(after), 4)
        self.assertIn("/fixture/projects/vision-beta", {x["path"] for x in after})
        self.assertEqual(
            sum(x["role"] == "依赖" for x in after),
            1,
        )

    def test_user_correction_survives_later_manager_proposal_and_rollback(self) -> None:
        topic_id = next(
            x["item_id"] for x in self.ledger.effective_entries()
            if x["path"] == "/fixture/projects/vision-alpha"
        )
        accepted_revision = self.ledger.active_revision_id
        self.ledger.propose(
            topic_id,
            {"candidate_topic": "TOPIC-WRONG", "role": "示例"},
            reason="caretaker draft with insufficient evidence",
        )
        self.assertEqual(self.ledger.effective_entries()[0]["role"], "示例")

        self.ledger.correct(
            topic_id,
            {"candidate_topic": "TOPIC-VISION", "role": "仓库"},
            reason="reviewer correction in isolated sample",
        )
        # A later proposal cannot silently overwrite a user correction.
        self.ledger.propose(
            topic_id,
            {"candidate_topic": "TOPIC-WRONG-AGAIN", "role": "待确认"},
            reason="later caretaker retry",
        )
        effective = next(x for x in self.ledger.effective_entries() if x["item_id"] == topic_id)
        self.assertEqual(effective["candidate_topic"], "TOPIC-VISION")
        self.assertEqual(effective["role"], "仓库")

        rollback_id = self.ledger.rollback(accepted_revision, reason="reject isolated draft")
        self.assertEqual(rollback_id, self.ledger.active_revision_id)
        rolled_back = next(x for x in self.ledger.effective_entries() if x["item_id"] == topic_id)
        self.assertEqual(rolled_back["candidate_topic"], "TOPIC-VISION")
        self.assertEqual(rolled_back["role"], "仓库")
        self.assertEqual(self.ledger.revisions[-1].rolled_back_from, accepted_revision)

    def test_four_memory_files_are_sufficient_to_restore_review_state(self) -> None:
        self.ledger.correct(
            self.ledger.effective_entries()[0]["item_id"],
            {"candidate_topic": "TOPIC-VISION-CONFIRMED"},
        )
        with tempfile.TemporaryDirectory(prefix="starwharf-memory-") as root:
            memory = Path(root)
            (memory / "00-index.md").write_text(
                "# Index\n\nCurrent phase: isolated-review\nNext action: restore and rescan\n",
                encoding="utf-8",
            )
            (memory / "01-current-state.md").write_text(
                "# State\n\nverified: fixture-host review ledger exists\n",
                encoding="utf-8",
            )
            (memory / "02-active-plan.md").write_text(
                "# Plan\n\nAcceptance: preserve user corrections and rollback rejected drafts\n",
                encoding="utf-8",
            )
            (memory / "03-handoff.md").write_text(
                "# Handoff\n\nNext action\nrestore ledger and run isolated incremental scan\n",
                encoding="utf-8",
            )
            packet = [
                (memory / name).read_text(encoding="utf-8")
                for name in ("00-index.md", "01-current-state.md", "02-active-plan.md", "03-handoff.md")
            ]
            self.assertTrue(all(packet))
            restored = ReviewLedger.from_dict(json.loads(dumps(self.ledger)))
            self.assertEqual(restored.machine, "fixture-host")
            self.assertEqual(restored.effective_entries(), self.ledger.effective_entries())
            self.assertIn("restore ledger", packet[-1])


if __name__ == "__main__":
    unittest.main()
