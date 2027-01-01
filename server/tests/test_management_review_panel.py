"""Black-box tests of the isolated Mac panel process using private synthetic files."""
from __future__ import annotations

import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

if __package__ and __package__.startswith("server."):
    from ..management_reconciliation import build_review_preview
    from ..management_review_store import ReviewStore, files
else:
    from management_reconciliation import build_review_preview
    from management_review_store import ReviewStore, files

if __package__:
    from . import test_management_reconciliation as fixtures
else:
    import test_management_reconciliation as fixtures


class PanelTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.store = ReviewStore(self.root / "reviews", host="fixture", caretaker="test-manager")
        self.manifest = {"host": "fixture", "caretaker": "test-manager", "store": str(self.store.root), "bindings": {}}
        self.path = self.root / "local.json"
        self.write(self.path, self.manifest)

    def write(self, path, value):
        raw = files._json_bytes(value)
        files._atomic_write(path, raw)
        return hashlib.sha256(raw).hexdigest()

    def submit(self, n=2, *, changed="example", separate=False, session="private-session"):
        f = fixtures.ReconciliationTests()
        f.setUp()
        source = f.preview_input()
        source.update(revision=f"phase-5-v{n}", parent=f"phase-5-v{n - 1}")
        if separate:
            source["task_id"] = "different-task"
        group = source["groups"][1]
        group["basis"] = source["items"][0]["basis"] = changed
        registry = {**f.previous, "revision": "phase-4-v1"}
        common = {k: source[k] for k in ("host", "caretaker_id", "task_id", "revision")}
        task = {**f.task, **common, "parent": source["parent"], "request": "private-prompt",
                "source_session": session, "issued_at": "2020-01-02T12:00:00Z"}
        receipt = {**common, "conversation_id": "private-conversation", "status": "SUCCESS", "rc": 0,
                   "size": 1, "response_sha256": "a" * 64, "finished_at": "2020-01-02T12:00:01Z"}
        preview = build_review_preview(source, registry_revision=registry["revision"],
                                       response_sha256=receipt["response_sha256"])
        registry_path, directory = self.root / "registry.json", self.root / f"trial-4-v{n}"
        directory.mkdir(mode=0o700)
        binding = {"registry": str(registry_path), "dir": str(directory),
                   "registryDigest": self.write(registry_path, registry)}
        for key, document in (("task", task), ("preview", preview), ("receipt", receipt)):
            binding[key + "Digest"] = self.write(directory / (key + ".json"), document)
        self.manifest["bindings"][source["revision"]] = binding
        self.write(self.path, self.manifest)
        return self.store.submit(source, task_id=source["task_id"], receipt=directory.name + "/receipt.json",
                                 base=self.store.status()["head"])

    def panel(self, *args, denied=False):
        before = self.store.index.read_bytes()
        if len(args) == 4 and args[0] == "undo":
            args += ("fixture", "test-manager")
        result = subprocess.run([
            sys.executable, "-I", "-B", "-S", "-c",
            'import runpy,sys;sys.path.insert(0,sys.argv.pop(1));runpy.run_module("management_review_panel",run_name="__main__")',
            str(Path(__file__).resolve().parents[1]), str(self.path), *args,
        ], capture_output=True, stdin=subprocess.DEVNULL, timeout=10)
        self.assertEqual(result.returncode, int(denied), result.stderr)
        if denied or not args:
            self.assertEqual(self.store.index.read_bytes(), before)
        if denied:
            self.assertEqual(result.stdout, b"")
            self.assertEqual(result.stderr, b"Local review unavailable or operation rejected.\n")
            return
        self.assertEqual(result.stderr, b"")
        self.assertNotIn(b"private-", result.stdout)
        self.assertNotIn(str(self.root).encode(), result.stdout)
        return json.loads(result.stdout)

    def test_navigation_only_exposes_digest_of_the_pinned_source(self):
        session = "sess_" + "ab" * 8
        first = self.submit(session=session)
        self.store.approve(first, "checked")
        state = self.panel()
        self.assertNotIn(session, json.dumps(state))
        task = json.loads(state["snapshot"]["task"])
        self.assertEqual(task["source_session_sha256"], hashlib.sha256(session.encode()).hexdigest())
        self.assertNotIn("source_session", task)

    def test_invalid_source_cannot_become_a_navigation_target(self):
        first = self.submit(session="sess_" + "ab" * 8 + "/wrong")
        self.store.approve(first, "checked")
        self.assertNotIn("source_session_sha256", json.loads(self.panel()["snapshot"]["task"]))

    def test_pending_rejected_and_corrected_replies_are_separate(self):
        self.assertIsNone(self.panel()["snapshot"])
        first = self.submit()
        result = self.panel()
        self.assertEqual(set(result), {"host", "caretaker", "head", "active", "pending", "target",
                                       "canWithdraw", "decisions", "changes", "snapshot"})
        self.assertEqual(result["pending"], first)
        self.assertIsNone(result["changes"])
        self.assertEqual(result["decisions"], [])
        self.assertEqual(result["snapshot"]["registryPath"], "evidence/phase-4-reconciliation-v1.json")
        self.assertEqual(result["snapshot"]["previewPath"], "evidence/trial-4-v2/preview.json")
        self.assertEqual(json.loads(result["snapshot"]["task"])["scope"],
                         json.loads(result["snapshot"]["preview"])["scan_source"]["scope"])
        self.store.return_for_revision(first, "needs evidence")
        self.assertIsNone(self.panel()["snapshot"])
        self.submit(3, changed="specific")
        result = self.panel()
        self.assertEqual([e["action"] for e in result["decisions"]], ["return"])
        self.assertEqual(result["decisions"][0]["version"], "phase-5-v2")
        self.assertEqual(result["changes"], {"added": 0, "removed": 0, "changed": 1, "unchanged": 3,
                                              "rows": [{"path": "/work/sample", "before": "example",
                                                        "after": "specific", "fields": ["basis"]}]})

    def test_active_preferred_recovery_chain_with_stale_and_pending_protection(self):
        first = self.submit()
        self.store.approve(first, "checked")
        second = self.submit(3)
        result = self.panel()
        self.assertEqual(result["snapshot"]["version"], "phase-5-v2")
        self.assertEqual(result["pending"], second)
        self.panel("undo", second, first, "none", denied=True)
        self.store.approve(second, "checked")
        self.panel("undo", second, first, first, denied=True)
        self.panel("undo", second, second, "none", denied=True)
        self.panel("undo", first, second, first, denied=True)
        self.panel("approve", second, second, first, denied=True)
        self.panel("undo", second, second, first, "foreign", "test-manager", denied=True)
        self.panel("undo", second, second, first, "fixture", "other-manager", denied=True)
        recovered = self.panel("undo", second, second, first)
        self.assertTrue(recovered["canWithdraw"])
        self.assertEqual(recovered["snapshot"]["version"], "phase-5-v2")
        self.assertEqual(recovered["decisions"][-1]["version"], "phase-5-v2")
        self.panel("undo", second, second, first, denied=True)
        withdrawn = self.panel("undo", recovered["head"], recovered["active"], "none")
        self.assertIsNone(withdrawn["active"])
        self.assertIsNone(withdrawn["snapshot"])
        self.assertIsNone(withdrawn["changes"])
        self.assertEqual(withdrawn["decisions"][-1]["action"], "withdraw")
        self.assertEqual(self.panel(), withdrawn)

    def test_rejects_mismatched_identity_permissions_rehashed_edits_and_bad_digests(self):
        first = self.submit()
        self.store.approve(first, "checked")
        self.path.chmod(0o644)
        self.panel(denied=True)
        self.path.chmod(0o600)
        self.write(self.path, {**self.manifest, "host": "different"})
        self.panel(denied=True)
        binding = self.manifest["bindings"]["phase-5-v2"]
        for name in ("registry", "receipt", "task", "preview"):
            path = Path(binding["registry"]) if name == "registry" else Path(binding["dir"]) / (name + ".json")
            source = json.loads(path.read_bytes())
            digest = binding[name + "Digest"]
            self.write(self.path, self.manifest)
            path.chmod(0o640)
            self.panel(denied=True)
            path.chmod(0o600)
            replacement = {**source, "host": "foreign"} if name != "preview" else {**source, "groups": []}
            binding[name + "Digest"] = self.write(path, replacement)
            self.panel(denied=True)
            self.write(self.path, self.manifest)
            self.panel("undo", first, first, "none", denied=True)
            self.assertEqual(self.write(path, source), digest)
            binding[name + "Digest"] = digest
        self.write(self.path, self.manifest)
        self.assertEqual(self.panel()["active"], first)

    def test_user_override_or_missing_recovery_binding_rejected_before_activation(self):
        first = self.submit()
        self.store.approve(first, "checked")
        second = self.submit(3)
        self.store.approve(second, "checked")
        del self.manifest["bindings"]["phase-5-v2"]
        self.write(self.path, self.manifest)
        self.panel("undo", second, second, first, denied=True)
        corrected = self.store.correct(second, "/work/sample", {"candidate_topic": "user override"}, "user")
        self.store.approve(corrected, "checked")
        self.panel(denied=True)

    def test_unrelated_previous_task_has_no_diff(self):
        first = self.submit()
        self.store.return_for_revision(first, "sample")
        self.submit(3, separate=True)
        self.assertIsNone(self.panel()["changes"])


if __name__ == "__main__":
    unittest.main()
