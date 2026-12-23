"""Run `scripts/mobile/expo-drift.sh --if-changed` in a disposable repository.

`bunx` is a stand-in that records its arguments, so nothing asks Expo's servers.
"""

import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = "scripts/mobile/expo-drift.sh"
CHECKS = ["expo install --check", "expo-doctor@1.21.8"]


def ci_inputs() -> list[str]:
    """The paths that make the drift job blocking in CI."""
    workflow = (ROOT / ".github/workflows/ci.yml").read_text()
    block = re.search(r"^ +mobile_deps:\n((?: +- '.+'\n)+)", workflow, re.MULTILINE)
    assert block, "ci.yml has no mobile_deps filter"
    return re.findall(r"- '(.+)'", block[1])


def script_inputs() -> list[str]:
    """The paths the script compares with origin/main, from the repository root."""
    block = re.search(r"^inputs=\((.+?)\)$", (ROOT / SCRIPT).read_text(), re.MULTILINE | re.DOTALL)
    assert block, "expo-drift.sh has no inputs list"
    return [os.path.normpath(f"apps/mobile/{path}") for path in block[1].split()]


class ExpoDriftTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix="statglass drift ")
        self.addCleanup(temp.cleanup)
        self.repo = Path(temp.name) / "repo"
        self.calls = Path(temp.name) / "calls"
        bin_dir = Path(temp.name) / "bin"
        bin_dir.mkdir()
        (bin_dir / "bunx").write_text('#!/bin/sh\necho "$@" >> "$CALLS"\n')
        (bin_dir / "bunx").chmod(0o755)
        base = {name: value for name, value in os.environ.items() if not name.startswith("GIT_")}
        self.env = {**base, "PATH": f"{bin_dir}:{base['PATH']}", "CALLS": str(self.calls)}
        for path in [*ci_inputs(), "apps/mobile/src/app/index.tsx"]:
            file = self.repo / path
            file.parent.mkdir(parents=True, exist_ok=True)
            file.write_text("before\n")
        shutil.copy(ROOT / SCRIPT, self.repo / SCRIPT)
        self.git("init", "-q", "-b", "main")
        self.git("add", ".")
        self.git("-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-qm", "chore: start")
        self.git("update-ref", "refs/remotes/origin/main", "HEAD")

    def git(self, *args):
        subprocess.run(["git", "-c", "core.hooksPath=/dev/null", *args], cwd=self.repo, env=self.env, check=True)

    def checks_run(self, *args):
        self.calls.write_text("")
        subprocess.run(
            ["bash", str(self.repo / SCRIPT), *args], env=self.env, check=True, stdout=subprocess.DEVNULL
        )
        return self.calls.read_text().splitlines()

    def test_ci_and_the_script_watch_the_same_paths(self):
        self.assertEqual(sorted(ci_inputs()), sorted(script_inputs()))

    def test_a_change_expo_does_not_read_skips_both_checks(self):
        (self.repo / "apps/mobile/src/app/index.tsx").write_text("after\n")
        self.assertEqual(self.checks_run("--if-changed"), [])

    def test_each_path_that_blocks_in_ci_runs_both_checks(self):
        for path in ci_inputs():
            with self.subTest(path):
                with (self.repo / path).open("a") as file:
                    file.write("# after\n")
                self.assertEqual(self.checks_run("--if-changed"), CHECKS)
                self.git("checkout", "-q", "--", path)

    def test_without_the_flag_both_checks_always_run(self):
        self.assertEqual(self.checks_run(), CHECKS)


if __name__ == "__main__":
    unittest.main()
