"""`make rust-test` uses nextest when it is installed and `cargo test` when it is not.

CI always installs nextest, so only this covers the fallback.
"""

import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]


class RustRunnerTests(unittest.TestCase):
    def make(self, *args, nextest):
        with tempfile.TemporaryDirectory() as folder:
            tools = [*(["cargo-nextest"] if nextest else [])]
            for tool in tools:
                (Path(folder) / tool).write_text("#!/bin/sh\n")
                (Path(folder) / tool).chmod(0o755)
            make = shutil.which("make")
            env = {"PATH": f"{folder}:/usr/bin:/bin", "HOME": os.environ["HOME"]}
            return subprocess.run(
                [make, "--no-print-directory", *args], cwd=ROOT, env=env, check=True, capture_output=True, text=True
            ).stdout

    def test_both_targets_use_nextest_when_it_is_installed(self):
        for target in ("rust-test", "rust-portable-test"):
            with self.subTest(target):
                self.assertIn("\ncargo nextest run --workspace", "\n" + self.make("-n", target, nextest=True))
        self.assertEqual(self.make("nextest-hint", nextest=True), "")

    def test_both_targets_fall_back_to_cargo_test(self):
        for target in ("rust-test", "rust-portable-test"):
            with self.subTest(target):
                self.assertIn("\ncargo test --workspace", "\n" + self.make("-n", target, nextest=False))
        self.assertIn("brew install cargo-nextest", self.make("nextest-hint", nextest=False))


if __name__ == "__main__":
    unittest.main()
