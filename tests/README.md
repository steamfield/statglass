# Tests

Where each test lives, what runs it, and how to run one. The rules for writing them are in
`.claude/rules/testing.md` and the area rules it links.

| What it covers | Files | Runner | Run one | CI job |
| --- | --- | --- | --- | --- |
| Shared core: transport contract, mock, formatters, widget models | `packages/*/src/**/*.test.ts` beside the module | Vitest | `bun run test -- packages/core/src/format` | frontend |
| Desktop React: components, hooks, routes | `src/**/*.test.ts(x)` beside the source | Vitest | `bun run test -- src/app/routes/dashboard/hosts` | frontend |
| Desktop screens and flows in a browser | `tests/e2e/*.spec.ts` | Playwright | `bunx playwright test disk-space --project=webkit` | e2e |
| Frontend performance budgets | `tests/e2e/perf-gate.spec.ts` | Playwright | `make e2e-perf` | none, pre-push |
| iPhone app | `apps/mobile/test/<feature>/*.test.ts(x)` | jest-expo | `bun run --cwd apps/mobile test -- test/hosts` | mobile |
| Rust units | `#[cfg(test)]` beside the code | nextest, or `cargo test` | `cargo test -p statglass-store rollup` | linux |
| Rust crate behavior | `crates/<crate>/tests/*.rs` | nextest, or `cargo test` | `cargo test -p statglass-engine --test engine_history` | linux |
| Agent and SSH against real containers | `crates/*/tests/docker_*.rs`, ignored by default | `scripts/ssh-docker/run.sh` | `make ssh-docker-test` | none |
| Repository scripts and policies | `scripts/**/test_*.py` | unittest | `make architecture-test verification-test` | frontend, linux |
| Docs site | `docs-site/src/`, `docs-site/tests/` | Vitest | `make -C docs-site test` | none, by hand |

`make test-layout` checks this map: every test file has exactly one runner that lists it, no file is
named for how its cases were found (`-regressions`, `-edges`), phone test files have unique names, and
every `#[ignore]` names a make target or says it is run by hand.

## Which one to write

Pick the cheapest one where the behavior can break.

- A rule about data (a parser, a formatter, chart geometry) goes beside its module in `packages/core`
  or its crate. The screens that use it get one case per path, not the rule's whole table.
- What a person sees or does in one screen goes in a component test with `renderWithProviders` or, on
  the phone, `test/render.tsx`.
- Layout, scrolling, focus order, contrast and journeys across routes need a browser.
- A rule that Rust and TypeScript both apply reads one table in `tests/fixtures/`
  (`alert-destinations.json`, `live-protocol.json`).

Extend the feature's test file before adding a second one.

## Shared helpers

| Helper | For |
| --- | --- |
| `tests/test-utils.tsx` | `renderWithProviders`: the stores, QueryClient and mock transport a desktop component needs |
| `tests/live-frames.ts` | Typed live messages, and `tickingTransport` to push one tick at a time |
| `tests/poll-clock.ts` | `installPollClock`: fake intervals for polling hooks |
| `tests/e2e/helpers/shot.ts` | `shot`: a review picture when `E2E_SCREENS=1`, and a wait for the charts in every run |
| `apps/mobile/test/helpers/test-clock.ts` | `installTestClock`: the phone suite's clock |
| `crates/*/src/test_support.rs` | Hosts with every optional fact absent, `eventually` |

## Clocks

The mock transport reads `Date.now()` when it is called, so it follows a test's fake clock. Stay on one
clock for the whole test: going back to real timers halfway moves the mock back in time. In Rust, use
`#[tokio::test(start_paused = true)]` for a wait that is a contract and assert how long it took.
