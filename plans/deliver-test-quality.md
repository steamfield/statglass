# Plan: Test quality, reliability and speed

Skill: deliver. Profile: deliver. On resume, re-read shared/lane-dag.md before anything else.
plan_graph: /Users/riley/.claude/plugins/cache/claude-essentials/ce/6.3.2/shared/scripts/plan_graph.py
Started: 2026-12-23. Timebox: none. Landing branch: deliver/test-quality.
Gate: `make check mobile-check && bun run test:e2e` (about 480s). Filtered tests: per lane, in each brief. Typecheck: `bun run typecheck` (desktop and core), `bun run --cwd apps/mobile typecheck` (phone), `cargo clippy -p <crate> --all-targets -- -D warnings` (Rust).
Runner: plain commands.
Worktree setup: `bun install --frozen-lockfile && mkdir -p dist`.
Suppressions: it.skip, test.skip, describe.skip, test.fixme, #[ignore, biome-ignore
Manifests: apps/mobile/package.json, Cargo.lock

## Spec

Bring the test suites of the iPhone app, the Mac app and the Rust crates they share to the standard
`ce:writing-tests` sets, and make them faster and more reliable, the way the recent work in the decks,
openstudio and openchart repositories did. The readers are the maintainer and the agents who run these
suites before every push.

Baseline on 2026-12-23, M-series Mac under load, main at `21f2fa60`:

| Suite | Tests | Wall time | Problem |
| --- | --- | --- | --- |
| Vitest | 3,325 | 75.5 s | One file takes 23 s on real 1 s polls |
| jest-expo, default workers | 958 | 63 s | 3 failed at the 5 s limit; the same tests pass in 16.5 s with 8 workers |
| `cargo test --workspace` | 2,365 | 103 s of test binaries, run one after another | cargo-nextest runs the same tests in 28 to 34 s |
| Playwright shard 1/3, WebKit | 105 | 57 s on the dev server | 36 s on a production build |
| CI, `linux` job | | 1,173 s | An 8.7 GB cache takes 315 s to restore |
| CI, Playwright | | | `retries: 2` hid 65 retried instances of 44 tests in 22 runs |

In scope:

- Flakes fixed at the cause: 39 of the 65 retried instances are one WebKit stall just after an overlay opens,
  never seen with reduced motion on. The other races are named per test in the lane briefs.
- Tests that cannot fail, or that take their expected value from the product, made able to fail.
- Tests that wait on real time moved to a controlled clock.
- Duplicates, sidecar files and oversized files folded or split.
- Runner and CI changes: nextest, a production build for browser tests, no retries, a split Linux job, a worker
  cap for jest, a Node version without the worker crash, Expo's publish-dependent checks out of the blocking job.
- A written map of where each kind of test lives, with a check that enforces the parts a script can check.

Out of scope: new product behavior, new product features' tests, macOS runners in CI (D-118, D-131), perf budget
changes, the process-wide `READERS` cap in `statglass-store` (nextest removes the queueing it causes),
replacing every hand-written promise gate with one helper, and pushing.

Assumptions, which the maintainer can override:

- "thrips" in the request means the iPhone app.
- cargo-nextest is used when it is installed and `cargo test` when it is not, as `make deny` treats cargo-deny. Nothing is
  installed on the maintainer's Mac except Node 24.24.0 through mise, because `.node-version` moves to it.
- The ten-host update offer is 1,282 bytes and an ignored test expects under 1,200. No code enforces 1,200, and
  the RFC says "about 1 KB". The test comes back without the size line; `handover_bundle_fits_ten_hosts_in_a_qr`
  keeps the limit for the plain bundle. The number goes to the maintainer in the report.

Unproven until a push: the WebKit stall only ever happened on GitHub's runners, so local runs cannot show it is
gone. After the merge is approved and pushed, the `webkit` CI jobs have to pass on repeated runs. The report says so.

Error model: a test fails on its first attempt or not at all, since nothing retries. A failing browser test leaves
a trace and a screenshot. A missing optional tool (nextest) prints one line saying what runs instead. A check
script names the file and the rule it broke, and exits 1.

Rules for every lane:

- No raised timeouts, sleeps, retries, skips or weaker assertions. A flaky or slow test gets its cause fixed.
- Each changed or new test is seen failing once under a product break, and the break is restored. The report names the break.
- Before deleting a test as a duplicate, break the product where the deleted test looks and see the surviving test fail.
- A finding that turns out wrong against the code is reported, not forced.
- Product files change only where a brief names them.

Audit reports with file and line for every finding, read by lanes, in
`/private/tmp/claude-501/-Users-riley-Projects-statglass/43a2c5d4-a327-4774-8e33-f31cb0c78b83/scratchpad/audits/`:
`Root-cause-retried-Playwright-tests.md` (E), `Audit-desktop-Vitest-suite.md` (D), `Audit-mobile-jest-suite.md` (M),
`Audit-core-package-Vitest-tests.md` (C), `Audit-Rust-tests.md` (R). `D4` below means finding 4 in D.

## Contracts (scaffold commit)

No shared product code changes. What lanes share is the runner setup from phase 1:

    .node-version                     24.24.0
    .config/nextest.toml              the few tests that need the machine to themselves
    Makefile                          CARGO_TEST picks nextest or cargo test; mobile-drift target
    .github/workflows/ci.yml          linux split into three jobs; browser shards on the production build; mobile-drift
    playwright.config.ts              functional projects on a production preview, *-dev projects on the dev server
    tests/e2e/dev-warnings.spec.ts    visits every route on the dev server and fails on a console error
    tests/e2e/helpers/shot.ts         shot(page, name): writes a review screenshot only with E2E_SCREENS=1
    tests/playwright-config.test.ts   which specs each project collects
    apps/mobile/jest.config.cjs       maxWorkers
    scripts/mobile/check.sh           deterministic checks only
    scripts/mobile/expo-drift.sh      expo install --check and expo-doctor; `make mobile-check` runs both scripts

Helpers used by one area belong to that area's lane:

    tests/poll-clock.ts                      fakes only setInterval and clearInterval; poll(n) runs n periods (lane 2/b)
    tests/live-frames.ts                     tickingTransport and expectIdleAcrossTicks (lane 2/b)
    apps/mobile/test/helpers/test-clock.ts   fake timers plus AppState, restored after each test (lane 2/c)
    tests/fixtures/remote-host-record.ts     one RemoteHostRecord builder (lane 3/a)
    tests/fixtures/alert-destinations.json   accepted and refused destinations, read by Vitest and Rust (lane 3/a)

## Phases

### Phase 1: the runners

Demo: `make rust-test`, `bun run --cwd apps/mobile test` and `bun run test:e2e` each pass once, with no retries.
Test cases:

- the default browser run collects functional specs in both engines on the production build, and the dev-only specs in both engines on the dev server
- no spec is collected by both a production and a dev project, and none by neither
- performance mode still collects only Chromium performance cases with motion on
- `make rust-test` runs nextest when it is on PATH, and otherwise says so and runs `cargo test`
- the browser jobs in ci.yml between them run every project the config defines
- the dev server prints no React warning on any dashboard route, the popover or onboarding
- a CI workflow lint (actionlint) passes and no job uses a macOS runner

| Lane | Size | Owns files | Reads | Tests | Model | Status | Branch | Done when |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| a | M | .node-version, .config/, Makefile, .github/workflows/ci.yml, playwright.config.ts, tests/playwright-config.test.ts, tests/e2e/, apps/mobile/jest.config.cjs, scripts/mobile/, scripts/verification/, .claude/commands/ | | | opus | pending | | the demo passes |

#### Lane a brief

Done inline in the landing checkout.

- Node: `.node-version` to 24.24.0. A jest worker died with SIGSEGV on 24.21.0 in a V8 garbage collection bug (nodejs/node#62393); the V8 backport is in 24.22.0.
- jest: `maxWorkers: "50%"`. Fifteen workers starved each other past the 5 s limit.
- Expo: `expo install --check` and `expo-doctor` move to `scripts/mobile/expo-drift.sh`. `make mobile-check` still runs both scripts, so the local rules stay true. On CI the drift check is its own job, which blocks only when the change touches `apps/mobile/package.json` or `bun.lock`: otherwise it fails because Expo published something, not because the repo changed.
- nextest: `CARGO_TEST` in the Makefile, used by `rust-test` and `rust-portable-test`. `.config/nextest.toml` runs the tests that measure time or CPU with nothing beside them, and ends a hung test after three minutes. No retries.
- CI: `linux` keeps the portable check, tests, architecture check and helper check, `linux-agent` builds the static agents and runs the musl pipe test, `store-fill` runs the fill test. `Swatinem/rust-cache` at the SHA release.yml pins replaces the target cache, one key per job. nextest comes from `taiki-e/install-action`, pinned by SHA, with the nextest version pinned.
- Playwright: projects `chromium` and `webkit` use `vite build --outDir target/e2e-dist` plus `vite preview`; `chromium-dev` and `webkit-dev` use the dev server for the specs that need it: `gallery` (a dev-only route), `tick-scroll` and `popover-render-counts` (fixture pages, and `Profiler` reports nothing in production React) and `dev-warnings` (Chromium only). `dev-warnings` replaces the React development warnings that the console checks in 15 specs lose on a production build. `remote-hosts:99` stops opening the gallery, which only took a picture.
- Ports: each server gets its own free port. `PLAYWRIGHT_PORT` fixes the preview's and `PLAYWRIGHT_DEV_PORT` the dev server's. `PLAYWRIGHT_REUSE_SERVER=1` points every project at the dev server you started on `PLAYWRIGHT_PORT`. Playwright starts both servers for any run; the build takes 1.7 s.
- `reducedMotion: "reduce"` everywhere but performance mode. `retries: 0`. On CI, `trace: "retain-on-failure"`.
- CI job names: the land command (`.claude/commands/statglass:land.md`) lists the required jobs and gets the new ones. main has no branch protection, so nothing else names them.
- Out of scope: spec files other than what the config change breaks.
- Mutations: move a dev-only spec out of the list and see the collection test fail; set `retries: 1` and see it fail.

### Phase 2: flakes and tests that cannot fail

Demo: each suite three times in a row under load with no failure; the disk space route file under 6 s.
Depends on: phase 1

| Lane | Size | Owns files | Reads | Tests | Model | Status | Branch | Done when |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| a | M | tests/e2e/ | audit E, playwright.config.ts | | opus | pending | | both engines pass three times |
| b | M | src/app/, tests/poll-clock.ts, tests/live-frames.ts, tests/fixtures/processes.ts, tests/test-utils.tsx | audit D | | opus | pending | | findings D1 to D15 and D17 to D23 and D26 to D28 closed |
| c | M | apps/mobile/test/, apps/mobile/src/hosts/host-loading.test.tsx, apps/mobile/jest.config.cjs | audit M | | opus | pending | | findings M1, M3, M4, M7 to M17 closed |
| d | M | crates/, src-tauri/src/handover/tests.rs, src-tauri/src/remote/agent_bundle.rs, src-tauri/src/bench.rs, .config/nextest.toml | audit R | | opus | pending | | findings R1 to R4, R6 to R11, R13, R27 to R29 closed |

#### Lane a brief

- Goal: every functional spec passes on the first attempt in both engines, and each asserts something only a browser can show.
- Behavior, from E: motion opt-outs (the performance-mode case at `timeline-investigation:109` and `popover-render-counts` set `no-preference`; drop the now redundant per-test `reduce` calls); every race in table B with the fix named there. `chooseTimelinePreset` already waits for the picker to get its focus back (phase 1): without that wait, `timeline-events` failed in three of three local runs on the production build.
- `disk-space.spec.ts:34` failed once in WebKit in a full local run: the map's tooltip ("Folder · click to open riley") stayed up for 5 s after the pointer moved to a table row. Find out whether the tooltip misses a leave event when the tiles are redrawn. That would be a product bug: report it with the evidence and don't work around it in the spec.
- Trims, from E: route every review screenshot through `shot()`; the theme-duplicated behavior flows run in one theme; `docker-containers:55` keeps its row-count and fifth-row checks once per size; the Vitest duplicates go once the surviving Vitest test is seen failing under the matching break; journeys split at `timeline-settings-onboarding:72`, `settings-pairing:45` and `remote-hosts:63` (its Settings and gallery visits only took pictures); fixed dates at `timeline-heatmap:27` and `timeline-long-range:29`; `shell-screens:198` steps an installed clock.
- Entry points: every spec under `tests/e2e` that opens an overlay, takes a screenshot or reads the clock. `perf-gate.spec.ts` stays as it is.
- Invalid inputs: none; these are tests.
- Mutations: remove the focus wait in `chooseTimelinePreset` and show the event's band clearing under CPU throttle; blank a screen's console and see `shell-screens` fail; break Radix focus return in one dialog and see the keyboard journey fail.
- Decisions already made: `csp.spec` keeps its own build, because it must test the bundle without the mock flag.
- Out of scope: product code. If `docker-containers:972` still fails after focusing the link before reading the scroll offset, report it with the numbers; the fix is `useRestoredScroll` and gets its own commit.
- Done when: `bunx playwright test --repeat-each=3` passes, and a run with `--workers=8` on the busiest five specs passes.

#### Lane b brief

- Goal: no desktop test waits on real time, and the tests that could not fail can.
- Behavior: `usePollClock()` fakes only `setInterval` and `clearInterval`, so promises, React and Testing Library keep real timers, and restores them after the test. `tickingTransport` advances the injected `now` by the interval on each `tick()`. `expectIdleAcrossTicks` first shows the store's newest timestamp moved, then that the counted component did not render. `smallProcessPages(transport, 3)` caps the process page size.
- Findings: D1 to D15, D17 to D23, D26 to D28. For D13, count renders with pass-through wrappers. For D28, move the sticky and width checks to one existing Playwright spec only if none covers them, by reporting it: `tests/e2e/` belongs to lane 2/a.
- Entry points: every test in `src/app` that passes a `timeout` option, sleeps or polls; grep for `setTimeout(`, `timeout:`, `shouldAdvanceTime` and `Date.now()` rather than trusting the audit's list.
- Invalid inputs: none; these are tests.
- Mutations: subscribe a card to `lastTsMs` and see each of the five render-count tests fail; make `useEvents` return a bogus event on error; let a disk scan keep polling after an error; put two chart annotation labels on top of each other.
- Decisions already made: render-count tests stay; they are a performance contract here.
- Out of scope: duplicates, sidecars and splits (D16, D24, D25, D29), which are lane 3/b.
- Done when: `bun run test -- src/app` passes, no test in it takes over 1 s on an idle machine, `bun run typecheck` and `bunx biome check src tests` pass.

#### Lane c brief

- Goal: phone tests run on a controlled clock and pass with every core busy, and the ones that could not fail can.
- Behavior: `useTestClock()` in `test/helpers/test-clock.ts` installs fake timers and `mockAppState()` in `beforeEach`, and in `afterEach` disposes the transports it was given and restores real timers. One Reanimated stand-in (`withSpring` and an async `runOnUI` added to `test/reanimated-stub.ts`) and one reorderable-list mock replace the per-file copies. Every run ends with "A worker process has failed to exit gracefully": find the test that leaves a timer or handle open (`--detectOpenHandles`, then halves of the file list) and fix it there.
- Findings: M1 (a 60 s bucket case beside the other `sparkline-model` tests), M3, M4, M7 to M17. Each "cannot fail" call in M comes from reading, so break the product first and report any that already fails.
- Entry points: every file M3, M4 and M17 name, plus any other test file that renders a live transport on real timers (grep for `findBy` and `waitFor` in files without `useFakeTimers`).
- Invalid inputs: none; these are tests.
- Mutations: put 0.5 opacity on `host-readings` for a paused host; stop merging close event pills; drop a preset from `PHONE_RANGES`; keep two buckets too many in `appendSummary`.
- Decisions already made: `testTimeout` stays 5 s and `asyncUtilTimeout` stays 1 s.
- Out of scope: moving, splitting and merging files (M18 to M25), which are lane 3/c.
- Done when: `bun run --cwd apps/mobile test` passes at default workers and with `--maxWorkers=15` three times, and `bunx biome check apps/mobile` and the phone typecheck pass.

#### Lane d brief

- Goal: no Rust test depends on how fast the machine is, and no ignored test hides a result.
- Behavior: R3 records a request before replying. R6, R7 and R8 use a lister that blocks on a channel until the test has checked `Busy` or called `cancel()`. R4 and R11 drop the time limit and keep the functional assertion. R9 shows which stage timed out instead of how long it took. R10 compares against the CPU time the spinning thread got. R13 makes the snapshot lifetime injectable inside the crate, with one test for expiry; `comparison_ranks_before_truncating_to_500_stored_identities` failed once under nextest with "history snapshot expired", so the risk is real. R27 prints that it checked nothing when the digest table is empty; find out whether the release build refuses an empty table, and report it if it does not. R28 asserts something true on any host. R29 stops setting a variable in the test process.
- R1 and R2: remove both `#[ignore]`s in `handover/tests.rs`. The first loses its size line and its name says what it checks (`update_carries_ten_hosts_and_no_paired_phones`).
- Then take each fixed test out of the exclusive list in `.config/nextest.toml`. The list should end up empty or hold only tests whose subject is elapsed time.
- Entry points: search for `Instant::now`, `elapsed()` and `thread::sleep` in test code and report any other threshold on wall time you find, fixing it if it is in the same file.
- Invalid inputs: an empty digest table; a scan cancelled before its first entry; a snapshot read after its lifetime.
- Mutations: make the notifier drop a retry; make `cancel` a no-op; make an expired snapshot readable; reply before recording and show the notify test fail under a delay.
- Decisions already made: production changes are limited to seams the tests need (the lister, the snapshot lifetime, the named timeout stage). No public API changes, no wire or schema change.
- Out of scope: slow tests (lane 3/d) and the `READERS` cap.
- Done when: the touched tests pass ten times in a row under `cargo nextest run` and three times under plain `cargo test`, clippy is clean, and the Linux-only tests (R10, R11) pass in Docker the way `make rust-linux-test` runs them, scoped to `-p statglass-collect`.

### Phase 3: speed, duplicates and layout

Demo: Vitest under 45 s, `make rust-test` test time under 20 s with nextest, no sidecar files.
Depends on: phase 2

| Lane | Size | Owns files | Reads | Tests | Model | Status | Branch | Done when |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| a | M | packages/core/, src/desktop-transport/, tests/fixtures/, crates/statglass-schema/src/alert_destination_tests.rs | audit C | | opus | pending | | every finding in C closed |
| b | M | src/app/ | audit D | | sonnet | pending | | D16, D24, D25, D29 closed |
| c | M | apps/mobile/ | audit M | | opus | pending | | M18 to M25 closed |
| d | M | crates/statglass-engine/, crates/statglass-store/, crates/statglass-remote/, crates/statglass-collect/ | audit R | | opus | pending | | R5, R14 to R16, R18 to R23, R25, R26, R30 closed |
| e | S | crates/statglass-agent/src/pair.rs, crates/statglass-agent/tests/ | audit R | | opus | pending | | R17, R24 closed |

(Briefs written while phase 2 runs. Lane a changes product code only in `packages/core/src/mock*`: one clock for the whole mock, the injected `now` in the host backoff scenario, and timers cleared by `dispose()`. Lane e threads the pairing receipt grace through production pairing code, so its brief carries `Review: lane`.)

### Phase 4: the map, the check and the docs

Demo: `make test-layout` passes, and a stray `foo-regressions.test.ts` makes it fail with the file name and the rule.
Depends on: phase 3

| Lane | Size | Owns files | Reads | Tests | Model | Status | Branch | Done when |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| a | M | scripts/architecture/, tests/README.md, .claude/rules/, .agents/, CLAUDE.md, AGENTS.md, Makefile, plan/PROGRESS.md, plan/decisions.md, plans/README.md | | | opus | pending | | make check passes |

(Inline. `scripts/architecture/test_layout.py` checks that every test file is collected by exactly one runner, that no
file is named for history (`-regressions`, `-edges`), that phone test basenames are unique, and that every `#[ignore]` reason
names a make target or says it is run by hand. `tests/README.md` is the map. Fixtures prove a bad and a good input per rule.)

## Log

- Plan critique (2026-12-23), all eight findings held and are in the plan: dev projects named in CI, the stall listed as unproven, plain `cargo test` also required, `dev-warnings` in place of `shell-screens`, the two-port contract, Expo drift blocking on dependency changes, Linux tests run in Docker, pairing grace as its own reviewed lane.

## Follow-ups
