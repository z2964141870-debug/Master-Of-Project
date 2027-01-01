"""Static checks against a disposable synthetic project only."""

from pathlib import Path
import json
import os
import tempfile
import unittest
from unittest.mock import patch

if __package__ and __package__.startswith("server."):
    from .. import management_env_references as refs
else:
    import management_env_references as refs


CANDIDATES = (".venv", ".venv-jt2")


class EnvironmentReferencesTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.parent = Path(temp.name).resolve()
        self.root = self.parent / "project"
        self.root.mkdir()

    def write(self, path, text):
        file = self.root / path
        file.parent.mkdir(exist_ok=True, parents=True)
        file.write_text(text, encoding="utf-8")
        return file

    def scan(self, *entries):
        return refs.environment_references(self.root, CANDIDATES, entries)

    def hits(self, path, text):
        self.write(path, text)
        result = self.scan(path)
        self.assertIn("runtime_default_unverified", result["limitations"])
        self.assertEqual(set(result), {"entries", "limitations"})
        entry, = result["entries"]
        self.assertEqual(set(entry), {"path", "kind", "hits"})
        self.assertEqual(entry["path"], path)
        for hit in entry["hits"]:
            self.assertEqual(set(hit), {"candidate", "line", "context", "default_hint"})
            self.assertIs(hit["default_hint"], hit["context"] == "fallback")
        return [(h["candidate"], h["line"], h["context"]) for h in entry["hits"]]

    def test_approved_entries_only_and_no_execution_or_discovery(self):
        self.write("Makefile", "ENV ?= .venv\n# .venv-jt2\n")
        self.write("pyproject.toml", '[tool.demo]\npython = ".venv-jt2/bin/python" # .venv')
        self.write("README.md", "Example: .venv-jt2.\n")
        marker = self.parent / "should-not-exist"
        self.write("scripts/run.sh", f"touch {marker}\nsource .venv/bin/activate\n")
        self.write("train.py", f"open({str(marker)!r},'w').close()\n")
        for extra in (".env", ".git/config", ".venv/pyvenv.cfg", "secrets", "scripts/not_approved.py"):
            self.write(extra, "secret .venv")
        names = ("Makefile", "pyproject.toml", "README.md", "scripts/run.sh", "train.py")
        opened = []
        original = os.open

        def observe(name, flags, *args, **kwargs):
            self.assertFalse(flags & (os.O_WRONLY | os.O_RDWR | os.O_CREAT | os.O_TRUNC))
            if not flags & os.O_DIRECTORY:
                opened.append(name)
            return original(name, flags, *args, **kwargs)

        with patch.object(refs.os, "open", side_effect=observe), patch.object(refs.os, "scandir", side_effect=AssertionError):
            result = self.scan(*names)
        self.assertFalse(marker.exists())
        self.assertEqual(opened, [Path(n).name for n in names])
        self.assertEqual([e["kind"] for e in result["entries"]], ["makefile", "pyproject", "readme", "shell", "python"])
        self.assertEqual(result["entries"][-1]["hits"], [])
        for private in ("secret", "touch", str(self.parent), "source", "bin/activate", "ENV ?", "tool.demo"):
            self.assertNotIn(private, json.dumps(result))

    def test_exact_components_only(self):
        text = (" .venv .venv-jt2 ./x/.venv-jt2/bin/activate\n"
                ".venv-x .venv-jt20 .venv.old .venv2 x.venv .venv_1 .venv~ .venv+torch\n"
                ".venv@prod .venv$VAR .venv-jt2.backup .venv-jt2-suffix .venv%2F prefix-.venv\n"
                ".venv.\n")
        self.assertEqual(self.hits("README.md", text),
                         [(name, line, "documentation") for name, line in (
                             (".venv", 1), (".venv-jt2", 1), (".venv-jt2", 1), (".venv", 4))])

    def test_comments_and_defaults(self):
        self.assertEqual(self.hits("Makefile",
                                   "ENV ?= .venv # .venv-jt2\r\nENV := .venv-jt2\n# ENV ?= .venv\n"
                                   "\t.venv/bin/python3.10 -m pkg\n"),
                         [(".venv", 1, "fallback"), (".venv-jt2", 1, "comment"),
                          (".venv-jt2", 2, "assignment"), (".venv", 3, "comment"), (".venv", 4, "interpreter")])
        self.assertEqual(self.hits("scripts/run.sh",
                                   '#!/opt/project/.venv/bin/python\nexport V="${VENV:-.venv-jt2}" # .venv\n'
                                   'source .venv/bin/activate\necho "# .venv"\n'
                                   "echo '${V:-.venv}'\n# V=${V:=.venv}\nV=${V:=.venv}\n"),
                         [(".venv", 1, "shebang"), (".venv-jt2", 2, "fallback"), (".venv", 2, "comment"),
                          (".venv", 3, "activation"), (".venv", 4, "reference"), (".venv", 5, "reference"),
                          (".venv", 6, "comment"), (".venv", 7, "fallback")])

    def test_ambiguous_fallback_is_not_a_default(self):
        self.assertEqual(self.hits("Makefile", "CHOICES ?= .venv .venv-jt2\nPY ?= .venv/bin/python3.11\n"),
                         [(".venv", 1, "reference"), (".venv-jt2", 1, "reference"), (".venv", 2, "fallback")])

    def test_distinguish_html_comments_python_strings_and_toml_comments(self):
        self.assertEqual(self.hits("README.md", "<!-- TODO\n.venv --> `.venv-jt2` <!-- .venv -->\n"),
                         [(".venv", 2, "comment"), (".venv-jt2", 2, "documentation"), (".venv", 2, "comment")])
        self.assertEqual(self.hits("bin/run.py", 's = "# .venv"  # .venv-jt2\n'),
                         [(".venv", 1, "reference"), (".venv-jt2", 1, "comment")])
        self.assertEqual(self.hits("pyproject.toml", 'env = ".venv" # .venv-jt2\n'),
                         [(".venv", 1, "assignment"), (".venv-jt2", 1, "comment")])

    def test_paths_and_names_rejected_before_any_reads(self):
        bad = ("/run.sh", "scripts//run.sh", "scripts/../run.sh", "../run.py", "./train.py",
               "scripts\\run.py", ".git/run.sh", ".venv/bin/activate", ".env", "scripts/setup.env",
               "README", "config.py", "secrets.py", "bin/token.sh", "jobs/.env.py", "scripts/credentials.sh",
               "bin/.hidden.sh", "tools/ssh.sh", "tools/install.log", "logs/run.sh", "scripts/run.py\x00",
               "scripts/login.py", "env.sh", "tools/environment.sh", "jobs/envvars.py", "local_settings.py",
               "mykey.py", "bin/apikey.sh", "deploy_creds.sh", "dbpass.py", "run_log.sh", "load_env.py",
               "source.txt", "scripts/run.sh.bak", "scripts/sub/run.sh", "run.☃.py")
        with patch.object(refs.os, "open", side_effect=AssertionError):
            for path in bad:
                with self.subTest(path=path), self.assertRaises(ValueError):
                    self.scan("README.md", path)
            for names in ((), ("README.md",) * 2, tuple(f"test{i}.sh" for i in range(25))):
                with self.assertRaises(ValueError):
                    self.scan(*names)
            for candidates in ((), (".venv", ".venv"), ("../../env",), (".env",), ("token",),
                               (".venv.*",), (".venv-",), (".venv/private",), (".venv\n",),
                               tuple(f".venv-{i}" for i in range(17))):
                with self.assertRaises(ValueError):
                    refs.environment_references(self.root, candidates, ("README.md",))
            for path in (Path("/"), Path("."), self.root / "..", self.root / ".git", self.root / ".venv",
                         self.root / ".env.local", self.root / ".ssh", self.root / "logs" / "folder"):
                with self.assertRaises(ValueError):
                    refs.environment_references(path, CANDIDATES, ("README.md",))

    def test_reject_linked_entries_and_parent_directories(self):
        target = self.write("tools/run.py", "private = '.venv'")
        (self.root / "README.md").symlink_to(target)
        (self.root / "bin").symlink_to(target.parent, target_is_directory=True)
        alias = self.parent / "alias"
        alias.symlink_to(self.root, target_is_directory=True)
        with self.assertRaises(ValueError):
            refs.environment_references(alias / "tools", CANDIDATES, ("run.py",))
        with self.assertRaises(ValueError):
            self.scan("README.md")
        with self.assertRaises(ValueError):
            self.scan("bin/run.py")
        os.link(target, self.root / "run.py")
        with self.assertRaises(ValueError):
            self.scan("tools/run.py")

    def test_refuse_nonregular_or_cross_device_file_before_open(self):
        os.mkfifo(self.root / "Makefile")
        with self.assertRaises(ValueError):
            self.scan("Makefile")
        file = self.write("README.md", ".venv")
        info = list(file.stat())
        info[2] += 1
        with patch.object(refs.os, "stat", return_value=os.stat_result(info)), self.assertRaises(ValueError):
            self.scan("README.md")

    def test_detect_replacement_and_no_partial_success(self):
        file = self.write("README.md", "private .venv")
        other = self.write("Makefile", "private .venv-jt2")
        original = os.open

        def swap(name, *args, **kwargs):
            if name == "Makefile":
                other.unlink()
                other.write_text("private .venv")
            return original(name, *args, **kwargs)

        with patch.object(refs.os, "open", side_effect=swap), self.assertRaises(ValueError):
            self.scan(file.name, other.name)
        with self.assertRaises(ValueError) as rejected:
            self.scan(file.name, "tools/missing.sh")
        self.assertNotIn("missing", str(rejected.exception))

    def test_invalid_and_over_limit_data_are_not_returned(self):
        file = self.root / "README.md"
        for data in (b"private\xff", b"private\x00", b"private\x1b", b"x" * (refs._MAX_LINE + 1),
                     b"\n" * (refs._MAX_LINES + 1), b".venv " * (refs._MAX_HITS + 1),
                     b"x" * (refs._MAX_FILE + 1)):
            file.write_bytes(data)
            with self.assertRaises(ValueError) as caught:
                self.scan(file.name)
            self.assertNotIn("private", str(caught.exception))
        self.write("run.py", 's = """private')
        with self.assertRaises(ValueError) as caught:
            self.scan("run.py")
        self.assertNotIn("private", str(caught.exception))

    def test_limits_are_global(self):
        for name in ("README.md", "Makefile"):
            self.write(name, ".venv")
        for field, limit in (("_MAX_TOTAL", 9), ("_MAX_HITS", 1)):
            with patch.object(refs, field, limit), self.assertRaises(ValueError):
                self.scan("Makefile", "README.md")


if __name__ == "__main__":
    unittest.main()
