"""Only disposable synthetic fixtures. No project or environment inspection."""
from pathlib import Path
import json
import tempfile
import unittest
from unittest.mock import patch

if __package__ and __package__.startswith("server."):
    from .. import management_env_line_check as check
else:
    import management_env_line_check as check


class LineCheckTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.rows = {1: "/alpha/.venv", 2: "/beta/.venv", 3: "/beta/.venv-new"}
        self.candidates = (".venv", ".venv-new")

    def scan(self, text, wanted=((1, ".venv", 1),), *, entry="run.sh"):
        (self.root / entry).write_text(text)
        return check.check_reference_lines(self.root, entry, self.candidates, wanted, self.rows)

    def test_two_same_name_paths_are_distinct_and_private(self):
        report = self.scan('X="/alpha/.venv/bin/python" /beta/.venv/bin/activate\n'
                           '/other/private/.venv/bin/python --sensitive\n'
                           'Y=/beta/.venv-new/bin/python\n',
                           ((1, ".venv", 2), (3, ".venv-new", 1)))
        self.assertEqual([h["literal_row"] for line in report["lines"] for h in line["occurrences"]], [1, 2, 3])
        self.assertEqual(report["runtime"], "unknown")
        self.assertEqual(report["occupancy"], "unknown")
        self.assertEqual([line["line"] for line in report["lines"]], [1, 3])
        for value in ("alpha", "beta", "private", "bin/python", "sensitive"):
            self.assertNotIn(value, json.dumps(report))

    def test_no_normalization_or_dynamic_mapping(self):
        cases = ((".venv", "relative"), ("./.venv", "relative"), ("../alpha/.venv", "parent_relative"),
                 ("lib/.venv", "prefixed"), ("/alpha/../beta/.venv", "other_absolute"),
                 ("/alpha//.venv", "other_absolute"), ("/other/.venv", "other_absolute"),
                 ("$ROOT/.venv", "expression"), ("$(PWD)/.venv", "expression"),
                 ("~/.venv", "expression"), ("$ROOT\"/alpha/.venv", "expression"))
        for value, form in cases:
            with self.subTest(form=form, value=value):
                item, = self.scan(value + "/bin/python")["lines"][0]["occurrences"]
                self.assertEqual((item["form"], item["literal_row"]), (form, None))

    def test_comment_or_documentation_never_matches(self):
        for entry, text in (("Makefile", "# /alpha/.venv"), ("run.py", "# /alpha/.venv"),
                            ("README.md", "/alpha/.venv")):
            result = self.scan(text, entry=entry)
            row, = result["lines"][0]["occurrences"]
            self.assertEqual((row["form"], row["literal_row"]), ("non_executable_text", None))

    def test_count_or_line_drift_fails_the_whole_request(self):
        for text in ("/alpha/.venv", "/alpha/.venv\n.venv .venv", ".venv\n.venv-new"):
            with self.assertRaisesRegex(ValueError, "count changed"):
                self.scan(text, ((1, ".venv", 1), (2, ".venv", 1)))

    def test_limits_wrong_rows_and_bad_requests_before_file_open(self):
        with patch.object(check.refs, "_open", side_effect=AssertionError):
            for rows in ({}, {False: "/alpha/.venv"}, {1: "/alpha/../.venv"}, {1: "/x/.venv", 2: "/x/.venv"},
                         {1: "/.env"}, {1: "project/.venv"}, {1: "/x//.venv"}, {1: "/x/.venv/bin/python"}):
                with self.assertRaises(ValueError):
                    check.check_reference_lines(self.root, "run.sh", self.candidates, ((1, ".venv", 1),), rows)
            for wants in ((), ((0, ".venv", 1),), ((1, ".venv", True),), ((1, ".venv", 1),) * 2,
                          ((1, ".venv", 0),), ((4, ".env", 1),), ((1, ".venv", 1),) * 33):
                with self.assertRaises(ValueError):
                    check.check_reference_lines(self.root, "run.sh", self.candidates, wants, self.rows)

    def test_reuses_single_read_and_link_refusal(self):
        with patch.object(check.refs, "_read", wraps=check.refs._read) as reader:
            self.scan(".venv .venv", ((1, ".venv", 2),))
            self.assertEqual(reader.call_count, 1)
        (self.root / "task.sh").symlink_to(self.root / "run.sh")
        with self.assertRaisesRegex(ValueError, "unavailable"):
            check.check_reference_lines(self.root, "task.sh", self.candidates, ((1, ".venv", 2),), self.rows)


if __name__ == "__main__":
    unittest.main()
