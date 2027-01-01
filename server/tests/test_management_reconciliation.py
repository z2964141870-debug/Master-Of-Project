from __future__ import annotations

from copy import deepcopy
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

if __package__ and __package__.startswith("server."):
    from .. import management_inventory as scanner
    from ..management_reconciliation import (
        ReconciliationError, apply_evidence_corrections, apply_reconciliation_patch,
        build_review_preview, expand_reconciliation,
    )
else:
    import management_inventory as scanner
    from management_reconciliation import (
        ReconciliationError, apply_evidence_corrections, apply_reconciliation_patch,
        build_review_preview, expand_reconciliation,
    )


class ReconciliationTests(unittest.TestCase):
    def setUp(self):
        identity = {"host": "fixture", "caretaker_id": "test-manager"}
        self.inventory = {
            "machine": {"hostname": identity["host"]},
            "generated_at": "2020-01-01T12:00:00Z", "scan": {"max_depth": 2, "truncated": True, "roots": ["/work"],
                                                    "max_projects": 4, "excluded_directory_count": 0},
            "projects": [
                {"path": "/work/sample", "dirty": True, "markers": [".git"], "git_branch": "feature"},
                {"path": "/work/lib/a", "dirty": None, "markers": ["Makefile"]},
                {"path": "/work/lib/b", "dirty": False, "markers": [".git"]},
                {"path": "/work/lib/sample", "dirty": None, "markers": ["package.json"]},
            ],
        }
        self.previous = {**identity, "revision": "prior", "items": [
            {"id": "R1", "path": "/work/sample", "pending_confirmation": False},
            {"id": "R2", "path": "/work/lib", "pending_confirmation": True},
        ]}
        common = {"primary_category": "example", "role": "nested", "topic": "test",
                  "basis": "example metadata", "uncertainty": "unknown usage"}
        self.draft = {
            **identity, "task_id": "task", "revision": "draft-1",
            "groups": [{**common, "rows": "4,2-3", "refs": ["R2"]},
                       {**common, "rows": "1", "refs": ["R1"]}],
            "extra_items": ["R2"],
            "inferred_parents": [{"path": "/work/lib", "child_rows": "2-4", "ref": "R2", "basis": "metadata"}],
            "pending_review": [{"id": "R2", "path": "/work/lib"}],
            "environment": [{"row": 1, "env": "example", "target": "test", "status": "unknown", "basis": "gap"}],
        }
        self.task = {**identity, "task_id": "task", "revision": "draft-1", "row_count": 4,
                     "source_time": self.inventory["generated_at"], "scope": deepcopy(self.inventory["scan"])}
        self.patch = {
            **identity, "task_id": "task", "revision": "draft-2", "parent": "draft-1",
            "recovery": "restored", "changes": "added evidence", "handoff": "await review",
            "group_updates": [{"rows": "1", "basis": "new explanation"}],
            "levels": {"role_status": ["A", "V"], "topic_status": ["U", "A"]},
            "environment": [{**self.draft["environment"][0], "scope": "association"},
                            {**self.draft["environment"][0], "scope": "presence", "status": "verified"}],
            "topic_cards": [{"id": "test", "name": "example", "entry": "/work/sample",
                             "refs": ["R1", "R2"], "env_rows": [1], "basis": "metadata", "progress": "unknown",
                             "next": "confirm"}],
        }

    def expand(self, **changes):
        return expand_reconciliation({**self.draft, **changes}, self.inventory, self.previous,
                                     task=self.task, environment_rows=1)

    def test_preserves_source_order_evidence_and_unmapped_parents(self):
        result = self.expand()
        rows = result["items"]
        self.assertEqual([r["source"] for r in rows], self.inventory["projects"])
        self.assertEqual([r["row"] for r in rows], [1, 2, 3, 4])
        self.assertEqual(rows[0]["git_branch"], "feature")
        self.assertTrue(rows[0]["dirty"])
        self.assertIsNone(rows[1]["dirty"])
        self.assertEqual(rows[-1]["refs"], ["R2"])
        self.assertEqual(result["scan_source"]["scope"], self.inventory["scan"])
        self.assertNotIn("/work/lib", {r["path"] for r in rows})
        self.assertEqual(result, self.expand())
        rows[-1]["refs"].append("edited")
        rows[0]["source"]["markers"].clear()
        self.assertEqual(rows[1]["refs"], ["R2"])
        self.assertEqual(self.draft["groups"][0]["refs"], ["R2"])
        self.assertEqual(self.inventory["projects"][0]["markers"], [".git"])

    def test_invalid_duplicate_overlapping_missing_or_unbounded_ranges(self):
        for rows in ("", "0", "-1", "1,2,3,4", "2", "2-4,4", "4-2", "2-5", "2-4,", "2-4 ", "2-999999999999", 1):
            bad = [{**self.draft["groups"][0], "rows": rows}, self.draft["groups"][1]]
            with self.subTest(rows=rows), self.assertRaises(ReconciliationError):
                self.expand(groups=bad)

    def test_dirty_requires_own_group_and_same_path_reference(self):
        bad = {**self.draft["groups"][1], "rows": "1-4", "refs": ["R2"]}
        with self.assertRaises(ReconciliationError) as caught:
            self.expand(groups=[bad])
        self.assertEqual(len(caught.exception.issues), 2)
        self.assertIn("changed repository", str(caught.exception))
        self.assertIn("exact registration", str(caught.exception))
        self.assertNotIn("/work/", str(caught.exception))

    def test_rejects_mismatched_sources_and_impersonation(self):
        for changes in [{"host": "other"}, {"caretaker_id": "other"}, {"task_id": "another"},
                        {"revision": "wrong"}, {"items": []}, {"approved": True}, {"isolated_test": True}]:
            with self.subTest(changes=changes), self.assertRaises(ReconciliationError):
                self.expand(**changes)
        for changes in [{"scope": {}}, {"source_time": "another"}, {"row_count": 3}]:
            with self.subTest(changes=changes), self.assertRaises(ReconciliationError):
                expand_reconciliation(self.draft, self.inventory, self.previous, task={**self.task, **changes})

    def test_checks_reference_ids_extra_pending_and_parent_boundaries(self):
        parent = self.draft["inferred_parents"][0]
        for changes in [
            {"extra_items": []}, {"extra_items": ["R2", "R2"]}, {"pending_review": []},
            {"pending_review": [{"id": "R2", "path": "/wrong"}]},
            {"inferred_parents": [{**parent, "ref": "R1"}]},
            {"inferred_parents": [{**parent, "child_rows": "1"}]},
            {"inferred_parents": [{**parent, "path": "/work/li", "ref": None}]},
            {"inferred_parents": [{**parent, "path": "/work/lib/a", "ref": None}]},
            {"groups": [{**self.draft["groups"][0], "refs": ["missing"]}, self.draft["groups"][1]]},
            {"groups": [{**self.draft["groups"][0], "path": "/changed"}, self.draft["groups"][1]]},
            {"environment": []}, {"environment": [{**self.draft["environment"][0], "row": True}]},
        ]:
            with self.subTest(changes=changes), self.assertRaises(ReconciliationError):
                self.expand(**changes)

    def test_rejects_duplicate_or_noncanonical_paths_and_unknown_git_state_type(self):
        source = self.inventory["projects"][0]
        for changes in [{"path": "/work/lib/a"}, {"path": "/work/../other"}, {"dirty": 1}, {"markers": "text"}]:
            self.inventory["projects"][0] = {**source, **changes}
            with self.subTest(changes=changes), self.assertRaises(ReconciliationError):
                self.expand()

    def test_patch_preserves_snapshot_bindings_and_separate_levels(self):
        prior, patch = deepcopy(self.draft), deepcopy(self.patch)
        merged = apply_reconciliation_patch(self.draft, self.patch)
        self.assertEqual(prior, self.draft)
        self.assertEqual(patch, self.patch)
        self.assertEqual(merged["groups"][1]["basis"], "new explanation")
        self.assertEqual(merged["groups"][0]["rows"], "4,2-3")
        task = {**self.task, "revision": patch["revision"], "parent": patch["parent"]}
        result = expand_reconciliation(merged, self.inventory, self.previous, environment_rows=1, task=task)
        with self.assertRaises(ReconciliationError):
            expand_reconciliation(merged, self.inventory, self.previous, task={**task, "parent": "stale"})
        self.assertEqual(result["items"][0]["role_status"], "verified")
        self.assertEqual(result["items"][0]["topic_status"], "assumption")
        self.assertEqual(result["items"][-1]["topic_status"], "unknown")
        self.assertEqual(result["topic_cards"], patch["topic_cards"])
        self.assertEqual(result["environment"], patch["environment"])
        merged["topic_cards"][0]["refs"] = ["invalid"]
        with self.assertRaises(ReconciliationError):
            expand_reconciliation(merged, self.inventory, self.previous)

    def evidence_input(self):
        merged = apply_reconciliation_patch(self.draft, self.patch)
        correction = {
            "host": "fixture", "caretaker_id": "test-manager", "task_id": "task", "revision": "draft-3",
            "parent": "draft-2", "recovery": "restored v2", "changes": ["updated role"], "handoff": "review",
            "group_updates": [{"rows": "1", "basis": "more specific", "uncertainty": "still unknown",
                               "role_status": "assumption", "topic_status": "unknown", "role": "repository"}],
            "scan_request": {"operation": "inventory", "max_depth": 6, "max_projects": 500,
                             "necessary_metadata": True, "compare_to": "draft-3", "purpose": "核实覆盖范围"},
        }
        return merged, correction

    def test_evidence_preserves_all_untouched_groups_and_relations_and_keeps_request_inert(self):
        merged, correction = self.evidence_input()
        original, reply = deepcopy(merged), deepcopy(correction)
        with patch.object(scanner, "scan_inventory", side_effect=AssertionError("must not scan")):
            result = apply_evidence_corrections(merged, correction)
        expected = deepcopy(original)
        expected["groups"][1].update(reply["group_updates"][0])
        expected.update({k: v for k, v in reply.items() if k != "group_updates"})
        self.assertEqual(result, expected)
        task = {**self.task, "parent": "draft-2", "revision": "draft-3"}
        expanded = expand_reconciliation(result, self.inventory, self.previous, task=task, environment_rows=1)
        preview = build_review_preview(expanded, registry_revision="prior", response_sha256="a" * 64)
        self.assertEqual(preview["groups"], expected["groups"])
        self.assertNotIn("scan_request", preview)
        result["environment"].clear()
        result["groups"][0]["refs"].clear()
        result["changes"].clear()
        result["scan_request"].clear()
        self.assertEqual(merged, original)
        self.assertEqual(correction, reply)
        second = {**correction, "scan_request": None, "group_updates": [
            {"rows": "1", "topic": "changed topic"}, {"rows": "4,2-3", "primary_category": "tool"}]}
        updated = apply_evidence_corrections(merged, second)
        self.assertEqual(updated["groups"][0]["primary_category"], "tool")
        self.assertEqual(updated["groups"][1]["topic"], "changed topic")
        self.assertIsNone(updated["scan_request"])

    def test_evidence_rejects_rebinding_invalid_status_and_unapproved_fields(self):
        merged, correction = self.evidence_input()
        for change in [
            {"host": "another"}, {"caretaker_id": "another"}, {"task_id": "other"}, {"parent": "stale"},
            {"revision": "draft-2"}, {"changes": []}, {"handoff": " "}, {"recovery": None},
            {"environment": []}, {"approved": True}, {"groups": []}, {"scan_request": "run"},
            {"group_updates": []}, {"group_updates": correction["group_updates"] * 2},
            *({"group_updates": [item]} for item in (
                {"rows": "1"}, {"rows": "2-4", "basis": "other"}, {"rows": "1", "refs": ["R2"]},
                {"rows": "1", "topic_status": "U"}, {"rows": "1", "role_status": "confirmed"},
                {"rows": "1", "role": ""}, {"rows": [1], "topic": "wrong"}, {"basis": "missing key"},
            )),
        ]:
            with self.subTest(change=change), self.assertRaises(ReconciliationError):
                apply_evidence_corrections(merged, {**correction, **change})
        for key in correction:
            with self.subTest(missing=key), self.assertRaises(ReconciliationError):
                apply_evidence_corrections(merged, {k: v for k, v in correction.items() if k != key})
        with self.assertRaises(ReconciliationError):
            apply_evidence_corrections(self.preview_input(), correction)

    def preview_input(self):
        draft = apply_reconciliation_patch(self.draft, self.patch)
        return expand_reconciliation(draft, self.inventory, self.previous, environment_rows=1)

    def test_preview_exposes_only_the_contract_and_keeps_raw_sources_immutable(self):
        expanded = self.preview_input()
        expanded["items"][0]["source"]["unrelated"] = "hidden"
        expanded["scan_source"]["extra"] = "hidden"
        prior = deepcopy(expanded)
        preview = build_review_preview(expanded, registry_revision="prior", response_sha256="a" * 64)
        self.assertEqual(set(preview), {"schema_version", "host", "caretaker_id", "task_id", "revision",
                                        "registry_revision", "response_sha256", "scan_source", "groups",
                                        "rows", "environment", "topic_cards"})
        self.assertEqual(preview["schema_version"], "starwharf.preview.v1")
        self.assertEqual(preview["groups"], expanded["groups"])
        self.assertNotIn("hidden", repr(preview))
        self.assertEqual([r["path"] for r in preview["rows"]], [r["path"] for r in self.inventory["projects"]])
        self.assertTrue(all(set(r) == {"path", "dirty", "markers", "git_branch"} for r in preview["rows"]))
        self.assertTrue(preview["rows"][0]["dirty"])
        self.assertIsNone(preview["rows"][1]["dirty"])
        preview["groups"][0]["refs"].clear()
        preview["rows"][0]["markers"].clear()
        self.assertEqual(prior, expanded)

    def test_inventory_scanner_to_preview_in_an_isolated_tree(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp).resolve()
            for path in ("app", "lib/a", "lib/b", "lib/sample"):
                (root / path).mkdir(parents=True)
                (root / path / "Makefile").touch()
            (root / "lib/a/necessaryv2.YAML").touch()
            with patch.object(scanner, "candidate_roots", return_value=[root, root / "lib"]), \
                    patch.object(scanner, "manager_status", return_value={}), \
                    patch.object(scanner, "_environment_snapshot", return_value={}):
                scan = scanner.scan_inventory(default_cwd=root, agentdock_version="fixture", server_name="test",
                                              policy=scanner.ScanPolicy(max_depth=2))
        self.assertEqual(len(scan["projects"]), 4)
        self.assertEqual(len(scan["environment"]["necessary_files"]), 1)
        self.assertGreater(scan["scan"]["necessary_walk"]["visited"], len(scan["projects"]))
        self.inventory.update(scan=scan["scan"], projects=scan["projects"], generated_at=scan["generated_at"])
        self.previous["items"][0]["path"] = self.patch["topic_cards"][0]["entry"] = str(root / "app")
        self.previous["items"][1]["path"] = self.draft["pending_review"][0]["path"] = str(root / "lib")
        self.draft["inferred_parents"][0]["path"] = str(root / "lib")
        result = build_review_preview(self.preview_input(), registry_revision="prior", response_sha256="b" * 64)
        self.assertEqual(result["scan_source"]["scope"], scan["scan"])
        self.assertEqual([row["path"] for row in result["rows"]], [row["path"] for row in scan["projects"]])

    def test_preview_preserves_new_scan_diagnostics_without_relaxing_task_binding(self):
        walk = {"visited": 7, "depth_boundary_visits": 3, "permission_errors": 1, "other_errors": 0}
        scope = self.inventory["scan"]
        scope.update(excluded_directory_names=["cache", "vendor"], excluded_directory_count=2,
                     skips_hidden_and_linked_directories=True, necessary_walk=walk)
        with self.assertRaises(ReconciliationError):
            self.expand()  # task still bound to the original scan
        self.task["scope"] = deepcopy(scope)
        self.assertEqual(self.expand()["scan_source"]["scope"], scope)
        source = self.preview_input()
        preview = build_review_preview(source, registry_revision="prior", response_sha256="a" * 64)
        self.assertEqual(preview["scan_source"]["scope"], scope)
        preview["scan_source"]["scope"]["necessary_walk"]["visited"] = 0
        self.assertEqual(source["scan_source"]["scope"], scope)
        for change in (
            {"extra": "unsupported"}, {"excluded_directory_names": ["cache", "cache"]},
            {"excluded_directory_names": ["cache"]}, {"excluded_directory_names": [1, None]},
            {"skips_hidden_and_linked_directories": 1}, {"necessary_walk": []}, {"necessary_walk": {}},
            {"necessary_walk": {**walk, "extra": 0}}, {"necessary_walk": {**walk, "visited": False}},
            {"necessary_walk": {**walk, "other_errors": -1}},
            {"necessary_walk": {**walk, "depth_boundary_visits": 8}},
        ):
            bad = deepcopy(source)
            bad["scan_source"]["scope"].update(change)
            with self.subTest(change=change), self.assertRaises(ReconciliationError):
                build_review_preview(bad, registry_revision="prior", response_sha256="a" * 64)

    def test_preview_rejects_oversize_stale_and_malformed_data(self):
        for target, key, value in [
            ("items", "row", 2), ("items", "path", "/wrong"), ("items", "dirty", 1),
            ("items", "git_branch", "stale"), ("groups", "role", "edited"),
            ("groups", "role_status", "unrecognized"), ("groups", "rows", "1"),
            ("groups", "approved", True), ("environment", "row", True),
            ("environment", "approval", "forbidden"), ("topic_cards", "progress", "示" * 90000),
        ]:
            expanded = self.preview_input()
            expanded[target][0][key] = value
            with self.subTest(target=target, key=key), self.assertRaises(ReconciliationError):
                build_review_preview(expanded, registry_revision="prior", response_sha256="a" * 64)
        with self.assertRaises(ReconciliationError):
            build_review_preview(self.preview_input(), registry_revision="prior", response_sha256="invalid")
        with self.assertRaises(ReconciliationError):
            build_review_preview(self.preview_input(), registry_revision="", response_sha256="a" * 64)
        with self.assertRaises(ReconciliationError):
            build_review_preview(self.expand(), registry_revision="prior", response_sha256="a" * 64)

    def test_rejects_patch_rebinding_or_partial_data(self):
        for changes in [
            {"parent": "other"}, {"task_id": "other"}, {"host": "other"}, {"revision": "draft-1"},
            {"group_updates": [{"rows": "2-4", "role": "replacement"}]},
            {"group_updates": [{"rows": "1", "refs": []}]},
            {"group_updates": self.patch["group_updates"] * 2}, {"approved": True},
            {"environment": self.draft["environment"]}, {"environment": []},
            {"levels": {**self.patch["levels"], "role_status": ["V"]}},
            {"levels": {**self.patch["levels"], "role_status": ["V", "?"]}},
            {"topic_cards": [{**self.patch["topic_cards"][0], "env_rows": [2]}]},
        ]:
            with self.subTest(changes=changes), self.assertRaises(ReconciliationError):
                apply_reconciliation_patch(self.draft, {**self.patch, **changes})


if __name__ == "__main__":
    unittest.main()
