"""Fixtures give each layout rule an input it rejects and a near miss it accepts."""
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

from suite_layout import RUNNERS, Listing, Runner, check, glob_regex, listing_errors, repository_files


class SuiteLayoutTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        configs: dict[str, list[str]] = {"Makefile": ["test-fill:"]}
        for runner in RUNNERS:
            configs.setdefault(runner.config, []).extend(text for text, _ in runner.patterns)
        for config, lines in configs.items():
            self.put(config, "\n".join(lines))

    def put(self, path, source=""):
        file = self.root / path
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(source)

    def errors(self, *paths):
        for path in paths:
            if not (self.root / path).exists():
                self.put(path)
        return check(self.root, list(paths))

    def test_a_file_each_runner_collects_passes(self):
        self.assertEqual(self.errors(
            "src/app/a.test.tsx",
            "packages/core/src/deep/b.test.ts",
            "tests/config.test.ts",
            "tests/e2e/page.spec.ts",
            "docs-site/tests/pages.test.ts",
            "apps/mobile/test/data/c.test.tsx",
            "apps/mobile/test/metro.test.mjs",
            "scripts/agent-hooks/test_hooks.py",
            "scripts/mobile/release-check-test.sh",
        ), [])

    def test_a_file_no_runner_collects_fails(self):
        for path in (
            "src/app/a.spec.ts",
            "tests/e2e/page.test.ts",
            "packages/core/b.test.ts",
            "apps/mobile/src/hosts/d.test.tsx",
            "scripts/test-new.py",
            "scripts/mobile/fixtures/other.test.mjs",
        ):
            with self.subTest(path):
                self.assertEqual(self.errors(path), [
                    f"{path}: no runner collects this test file; move it under one that does (tests/README.md)"
                ])

    def test_two_runners_for_one_file_fail(self):
        errors = check(self.root, ["src/a.test.ts"], (*RUNNERS, RUNNERS[0]))
        self.assertEqual(errors, ["src/a.test.ts: collected by vitest and vitest; one runner owns a test file"])

    def test_a_config_that_drops_a_pattern_fails(self):
        self.put("playwright.config.ts", 'testDir: "./e2e"')
        self.assertEqual(self.errors(), [
            'playwright.config.ts: no longer contains testDir: "./tests/e2e"; '
            "update playwright in scripts/architecture/suite_layout.py"
        ])

    def test_names_that_record_history_fail(self):
        for path, owner in (
            ("src/app/foo-regressions.test.ts", "foo"),
            ("src/app/rule-dialog-edges.test.tsx", "rule-dialog"),
            ("crates/x/tests/pair_regressions.rs", "pair"),
            ("tests/regression.test.ts", "the feature"),
        ):
            with self.subTest(path):
                self.assertEqual(self.errors(path), [
                    f"{path}: named for how the cases were found; put them in the test file for {owner}"
                ])

    def test_names_that_only_resemble_history_pass(self):
        self.assertEqual(self.errors(
            "src/app/use-edge-swipe.test.ts",
            "src/app/snap-edges.ts",
            "src/app/snap-edges.test.ts",
            "scripts/architecture/crate-edges.json",
            "scripts/architecture/test_crate_edges.py",
            "crates/x/src/edges.rs",
        ), [])

    def test_phone_test_names_are_unique(self):
        self.assertEqual(
            self.errors("apps/mobile/test/app/client.test.tsx", "apps/mobile/test/client.test.tsx"),
            [
                "apps/mobile/test/app/client.test.tsx and apps/mobile/test/client.test.tsx: "
                "phone test files share a name; name each for what it covers"
            ],
        )
        self.assertEqual(self.errors("src/a/index.test.ts", "src/b/index.test.ts"), [])

    def test_ignore_reasons_say_how_the_test_runs(self):
        path = "crates/x/src/lib.rs"
        unclear = "#[ignore] does not say how the test runs; name its make target or say it is run by hand"
        for attribute, error in (
            ("#[ignore]", unclear),
            ('#[ignore = "requires lane c\'s codec"]', unclear),
            ('#[cfg_attr(target_os = "linux", ignore = "flaky")]', unclear),
            ('#[cfg_attr(\n    target_os = "linux",\n    ignore = "flaky"\n)]', unclear),
            ('#[ignore = "run with `make gone`"]', "#[ignore] names make gone, which the Makefile does not have"),
            ('#[ignore = "writes 1 GB; run with `make test-fill`"]', None),
            ('#[ignore = "reads \\"live\\" counters; run by hand"]', None),
            ("// #[ignore] is not an attribute here", None),
        ):
            with self.subTest(attribute):
                self.put(path, f"mod a;\n\n    #[test]\n    {attribute}\n    fn case() {{}}\n")
                self.assertEqual(self.errors(path), [f"{path}:4: {error}"] if error else [])

    def test_vendored_tests_are_left_alone(self):
        self.assertEqual(self.errors("vendor/pkg/a.test.ts"), [])


class ListingTests(unittest.TestCase):
    """Stand-in runners print a fixed listing."""

    def errors(self, *listings, paths=("e2e/a.spec.ts", "e2e/b.spec.ts")):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder).resolve()
            commands = tuple(
                Listing(("printf", "%s\\n", *(line.replace("ROOT", str(root)) for line in lines)), base="e2e")
                for lines in listings
            )
            runner = Runner("pw", "pw.config.ts", (("", "e2e/*.spec.ts"),), listings=commands)
            return listing_errors(root, list(paths), (runner,))

    def test_listings_that_cover_every_file_between_them_pass(self):
        self.assertEqual(self.errors(["  [webkit] › a.spec.ts:55:5 › a case"], ["ROOT/e2e/b.spec.ts"]), [])

    def test_a_file_the_config_leaves_out_fails(self):
        self.assertEqual(self.errors(["a.spec.ts:1:1"]), ["e2e/b.spec.ts: pw.config.ts keeps pw from running it"])

    def test_a_file_named_only_in_a_test_title_fails(self):
        self.assertEqual(self.errors(["  [webkit] › a.spec.ts:9:1 › pages › b.spec.ts:1:1 handles a missing reply"]), [
            "e2e/b.spec.ts: pw.config.ts keeps pw from running it"
        ])

    def test_a_file_only_the_runner_knows_fails(self):
        self.assertEqual(self.errors(["a.spec.ts", "b.spec.ts", "deep/c.spec.ts"]), [
            "e2e/deep/c.spec.ts: pw runs it, but scripts/architecture/suite_layout.py does not expect it to"
        ])


class GlobTests(unittest.TestCase):
    def test_a_single_star_stays_in_its_folder(self):
        self.assertTrue(glob_regex("a/*.ts").match("a/b.ts"))
        self.assertFalse(glob_regex("a/*.ts").match("a/b/c.ts"))
        self.assertFalse(glob_regex("a/*.ts").match("a/b.tsx"))


class RepositoryFilesTests(unittest.TestCase):
    def test_untracked_files_count_and_ignored_ones_do_not(self):
        # A git hook exports GIT_DIR, which would point these commands at this repository.
        outside_hook = {name: value for name, value in os.environ.items() if not name.startswith("GIT_")}
        with patch.dict(os.environ, outside_hook, clear=True), tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            subprocess.run(["git", "init", "-q"], cwd=root, check=True)
            (root / ".gitignore").write_text("out/\n")
            (root / "out").mkdir()
            (root / "out/a.test.ts").write_text("")
            (root / "b.test.ts").write_text("")
            self.assertEqual(repository_files(root), [".gitignore", "b.test.ts"])
