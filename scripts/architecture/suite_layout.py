#!/usr/bin/env python3
"""Check that every test file runs, is named for what it covers, and says how to run it.

A test file no runner collects looks exactly like one that passes, so the patterns
below name every runner. Each pattern must still appear in the config that collects
it, and a runner that can list its files must list exactly the ones the patterns match,
which keeps this table and the real configs from drifting apart. Cargo finds its own
test targets, so Rust files are checked for their name and `#[ignore]` reasons only.
"""
from __future__ import annotations

import argparse
from dataclasses import dataclass
import os
from pathlib import Path, PurePosixPath
import re
import subprocess
import sys

TEST_FILE = re.compile(
    r"(.+\.(test|spec)\.[cm]?[jt]sx?|test[_-].+\.(py|sh)|.+[_-]test\.(py|sh))$"
)
HISTORY_NAME = re.compile(r"^(?:(?P<subject>.+)_)?(?:regressions?|edges?)$")
IGNORE = re.compile(
    r"""^[ \t]*\#\[\s*(?:cfg_attr\((?:"[^"]*"|[^"\]])*?,\s*)?   # rustfmt may break a cfg_attr over lines
    ignore(?:\s*=\s*"(?P<reason>(?:[^"\\]|\\.)*)")?\s*,?\s*\)?\s*\]""",
    re.MULTILINE | re.VERBOSE,
)
MAKE_TARGET = re.compile(r"\bmake ([a-z][a-z0-9-]*)")
# A file on its own line, or `[project] › file:line:column › title`. Never one named in a title.
LISTED_FILE = re.compile(r"^\s*(?:\[[^\]\n]+\] › )?([^\s\"›]+\.(?:test|spec)\.[cm]?[jt]sx?)(?=:\d+:\d+(?: |$)|\s*$)", re.MULTILINE)
VENDOR = "vendor/"


@dataclass(frozen=True)
class Listing:
    """A command that prints the test files a runner collects."""
    command: tuple[str, ...]
    # The folder the command runs in, and the one its relative paths start from.
    cwd: str = "."
    base: str = "."
    env: tuple[tuple[str, str], ...] = ()


def playwright_listing(performance: str) -> Listing:
    return Listing(
        ("bunx", "playwright", "test", "--list"),
        base="tests/e2e",
        env=(("PLAYWRIGHT_PERFORMANCE", performance), ("PLAYWRIGHT_REUSE_SERVER", "0")),
    )


@dataclass(frozen=True)
class Runner:
    name: str
    config: str
    # (text the config must contain, glob it collects from the repository root)
    patterns: tuple[tuple[str, str], ...]
    excludes: tuple[str, ...] = ()
    # A file counts as collected when any of these lists it.
    listings: tuple[Listing, ...] = ()


def unittest_dir(folder: str) -> Runner:
    text = f"discover -s {folder} -p 'test_*.py'"
    return Runner(f"unittest {folder}", "Makefile", ((text, f"{folder}/test_*.py"),))


RUNNERS = (
    Runner(
        "vitest",
        "vitest.config.ts",
        tuple(
            (f'"{glob}"', glob)
            for glob in (
                "src/**/*.test.{ts,tsx}",
                "packages/*/src/**/*.test.{ts,tsx}",
                "tests/**/*.test.{ts,tsx}",
            )
        ),
        excludes=("tests/e2e/**",),
        listings=(Listing(("bunx", "vitest", "list", "--filesOnly")),),
    ),
    Runner(
        "playwright",
        "playwright.config.ts",
        (('testDir: "./tests/e2e"', "tests/e2e/**/*.spec.ts"),),
        listings=(playwright_listing("0"), playwright_listing("1")),
    ),
    Runner(
        "docs-site vitest",
        "docs-site/vitest.config.ts",
        (
            ('"src/**/*.test.{ts,tsx}"', "docs-site/src/**/*.test.{ts,tsx}"),
            ('"tests/**/*.test.ts"', "docs-site/tests/**/*.test.ts"),
        ),
    ),
    Runner(
        "jest",
        "apps/mobile/jest.config.cjs",
        (('"<rootDir>/test/**/*.test.{ts,tsx}"', "apps/mobile/test/**/*.test.{ts,tsx}"),),
        listings=(Listing(("node", "../../node_modules/.bin/jest", "--listTests"), cwd="apps/mobile"),),
    ),
    Runner(
        "node --test",
        "scripts/mobile/check.sh",
        tuple(
            (glob, glob)
            for glob in ("apps/mobile/test/*.test.mjs", "scripts/mobile/fixtures/single-react.test.mjs")
        ),
    ),
    *(
        unittest_dir(f"scripts/{folder}")
        for folder in ("agent-config", "agent-hooks", "architecture", "ssh-docker", "verification")
    ),
    *(
        Runner(PurePosixPath(script).name, config, ((script, script),))
        for script, config in (
            ("scripts/test-release-manifest.py", "scripts/release.sh"),
            ("scripts/test-rename-statglass.py", "Makefile"),
            ("scripts/mobile/release-check-test.sh", "Makefile"),
        )
    ),
)


def glob_regex(glob: str) -> re.Pattern[str]:
    """`**/` spans folders, `*` stays in one, `{a,b}` picks one."""
    out = []
    for token in re.findall(r"\*\*/|\*\*|\*|\{[^}]*\}|[^*{]+", glob):
        if token == "**/":
            out.append(r"(?:[^/]+/)*")
        elif token == "**":
            out.append(".*")
        elif token == "*":
            out.append("[^/]*")
        elif token.startswith("{"):
            out.append("(?:" + "|".join(map(re.escape, token[1:-1].split(","))) + ")")
        else:
            out.append(re.escape(token))
    return re.compile("".join(out) + r"\Z")


def collects(runner: Runner, path: str) -> bool:
    return any(glob_regex(glob).match(path) for _, glob in runner.patterns) and not any(
        glob_regex(glob).match(path) for glob in runner.excludes
    )


def drift_errors(root: Path, runners: tuple[Runner, ...]) -> list[str]:
    errors = []
    for runner in runners:
        config = root / runner.config
        text = config.read_text() if config.is_file() else ""
        errors += [
            f"{runner.config}: no longer contains {needle}; update {runner.name} in scripts/architecture/suite_layout.py"
            for needle, _ in runner.patterns
            if needle not in text
        ]
    return errors


def collection_errors(paths: list[str], runners: tuple[Runner, ...]) -> list[str]:
    errors = []
    for path in paths:
        if not TEST_FILE.match(PurePosixPath(path).name):
            continue
        names = [runner.name for runner in runners if collects(runner, path)]
        if not names:
            errors.append(f"{path}: no runner collects this test file; move it under one that does (tests/README.md)")
        elif len(names) > 1:
            errors.append(f"{path}: collected by {' and '.join(names)}; one runner owns a test file")
    return errors


def listed_files(root: Path, listing: Listing) -> set[str]:
    output = subprocess.run(
        listing.command,
        cwd=root / listing.cwd,
        env={**os.environ, **dict(listing.env)},
        check=True,
        stdout=subprocess.PIPE,
        text=True,
    ).stdout
    # Joining an absolute path replaces the base, so both kinds of output work.
    files = {(root / listing.base / file).resolve() for file in LISTED_FILE.findall(output)}
    return {file.relative_to(root).as_posix() for file in files}


def listing_errors(root: Path, paths: list[str], runners: tuple[Runner, ...] = RUNNERS) -> list[str]:
    errors = []
    for runner in runners:
        if not runner.listings:
            continue
        expected = {path for path in paths if collects(runner, path)}
        listed = set().union(*(listed_files(root, listing) for listing in runner.listings))
        errors += [f"{path}: {runner.config} keeps {runner.name} from running it" for path in sorted(expected - listed)]
        errors += [
            f"{path}: {runner.name} runs it, but scripts/architecture/suite_layout.py does not expect it to"
            for path in sorted(listed - expected)
        ]
    return errors


def is_test_path(path: str) -> bool:
    name = PurePosixPath(path)
    return bool(TEST_FILE.match(name.name)) or (
        name.suffix == ".rs" and ("tests" in name.parts or name.stem.endswith("tests"))
    )


def name_errors(paths: list[str]) -> list[str]:
    def subject(name: PurePosixPath) -> tuple[str, str]:
        stem = re.sub(r"^test[-_]", "", name.name.split(".")[0])
        return str(name.parent), stem.replace("-", "_")

    tests = [PurePosixPath(path) for path in paths if is_test_path(path)]
    products = {subject(PurePosixPath(path)) for path in paths if not is_test_path(path)}
    errors = []
    for name in tests:
        match = HISTORY_NAME.match(subject(name)[1])
        # `snap-edges.test.ts` beside `snap-edges.ts` is named for its module.
        if match and subject(name) not in products:
            owner = (match["subject"] or "the feature").replace("_", "-")
            errors.append(f"{name}: named for how the cases were found; put them in the test file for {owner}")
    return errors


def phone_name_errors(paths: list[str]) -> list[str]:
    seen: dict[str, list[str]] = {}
    for path in paths:
        if path.startswith("apps/mobile/") and TEST_FILE.match(PurePosixPath(path).name):
            seen.setdefault(PurePosixPath(path).name, []).append(path)
    return [
        f"{' and '.join(same)}: phone test files share a name; name each for what it covers"
        for same in seen.values()
        if len(same) > 1
    ]


def ignore_errors(root: Path, paths: list[str]) -> list[str]:
    makefile = root / "Makefile"
    targets = set(re.findall(r"^([a-z][a-z0-9-]*):", makefile.read_text(), re.MULTILINE)) if makefile.is_file() else set()
    errors = []
    for path in paths:
        if not path.endswith(".rs"):
            continue
        source = (root / path).read_text()
        for attribute in IGNORE.finditer(source):
            where = f"{path}:{source.count(chr(10), 0, attribute.start()) + 1}"
            reason = attribute["reason"] or ""
            named = MAKE_TARGET.findall(reason)
            missing = [target for target in named if target not in targets]
            if missing:
                errors.append(f"{where}: #[ignore] names make {missing[0]}, which the Makefile does not have")
            elif not named and "by hand" not in reason:
                errors.append(f"{where}: #[ignore] does not say how the test runs; name its make target or say it is run by hand")
    return errors


def check(root: Path, paths: list[str], runners: tuple[Runner, ...] = RUNNERS) -> list[str]:
    paths = sorted(path for path in paths if not path.startswith(VENDOR))
    return [
        *drift_errors(root, runners),
        *collection_errors(paths, runners),
        *name_errors(paths),
        *phone_name_errors(paths),
        *ignore_errors(root, paths),
    ]


def repository_files(root: Path) -> list[str]:
    """Tracked files plus new ones, so a stray test fails before it is committed."""
    command = ["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard"]
    output = subprocess.run(command, cwd=root, check=True, capture_output=True, text=True).stdout
    return [path for path in sorted(set(output.split("\0"))) if path and (root / path).is_file()]


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=Path(__file__).resolve().parents[2])
    root = parser.parse_args().root.resolve()
    try:
        paths = repository_files(root)
        errors = [*check(root, paths), *listing_errors(root, paths)]
    except (OSError, subprocess.CalledProcessError) as error:
        print(error, file=sys.stderr)
        return 1
    for error in errors:
        print(error, file=sys.stderr)
    print(f"Checked {sum(map(is_test_path, paths))} test files against {len(RUNNERS)} runners.")
    return bool(errors)


if __name__ == "__main__":
    sys.exit(main())
