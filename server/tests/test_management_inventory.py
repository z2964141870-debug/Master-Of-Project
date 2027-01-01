from __future__ import annotations

import os
import tempfile
from pathlib import Path
import unittest
from unittest.mock import patch

import management_inventory


class ManagementInventoryTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory(prefix="agentsdock-management-")
        self.root = Path(self.temp.name)
        hostname = patch.object(management_inventory.socket, "gethostname", return_value="lab-a")
        hostname.start()
        self.addCleanup(hostname.stop)
        settings = patch.dict(os.environ, {
            "AGENTSDOCK_MANAGER_MEMORY_ROOT": str(self.root),
            "AGENTSDOCK_MANAGEMENT_ROOTS": "",
        })
        settings.start()
        self.addCleanup(settings.stop)
        self.addCleanup(self.temp.cleanup)

    def test_scan_is_bounded_and_discovers_project_markers(self) -> None:
        project = self.root / "projects" / "alpha"
        project.mkdir(parents=True)
        (project / "pyproject.toml").write_text("[project]\nname='alpha'\n")
        (project / "necessaryv2.yaml").write_text("token: must-never-appear\n")
        hidden = self.root / "projects" / ".cache" / "ignored"
        hidden.mkdir(parents=True)
        (hidden / "package.json").write_text("{}")

        inventory = management_inventory.scan_inventory(
            default_cwd=self.root,
            agentdock_version="test",
            server_name="test-machine",
            policy=management_inventory.ScanPolicy(max_depth=4, max_projects=10),
        )

        self.assertTrue(inventory["read_only"])
        self.assertEqual(inventory["machine"]["agentdock_version"], "test")
        self.assertEqual([item["path"] for item in inventory["projects"]], [str(project.resolve())])
        self.assertEqual(inventory["projects"][0]["kind"], "python")
        necessary = inventory["environment"]["necessary_files"]
        self.assertEqual([item["path"] for item in necessary], [str((project / "necessaryv2.yaml").resolve())])
        self.assertNotIn("must-never-appear", repr(inventory))

    def test_project_limit_sets_truncated_without_scanning_unbounded_tree(self) -> None:
        for name in ("a", "b", "c"):
            directory = self.root / name
            directory.mkdir()
            (directory / "package.json").write_text("{}")

        projects, truncated = management_inventory.scan_projects(
            [self.root],
            management_inventory.ScanPolicy(max_depth=1, max_projects=2),
        )

        self.assertEqual(len(projects), 2)
        self.assertTrue(truncated)

    def test_necessary_diagnostics_distinguish_depth_and_access_from_project_limit(self) -> None:
        inaccessible = self.root / "restricted"
        inaccessible.mkdir()
        (self.root / "linked.yaml").write_text("private")
        (self.root / "necessary.yaml").symlink_to(self.root / "linked.yaml")
        original = Path.iterdir

        def guarded(path):
            if path == inaccessible.resolve():
                raise PermissionError()
            return original(path)

        with patch.object(Path, "iterdir", guarded):
            inventory = management_inventory.scan_inventory(
                default_cwd=self.root, agentdock_version="test", server_name="fixture",
                policy=management_inventory.ScanPolicy(max_depth=1),
            )
        self.assertEqual(inventory["environment"]["necessary_files"], [])
        self.assertFalse(inventory["scan"]["truncated"])
        self.assertEqual(inventory["scan"]["necessary_walk"], {
            "visited": 2, "depth_boundary_visits": 1, "permission_errors": 1, "other_errors": 0,
        })

    def test_necessary_typo_variant_is_visible_without_reading_contents(self) -> None:
        target = self.root / "nessary_v2.yaml"
        target.write_text("secret: should-not-be-read\n")
        files = management_inventory.find_necessary_files(
            [self.root], management_inventory.ScanPolicy(max_depth=2, max_projects=10),
        )
        self.assertEqual(len(files), 1)
        self.assertEqual(files[0]["name"], "nessary_v2.yaml")
        self.assertEqual(files[0]["match_rule"], "nessary-prefix-typo-variant")
        self.assertNotIn("should-not-be-read", repr(files))

    def test_project_categories_keep_dependency_hits_distinct_from_repositories(self) -> None:
        repo = self.root / "projects" / "alpha"
        repo.mkdir(parents=True)
        (repo / ".git").mkdir()
        (repo / "pyproject.toml").write_text("[project]\nname='alpha'\n")
        dependency = repo / "vendor" / "demo"
        dependency.mkdir(parents=True)
        (dependency / "package.json").write_text("{}")
        projects, _ = management_inventory.scan_projects(
            [self.root], management_inventory.ScanPolicy(max_depth=8, max_projects=10),
        )
        by_path = {item["path"]: item for item in projects}
        self.assertEqual(by_path[str(repo.resolve())]["category"], "repository")
        self.assertEqual(by_path[str(dependency.resolve())]["category"], "dependency_or_external")

    def test_candidate_roots_are_deduplicated_and_ignore_missing_paths(self) -> None:
        projects = self.root / "Projects"
        projects.mkdir()
        roots = management_inventory.candidate_roots(self.root, home=self.root)
        self.assertEqual(len(roots), len(set(roots)))
        self.assertIn(self.root.resolve(), roots)
        self.assertTrue(any(root.exists() and projects.exists() and root.samefile(projects) for root in roots))
        self.assertNotIn((self.root / "does-not-exist").resolve(), roots)

    def test_manager_status_reads_machine_partitioned_memory(self) -> None:
        machine_root = self.root / "lab-a"
        (machine_root / "evidence").mkdir(parents=True)
        (machine_root / "00-index.md").write_text("# Phase 2\n下一步：补环境证据\n")
        (machine_root / "evidence" / "phase-2.md").write_text("evidence")

        status = management_inventory.manager_status(memory_root=self.root)

        self.assertTrue(status["configured"])
        self.assertEqual(status["status"], "trial")
        self.assertEqual(status["current_phase"], "Phase 2")
        self.assertEqual(status["evidence_count"], 1)
        self.assertTrue(status["memory_root"].endswith("/lab-a"))

    def test_manager_file_reads_only_bounded_text_artifacts(self) -> None:
        machine_root = self.root / "lab-a"
        (machine_root / "evidence").mkdir(parents=True)
        (machine_root / "00-index.md").write_text("# Phase 3\n可查看\n", encoding="utf-8")
        (machine_root / "evidence" / "phase-3.md").write_text("evidence\n", encoding="utf-8")

        result = management_inventory.manager_file("evidence/phase-3.md", memory_root=self.root)

        self.assertTrue(result["read_only"])
        self.assertEqual(result["relative_path"], "evidence/phase-3.md")
        self.assertEqual(result["content"], "evidence\n")

    def test_manager_file_rejects_escape_and_unknown_extensions(self) -> None:
        machine_root = self.root / "lab-a"
        machine_root.mkdir(parents=True)
        (machine_root / "00-index.md").write_text("# Phase 3\n", encoding="utf-8")
        (machine_root / "secret.ini").write_text("secret", encoding="utf-8")

        with self.assertRaises(ValueError):
            management_inventory.manager_file("../secret.ini", memory_root=self.root)
        with self.assertRaises(ValueError):
            management_inventory.manager_file("secret.ini", memory_root=self.root)

    def test_unregistered_machine_never_falls_back_to_other_partitions(self) -> None:
        other = self.root / "lab-b"
        other.mkdir()
        (other / "00-index.md").write_text("# Phase 2\n")
        (self.root / "00-index.md").write_text("# Phase 3\n")
        self.assertFalse(management_inventory.manager_status()["configured"])
        self.assertEqual(management_inventory.manager_status()["files"], [])
        for key in ("00-index.md", "lab-b/00-index.md"):
            with self.assertRaises(FileNotFoundError):
                management_inventory.manager_file(key)

    def test_legacy_alias_requires_unique_exact_hostname_in_heading(self) -> None:
        for folder, hostname in (("first", "lab-a2"), ("second", "lab-a")):
            root = self.root / folder
            root.mkdir()
            (root / "00-index.md").write_text(f"# 主机描述 (`{hostname}`) 机器大管家记忆索引\n")
        status = management_inventory.manager_status()
        self.assertTrue(status["configured"])
        self.assertTrue(status["memory_root"].endswith("/second"))
        self.assertIn("lab-a", status["name"])
        (self.root / "first" / "00-index.md").write_text("# 旧机 (`lab-a`) 机器大管家记忆索引\n")
        self.assertFalse(management_inventory.manager_status()["configured"])
        with self.assertRaises(FileNotFoundError):
            management_inventory.manager_file("00-index.md")

    def test_wrong_binding_in_exact_directory_is_rejected(self) -> None:
        root = self.root / "lab-a"
        root.mkdir()
        (root / "00-index.md").write_text("# 主机 (`lab-b`) 机器大管家记忆索引\n")
        self.assertFalse(management_inventory.manager_status()["configured"])

    def test_flat_layout_hides_other_machine_trees_from_listing_and_reads(self) -> None:
        (self.root / "00-index.md").write_text("# 主机 (`lab-a`) 机器大管家记忆索引\n")
        for folder in ("evidence", "lab-b", "history", "evidence/other"):
            root = self.root / folder
            root.mkdir()
            (root / "report.md").write_text(folder)
            if folder in ("lab-b", "evidence/other"):
                (root / "00-index.md").write_text("# Phase 3\n")
        paths = {f["relative_path"] for f in management_inventory.manager_status()["files"]}
        self.assertEqual(paths, {"00-index.md", "evidence/report.md", "history/report.md"})
        for key in ("lab-b/report.md", "evidence/other/report.md"):
            with self.assertRaises(FileNotFoundError):
                management_inventory.manager_file(key)
        self.assertEqual(management_inventory.manager_file("history/report.md")["content"], "history")

    def test_manager_rejects_linked_root_partition_index_directory_and_file(self) -> None:
        root = self.root / "lab-a"
        other = self.root / "lab-b"
        other.mkdir()
        (other / "00-index.md").write_text("# Phase 2\n")
        (other / "report.md").write_text("foreign")
        root.symlink_to(other)
        self.assertFalse(management_inventory.manager_status()["configured"])
        root.unlink()
        root.mkdir()
        index = root / "00-index.md"
        index.symlink_to(other / "00-index.md")
        self.assertFalse(management_inventory.manager_status()["configured"])
        index.unlink()
        index.write_text("# Phase 3\n")
        (root / "evidence").symlink_to(other)
        (root / "file.md").symlink_to(index)
        os.link(other / "report.md", root / "hardlink.md")
        (self.root / "alias").symlink_to(self.root)
        self.assertFalse(management_inventory.manager_status(memory_root=self.root / "alias")["configured"])
        paths = [f["relative_path"] for f in management_inventory.manager_status()["files"]]
        self.assertEqual(paths, ["00-index.md"])
        for key in ("evidence/report.md", "file.md", "hardlink.md"):
            with self.assertRaises(FileNotFoundError):
                management_inventory.manager_file(key)
        for key in ("evidence/../00-index.md", str(index), "./00-index.md"):
            with self.assertRaises(ValueError):
                management_inventory.manager_file(key)

    def test_replaced_partition_is_rejected_before_listing_or_reading(self) -> None:
        root = self.root / "lab-a"
        root.mkdir()
        (root / "00-index.md").write_text("# Phase 3\n")
        registration = management_inventory._manager_memory_directory()
        root.rename(self.root / "previous")
        root.mkdir()
        (root / "00-index.md").write_text("# 主机 (`lab-b`) 机器大管家记忆索引\n")
        with patch.object(management_inventory, "_manager_memory_directory", return_value=registration):
            self.assertFalse(management_inventory.manager_status()["configured"])
            with self.assertRaises(FileNotFoundError):
                management_inventory.manager_file("00-index.md")

    def test_process_snapshot_exposes_name_without_executable_path(self) -> None:
        with patch.object(
            management_inventory,
            "_command_lines",
            return_value=["12 1 yu 4.0 0.2 S 00:01:02 /opt/private/bin/python --secret"],
        ):
            processes = management_inventory._process_snapshot(1.0)

        self.assertEqual(processes[12]["command"], "python")


if __name__ == "__main__":
    unittest.main()
