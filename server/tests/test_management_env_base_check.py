"""Disposable fixtures only. No user repositories, installed tools or services."""
from __future__ import annotations

from copy import deepcopy
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

if __package__ and __package__.startswith("server."):
    from .. import management_env_base_check as check
else:
    import management_env_base_check as check


class BaseCheckTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.parent = Path(temp.name).resolve()
        self.root = self.parent / "fixture"
        self.root.mkdir()
        self.name = ".venv-sample"
        self.base = "/synthetic/private"
        self.rows = {17: self.base + "/" + self.name, 39: self.base + "/.venv-other",
                     61: "/alternative/" + self.name}
        self.candidates = (self.name, ".venv-other")
        self.file = self.root / "Makefile"
        self.text = ("# unrelated\n"
                     "task: .venv-sample/bin/python ./.venv-sample/bin/python3\n"
                     "unused\n\n\n\n"
                     "invoke '.venv-sample'\n")
        self.file.write_text(self.text)
        self.previous = self.receipt(self.file, ((2, self.name, 2), (7, self.name, 1)))

    def receipt(self, file, requests):
        return check.lines.check_reference_lines(
            self.root, file.name, self.candidates, requests, self.rows)["lines"]

    def scan(self, **overrides):
        params = dict(root=self.root, entry=self.file.name, base=self.base,
                      previous=self.previous, allowed_rows=self.rows)
        params.update(overrides)
        return check.check_reference_bases(**params)

    def test_equal_names_at_distinct_bases_and_no_private_output(self):
        unchanged = deepcopy(self.previous)
        for base, expected in ((self.base, 17), ("/alternative", 61), ("/unknown", None)):
            with self.subTest(base=base):
                report = self.scan(base=base)
                self.assertEqual(set(report), {"lines", "root_entry", "runtime", "occupancy", "limitations"})
                self.assertEqual(report["lines"], [
                    dict(line=2, occurrences=[
                        dict(context="interpreter", form="relative", base_row=expected),
                        dict(context="interpreter", form="relative", base_row=expected)]),
                    dict(line=7, occurrences=[dict(context="reference", form="relative", base_row=expected)])])
                self.assertEqual(report["runtime"], "unknown")
                self.assertEqual(report["occupancy"], "unknown")
                self.assertEqual(report["root_entry"], "missing")
                for value in (str(self.root), self.name, self.base, "Makefile", "task", "invoke", "python", "/"):
                    self.assertNotIn(value, json.dumps(report))
        self.assertEqual(self.previous, unchanged)

    def test_expression_stays_unresolved_even_with_matching_name_and_base(self):
        marker = self.parent / "never-created"
        file = self.root / "launch.sh"
        file.write_text(f'#!/bin/sh\ntouch {marker}\n\n\n\nexec "$HIDDEN_VALUE/.venv-sample/bin/python"\n')
        prior = self.receipt(file, ((6, self.name, 1),))
        (self.root / self.name).mkdir()
        result = self.scan(entry=file.name, previous=prior)
        self.assertEqual(result["root_entry"], "directory")
        self.assertEqual(result["lines"], [
            dict(line=6, occurrences=[dict(context="interpreter", form="expression", base_row=None)])])
        for private in ("HIDDEN_VALUE", "exec ", "touch", "launch", "python", self.name, "/"):
            self.assertNotIn(private, json.dumps(result))
        self.assertFalse(marker.exists())

    def test_only_granted_lines_are_decoded_or_inspected(self):
        text = self.text.replace("# unrelated", ".venv-other " * 500)
        raw = text.replace("\n", "\r\n").encode().replace(b"unused", b"\xff\x00")
        self.file.write_bytes(raw + b"ignored\xff")
        with patch.object(check.refs, "_context", wraps=check.refs._context) as contexts:
            self.assertEqual(self.scan()["root_entry"], "missing")
        self.assertEqual(contexts.call_count, 3)
        self.file.write_bytes(raw.replace(b"invoke", b"\xffinvoke"))
        with self.assertRaisesRegex(ValueError, "changed"):
            self.scan()

    def test_last_permitted_line_allows_crlf_but_rejects_missing_or_extra_control_bytes(self):
        index = check.refs._MAX_LINES
        self.file.write_bytes(b"\n" * (index - 1) + self.name.encode())
        prior = self.receipt(self.file, ((index, self.name, 1),))
        self.file.write_bytes(self.file.read_bytes() + b"\r\n")
        line, = self.scan(previous=prior)["lines"]
        self.assertEqual(line["line"], index)
        self.assertEqual(line["occurrences"][0]["base_row"], 17)
        for content in (b"\n", self.file.read_bytes().replace(b"\r\n", b"\r\r\n")):
            self.file.write_bytes(content)
            with self.assertRaisesRegex(ValueError, "changed"):
                self.scan(previous=prior)

    def test_order_matters_for_two_distinct_occurrences_on_one_line(self):
        self.file.write_text("call .venv-sample/bin/python $REF/.venv-sample/bin/python")
        previous = self.receipt(self.file, ((1, self.name, 2),))
        self.assertEqual([item["base_row"] for item in self.scan(previous=previous)["lines"][0]["occurrences"]],
                         [17, None])
        self.file.write_text("call $REF/.venv-sample/bin/python .venv-sample/bin/python")
        with self.assertRaisesRegex(ValueError, "changed"):
            self.scan(previous=previous)

    def test_direct_component_type_only_never_follow_even_dangling_links(self):
        env = self.root / self.name
        target = self.parent / "private-target"
        target.mkdir()
        (target / "private-record").write_text("never read")
        cases = [("symlink", lambda: env.symlink_to(target)),
                 ("symlink", lambda: env.symlink_to(target / "absent")),
                 ("symlink", lambda: env.symlink_to(env)),
                 ("regular", lambda: env.write_text("private-record")),
                 ("other", lambda: os.mkfifo(env))]
        for kind, create in cases:
            with self.subTest(kind=kind):
                create()
                opened = []
                real_open = os.open

                def observe(name, flags, *args, **kwargs):
                    self.assertTrue(flags & os.O_NOFOLLOW)
                    self.assertFalse(flags & (os.O_CREAT | os.O_WRONLY | os.O_RDWR | os.O_TRUNC))
                    if not flags & os.O_DIRECTORY:
                        opened.append(name)
                    return real_open(name, flags, *args, **kwargs)

                with (patch.object(os, "open", side_effect=observe),
                      patch.object(os, "lstat", wraps=os.lstat) as metadata,
                      patch.object(os, "scandir", side_effect=AssertionError),
                      patch.object(os, "listdir", side_effect=AssertionError),
                      patch.object(os, "readlink", side_effect=AssertionError),
                      patch.object(Path, "resolve", side_effect=AssertionError)):
                    report = self.scan()
                self.assertEqual(opened, [self.file.name])
                metadata.assert_called_once()
                self.assertEqual(metadata.call_args.args, (self.name,))
                self.assertIsInstance(metadata.call_args.kwargs["dir_fd"], int)
                self.assertEqual(report["root_entry"], kind)
                self.assertEqual(report["lines"][0]["occurrences"][0]["base_row"], 17)
                self.assertNotIn("private", json.dumps(report))
                env.unlink()

    def test_drift_of_count_candidate_context_form_or_line_rejected_before_metadata(self):
        for changed in (self.text.replace("invoke '.venv-sample'", ""),
                        self.text.replace("invoke ", "invoke .venv-other "),
                        self.text.replace("invoke ", "invoke .venv-sample "),
                        self.text.replace("invoke ", "# "),
                        self.text.replace("'.venv-sample'", "$ROOT/.venv-sample"),
                        self.text.replace("'.venv-sample'", "../.venv-sample"),
                        self.text.replace("'.venv-sample'", self.base + "/.venv-sample"),
                        self.text.replace("python3", "activate"),
                        self.text.replace("python", "anything"),
                        self.text.replace("task:", "task:\n"),
                        self.text.replace("invoke", "\x00")):
            self.file.write_text(changed)
            with self.subTest(changed=changed), patch.object(os, "lstat", side_effect=AssertionError):
                with self.assertRaisesRegex(ValueError, "changed"):
                    self.scan()

    def test_reject_bad_scope_path_rows_and_receipts_before_reading(self):
        first, second = self.previous
        invalid = [dict(base=name) for name in ("", "/", "/./site", "/../site", "/x//site",
                                               "/x/", "/x\x00", "relative", "~", "/$NAME", None)]
        invalid += [dict(entry=name) for name in ("README.md", "scripts/launch.sh", "../launch.sh",
                                                  ".env", "secrets.sh", "train.py", "/Makefile")]
        invalid += [dict(root=path) for path in (Path("."), Path("/"), self.root / "..", self.root / ".ssh")]
        invalid += [dict(allowed_rows=rows) for rows in (
            {}, {True: self.rows[17]}, {17: self.rows[17], 39: self.rows[17]},
            {17: "/x/.env"}, {17: "/x/../" + self.name}, {17: "/x/" + self.name + "/child"})]
        invalid += [dict(previous=prior) for prior in (
            [], [first, first], [second] * 33, [{**first, "line": True}],
            [{**first, "line": 0}], [{**first, "occurrences": []}],
            [{**first, "candidate": "other"}], [first, {**second, "candidate": ".venv-other"}],
            [{**first, "private": "value"}], [{**first, "occurrences": [dict(second["occurrences"][0],
                                                                          literal_row=17)]}],
            [{**first, "occurrences": [dict(second["occurrences"][0], form="absolute_match")]}])]
        with patch.object(check.refs, "_open", side_effect=AssertionError):
            for params in invalid:
                with self.subTest(params=params), self.assertRaises(ValueError):
                    self.scan(**params)

    def test_refuses_linked_parent_linked_source_special_or_changed_files(self):
        alias = self.parent / "alias"
        alias.symlink_to(self.root, target_is_directory=True)
        with self.assertRaisesRegex(ValueError, "unsafe"):
            self.scan(root=alias)
        original = self.parent / "private"
        self.file.rename(original)
        for create in (lambda: self.file.symlink_to(original),
                       lambda: os.link(original, self.file),
                       lambda: os.mkfifo(self.file),
                       lambda: self.file.write_bytes(b"x" * (check.refs._MAX_FILE + 1))):
            create()
            with self.assertRaisesRegex(ValueError, "unsafe") as caught:
                self.scan()
            self.assertNotIn(str(self.parent), str(caught.exception))
            self.file.unlink()
        original.rename(self.file)
        with patch.object(os, "lstat", side_effect=PermissionError("private value")):
            with self.assertRaisesRegex(ValueError, "unsafe") as caught:
                self.scan()
        self.assertNotIn("private", str(caught.exception))


if __name__ == "__main__":
    unittest.main()
