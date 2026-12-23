# Plan: Test quality, reliability and speed

Skill: deliver. Profile: deliver. On resume, re-read shared/lane-dag.md before anything else.
plan_graph: /Users/riley/.claude/plugins/cache/claude-essentials/ce/6.3.2/shared/scripts/plan_graph.py
Started: 2026-12-23. Timebox: none. Landing branch: deliver/test-quality.
Gate: `make check mobile-check && bun run test:e2e` (about 480s). Filtered tests: per lane, in each brief. Typecheck: `bun run typecheck` (desktop and core), `bun run --cwd apps/mobile typecheck` (phone), `cargo clippy -p <crate> --all-targets -- -D warnings` (Rust).
Runner: `rr run "<command>"`, which syncs this worktree to the prod host and runs there (Linux x86, Ubuntu 26.04 like GitHub's runners, both Playwright engines, Rust with nextest). Browser runs, whole suites and portable Rust crates go through it. One run holds the host at a time. A single test file may run on the Mac while red-green cycling. Crates and tests that need macOS run on the Mac.
Worktree setup: `bun install --frozen-lockfile && mkdir -p dist && cp /Users/riley/Projects/statglass/.claude/worktrees/test-quality/.rr.yaml .`.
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

The WebKit stall reproduces on prod, never on the Mac: with motion on, 12 of 147 runs of the overlay specs died while a
popover was opening. The Log has the same specs with reduced motion. GitHub's own runners stay unproven until a push,
and the report says so.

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

Scaffold: 67b6f59c
Tag: deliver-test-quality-phase-1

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

Scaffold: da8a7c27
Tag: deliver-test-quality-phase-2

Demo: each suite three times in a row under load with no failure; the disk space route file under 6 s.
Depends on: phase 1

| Lane | Size | Owns files | Reads | Tests | Model | Status | Branch | Done when |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| a | M | tests/e2e/ | audit E, playwright.config.ts | | opus | merged | deliver/test-quality-2a | both engines pass three times |
| b | M | src/app/, tests/poll-clock.ts, tests/live-frames.ts, tests/fixtures/processes.ts, tests/test-utils.tsx | audit D | | opus | merged | deliver/test-quality-2b | findings D1 to D15 and D17 to D23 and D26 to D28 closed |
| c | M | apps/mobile/test/, apps/mobile/src/hosts/host-loading.test.tsx, apps/mobile/jest.config.cjs | audit M | | opus | merged | deliver/test-quality-2c | findings M1, M3, M4, M7 to M17 closed |
| d | M | crates/, src-tauri/src/handover/tests.rs, src-tauri/src/remote/agent_bundle.rs, src-tauri/src/bench.rs, .config/nextest.toml | audit R | | opus | merged | deliver/test-quality-2d | findings R1 to R4, R6 to R11, R13, R27 to R29 closed |

#### Lane a brief

- Goal: every functional spec passes on the first attempt in both engines, and each asserts something only a browser can show.
- Behavior, from E: motion opt-outs (the performance-mode case at `timeline-investigation:109` and `popover-render-counts` set `no-preference`; drop the now redundant per-test `reduce` calls); every race in table B with the fix named there. `chooseTimelinePreset` already waits for the picker to get its focus back (phase 1): without that wait, `timeline-events` failed in three of three local runs on the production build.
- `disk-space.spec.ts:34` failed once in WebKit in a full local run: the map's tooltip ("Folder · click to open riley") stayed up for 5 s after the pointer moved to a table row. Find out whether the tooltip misses a leave event when the tiles are redrawn. That would be a product bug: report it with the evidence and don't work around it in the spec.
- `hosts-dashboard.spec.ts:180` fails on prod in both engines and themes: the long host name fits there because the fallback font is narrower, so no tooltip opens. Give the card a width at which the name is cut off in any font.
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
- Behavior: R3 records a request before replying. R6, R7 and R8 use a lister that blocks on a channel until the test has checked `Busy` or called `cancel()`. R4 and R11 drop the time limit and keep the functional assertion. R9 shows which stage timed out instead of how long it took. R10 compares against the CPU time the spinning thread got. R13 makes the snapshot lifetime injectable inside the crate, with one test for expiry; `comparison_ranks_before_truncating_to_500_stored_identities` failed once under nextest with "history snapshot expired", so the risk is real. `linux::space::tests::volumes_are_the_reported_filesystems_and_plan_walks_their_mount` failed on prod because it reads the live disk twice and expects the same used bytes: compare the fields that don't move. R27 prints that it checked nothing when the digest table is empty; find out whether the release build refuses an empty table, and report it if it does not. R28 asserts something true on any host. R29 stops setting a variable in the test process.
- R1 and R2: remove both `#[ignore]`s in `handover/tests.rs`. The first loses its size line and its name says what it checks (`update_carries_ten_hosts_and_no_paired_phones`).
- Then take each fixed test out of the exclusive list in `.config/nextest.toml`. The list should end up empty or hold only tests whose subject is elapsed time.
- Entry points: search for `Instant::now`, `elapsed()` and `thread::sleep` in test code and report any other threshold on wall time you find, fixing it if it is in the same file.
- Invalid inputs: an empty digest table; a scan cancelled before its first entry; a snapshot read after its lifetime.
- Mutations: make the notifier drop a retry; make `cancel` a no-op; make an expired snapshot readable; reply before recording and show the notify test fail under a delay.
- Decisions already made: production changes are limited to seams the tests need (the lister, the snapshot lifetime, the named timeout stage). No public API changes, no wire or schema change.
- Out of scope: slow tests (lane 3/d) and the `READERS` cap.
- Done when: the touched tests pass ten times in a row under `cargo nextest run` and three times under plain `cargo test`, clippy is clean, and the Linux-only tests (R10, R11) pass on prod: `rr run "cargo nextest run -p statglass-collect"`.

### Phase 3: speed, duplicates and layout

Scaffold: a8521a3d
Tag: deliver-test-quality-phase-3

Demo: Vitest under 45 s, `make rust-test` test time under 20 s with nextest, no sidecar files.
Depends on: phase 2

| Lane | Size | Owns files | Reads | Tests | Model | Status | Branch | Done when |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| a | M | packages/core/, src/desktop-transport/, tests/fixtures/, crates/statglass-schema/src/alert_destination_tests.rs | audit C | | opus | merged | deliver/test-quality-3a | every finding in C closed |
| b | M | src/app/ | audit D | | sonnet | merged | deliver/test-quality-3b | D16, D24, D25, D29 closed |
| c | M | apps/mobile/ | audit M | | opus | merged | deliver/test-quality-3c | M18 to M25 closed |
| d | M | crates/statglass-engine/, crates/statglass-store/, crates/statglass-remote/, crates/statglass-collect/ | audit R | | opus | merged | deliver/test-quality-3d | R5, R14 to R16, R18 to R23, R25, R26, R30 closed |
| e | S | crates/statglass-agent/src/pair.rs, crates/statglass-agent/tests/, crates/statglass-agent/Cargo.toml, crates/statglass-remote/src/server.rs | audit R | | opus | merged | deliver/test-quality-3e | R17, R24 closed |

#### Lane a brief

- Goal: every finding in C closed, so core and transport tests are quick, fail for a real break, and live in one file per feature.
- Behavior: follow C in order. Mock product fixes: one `const now = options.now ?? (() => Date.now())` for the whole mock transport (and the same default in `mock/host-history.ts`, `mock/phone-pairing.ts` and `mock/handover.ts`), the injected clock in `mock/remote-network-scenarios.ts`, and the container-action and hidden-resume timers cleared by `dispose()`. Each gets a test that fails without it.
- `tests/fixtures/alert-destinations.json` holds the accepted and refused rows. Vitest and `alert_destination_tests.rs` both read it, as `tests/fixtures/live-protocol.json` is read today. Trim the URL rows to one per rule after showing each rule still has a failing row.
- Entry points: every `mock/*.ts` that takes `now` or starts a timer. The phone app uses the same mock, so `bun run --cwd apps/mobile test` runs too.
- Invalid inputs: a destination row with an unknown kind; an empty history read; a mock disposed while an action is running.
- Mutations: the audit's own for each "cannot fail" finding; make `dispose()` leave the action timer; accept a URL with credentials in Rust only and see the Rust test fail.
- Decisions already made: `burst.test.ts` and `burst-consistency.test.ts` stay apart.
- Out of scope: `generated/`, the transport contract, `src/app`.
- Done when: `python3 scripts/architecture/suite_layout.py` names no file of this lane (`chart-buckets-regressions.test.ts` folds into the chart-buckets test), `bun run test -- packages/core src/desktop-transport` passes with no test over 300 ms on an idle machine, `cargo nextest run -p statglass-schema`, the phone suite, `bun run typecheck` and Biome pass.

#### Lane b brief

- Goal: one test file per desktop feature, none over 700 lines, no repeated coverage.
- Behavior: D16 (keep one direction per column to prove its accessor), D24, D25 (fold every `*-edges`, `recent-alerts-states` and `rules-panel-host-offline` file into the file of the component it tests, with one fixture module beside them for `seeded`, `holdTests`, `LayoutReady`, `customRule` and `ruleOn`), D29 (split `disk-space/route.test.tsx` into landing, scan and remote host). When a fold would pass 700 lines, split by behavior and name the file for the behavior.
- Entry points: every file under `src/app` whose name says when it was written rather than what it covers (`-edges`, `-regressions`, `-states` beside a main file).
- Invalid inputs: none; these are tests.
- Mutations: for each test deleted in D16 and D24, break the comparator, the tie rule, the flip or the status announcement it covered and name the surviving test that fails.
- Decisions already made: a moved test keeps its name and body. The count of tests before and after, less the named deletions, matches.
- Out of scope: new cases and product code.
- Done when: `python3 scripts/architecture/suite_layout.py` names no file of this lane, `bun run test -- src/app` passes, and typecheck and Biome pass.

#### Lane c brief

- Goal: one test file per phone feature in `test/`, unique file names, no repeated coverage.
- Behavior: M18 to M25 as written, plus the message, history-reply and native-tree helpers (M helpers 3 to 5) where three or more files copy the same thing. `src/**` leaves `testMatch` once the one test under `src/` has moved. `core-import.test.ts` goes. `seam.test.tsx:71` tests the shared mock: delete it if core covers it, otherwise report it.
- Entry points: every test file M names; grep for the 9-field status literal and `type === "RNS` to find the copies.
- Invalid inputs: none; these are tests.
- Mutations: for every deleted duplicate, break the behavior and name the surviving test that fails: a status-only redial revives an old frame; a failed refresh drops the last reply; a late reply lands after the app went to the background; the 15-minute default range changes.
- Decisions already made: moved tests keep their names and bodies.
- Out of scope: new cases, app code, `testTimeout`.
- Done when: `python3 scripts/architecture/suite_layout.py` names no file of this lane (it knows only `test/` as jest's folder), `bun run --cwd apps/mobile test`, its typecheck and Biome pass, and no test file is over 700 lines.

#### Lane d brief

- Goal: no Rust test waits on real time or builds a month of history to check an hour, so the suite's slowest test is under 3 s.
- Behavior: R5, R14 to R16, R18 to R23, R25, R26 as written. R18 and R26 use tokio's paused clock with gated replies, since paused time jumps ahead while socket I/O is pending. R19 gives the seed a span and a tier list. R30 splits `tests/engine.rs` by behavior into files that share `tests/common`, moving tests unchanged.
- Entry points: every caller of the history seed, `thirty_days()` and the 60-series fixture, including `examples/` and `make test-fill`.
- Invalid inputs: none; these are tests.
- Mutations: stop trimming the persisted ring; rank after truncating in the container comparison; count rolled-down rows as fixed in the growth estimate; let a broken agent update skip its rollback; let a partial Docker cycle send nine requests.
- Decisions already made: assertions keep their meaning at the smaller scale. When a smaller fixture stops catching its mutation, keep the size that does and say so. Production changes are limited to an injected deadline in `resolve` and in the Docker transport.
- Out of scope: `#[ignore]`d live and Docker tests, `statglass-agent`, the store's reader cap.
- Done when: the five crates pass under `cargo nextest run` and `cargo test`, clippy is clean, and the ten slowest tests before and after are in the report.

#### Lane e brief

- Goal: `pair_cleans_up_on_terminal_signals` stops waiting out the real 11 s grace, and the pipe test stops waiting 5 s for a summary.
- Behavior: `serve_offer` and `drive_offer` take the receipt grace as a parameter. The one production caller passes `PAIR_RECEIPT_GRACE`, and a paused-time `drive_offer` test shows the grace is 11 s. The signal child runs with a short grace. R24 sends Interest first in the pipe test, and an in-process test with paused time covers the 5 s `HostSummary` if none does yet.
- Entry points: `serve_offer`, `drive_offer` and every caller; `PAIR_RECEIPT_GRACE` in `statglass-remote/src/pairing/relay.rs` and `statglass-session/src/pairing.rs`, which must not change.
- Invalid inputs: a phone that never sends its receipt; one that sends it just inside and just past the grace; SIGINT and SIGTERM during the grace.
- Mutations: production passes a shorter grace; the offer file survives a signal; the summary goes out only once.
- Decisions already made: the wire format, the constant and the pairing messages stay as they are.
- Out of scope: any other agent change.
- Done when: `cargo nextest run -p statglass-agent` passes ten times with no test over 3 s, and clippy is clean.
- Review: `lane`, because this is device pairing.

### Phase 4: the map, the check and the docs

Tag: deliver-test-quality-phase-4
Demo: `make test-layout` passes, and a stray `foo-regressions.test.ts` makes it fail with the file name and the rule.
Depends on: phase 3

| Lane | Size | Owns files | Reads | Tests | Model | Status | Branch | Done when |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| a | M | scripts/architecture/, tests/README.md, .claude/rules/, .agents/, CLAUDE.md, AGENTS.md, Makefile, plan/PROGRESS.md, plan/decisions.md, plans/README.md | | | opus | merged | | make check passes |

(Inline. `scripts/architecture/suite_layout.py`, written during phase 2, checks that every test file is collected by exactly one runner, that no
file is named for history (`-regressions`, `-edges`), that phone test basenames are unique, and that every `#[ignore]` reason
names a make target or says it is run by hand. `tests/README.md` is the map. Fixtures prove a bad and a good input per rule.)

## Log

- Plan critique (2026-12-23), all eight findings held and are in the plan: dev projects named in CI, the stall listed as unproven, plain `cargo test` also required, `dev-warnings` in place of `shell-screens`, the two-port contract, Expo drift blocking on dependency changes, Linux tests run in Docker, pairing grace as its own reviewed lane.
- Reduced motion fixes the WebKit stall (2026-12-23, prod, WebKit, two workers, the overlay specs): motion on, 12 of 147 runs died with "Target page, context or browser has been closed" while an overlay opened; reduced motion, 0 of 294.
- Phase 1 gate: `make check` and two full browser runs on the Mac, `bun run check` (3,326 tests), the phone checks (958 tests) and nextest (1,917 of 1,918 portable tests) on prod. The two prod-only failures, in `hosts-dashboard.spec.ts` and `linux/space.rs`, are old weaknesses that lanes 2/a and 2/d fix.
- From phase 2 on, lanes and reviews run on Codex (gpt-6.2-sol, high effort), at the maintainer's request. The Model column records the routing by difficulty.
- Phase 1 review: three findings fixed (the CI matrix test could compare the full list with itself and ignored shards; the Expo check never failed locally and missed config inputs; `dev-warnings` skipped the Settings tabs and the process page). Not taken: comparing the visited pages with `appRoutes()`, which would need the app's module graph inside Playwright. The sidebar crawl finds new sections.
- `suite_layout.py` found that `scripts/test-rename-statglass.py` (16 tests, all passing) was run by nothing; `make verification-test` now runs it. The unclear `#[ignore]` reasons are rewritten in phase 4, after the Rust lanes land.
- Lane 2/b landed: `src/app` went from 88 s to 81 s on prod, with 26 tests over 1 s before and none after. Accepted: the four star-prompt guards as four cases, the sleep band shown before the window narrows, a fixed date for heatmap keys. On merge, `usePollClock` became `installPollClock` (it is not a hook, and Biome treats the `use` prefix as one), and the chip and dot tests got one check each that their states look different, since the class assertions that told them apart are gone.
- Lane 2/c landed: the phone suite went from 50 s to 25 s on prod, and the "failed to exit gracefully" warning is gone (three `card-stack` tests left real timers running). Accepted: chart readings compared with written-out values instead of the product's own formatters, and the guards for the retired Settings stack, dev route and PairAction names removed. `useTestClock` became `installTestClock`, to match `installPollClock`.
- Lane 2/a landed: 578 browser tests, down from 634, and 1,734 of 1,734 passed over three repeats on prod with no retries. Accepted: review pictures and their light-theme copies only with `E2E_SCREENS=1`, Docker populations 0, 11 and 200, and the host card held at 300 px so its name is cut off in any font. The Disk space tooltip that stayed up once in WebKit did not come back in 20 runs, so there is no confirmed product bug.
- Lane 2/d landed: 6 macOS and 35 Linux tests passed ten nextest and three `cargo test` runs in a row, and nextest's exclusive list is empty. Accepted: elapsed-time limits dropped from `history_tick`, the cgroup and cap passes and the notifier, each keeping what it checks. Changed on merge: the lane switched the Docker snapshot limit off whenever the unrelated `write-stats` feature was on; it is now 2 s in release and 60 s in debug builds, passed into `begin` so a test can expire one.
- Phase 2 gate: `make check` on the Mac (2,368 Rust tests in 28.6 s, 3,331 Vitest); on prod 578 browser tests with no retries, `bun run check`, the phone checks (956) and 1,919 portable Rust tests, all passing.
- Phase 2 review: six findings. Five fixed as given: the layout check now compares each runner's own file listing with the repository; `Client::request` has a public test that hangs without a write deadline; the approval journey revokes the new phone and keeps the old one; the Expo drift script and CI share one input list, checked by `test_expo_drift.py`; `shot(..., { waitForCharts })` waits for charts in every run. The sixth, that an expired Docker snapshot returns an empty list instead of an error, is not a defect: the empty answer comes from the same consistent snapshot and is right, so failing it would turn a correct answer into an error. Its test now reads real rows through five entry points instead of one.
- D28 is covered in a browser: the values table's Time column stays put while values scroll, and the share meters line up.
- Lane 3/a landed: core and transport tests went from 1,351 to 1,282 and none takes over 300 ms. The destination rules live in one fixture that Vitest and Rust both read. Accepted: the mock now refuses an unknown destination kind (it used to save one as ntfy), and the mock's container-action and window-resume timers stop on `dispose()`.
- Lane 3/b landed: every desktop sidecar is folded into its feature's file and none is over 700 lines. Six tests went, each with the surviving test that fails for the same break. Accepted: sortable columns are clicked in one direction over rows whose columns sort differently, with the flip covered once in the shared table's test.
- Lane 3/c landed: 945 phone tests in 109 files, all under `test/` with unique names. Accepted: `types/jest-native-matchers.d.ts`. Without it the React Native matchers' types depended on which test file TypeScript loaded first, and one new helper was enough to lose them all.
- Lane 3/d landed: the engine, store, remote and collect suites went from 31.3 s to 13.8 s on prod with the same 1,037 passes, and `tests/engine.rs` is five files with its 67 tests unchanged. Accepted: history seeds take a span and a tier list, old minutes are seeded already rolled down where pruning is not under test, `ssh_config::resolve` takes a deadline from its test only. Its "slowest under 3 s" target is not met: on the Mac the store growth, disk limit and history query tests take 3.5 to 4.0 s.
- Lane 3/e landed: pairing takes its receipt grace as an argument, so the signal test takes 3 s instead of 11 s and the pipe test 1 s instead of 6 s. Paused-clock tests now pin the 11 s grace and the 5 s host summary cadence. Its review (Codex) had four findings. Two fixed: the summary reads have a deadline and compare exact durations, and the signal fixture serves as long as its parent waits. Two rejected: the production call passes the named constant whose value the paused test pins, and an exact 11 s shutdown already decides whether a poll just inside or just past it is answered.
- Phase 3 review (Codex): six findings, all fixed. A disposed mock ends subscriptions still waiting out their latency and stops the backoff schedule; the layout check reads file names only from where a runner prints them, not from test titles; the Hosts range control checks the drawn ticks again; the quiet Docker event stream waits past the request deadline before its first event too; each app with measured buckets must have an average.
- Phase 3 gate: `make check` on the Mac (2,365 Rust tests in 15.9 s, 3,259 Vitest); on prod 582 browser tests with no retries, `bun run check`, 945 phone tests and 1,916 portable Rust tests in 14.9 s, all passing.
- Final review (Codex, three reviewers): twenty findings. Seventeen fixed: the bundled agent table is compared with the files on disk; the Docker fairness test counts containers that got a reply; an expired snapshot must visit no row; the history load test drops a second run that could not fail; the Expo input lists are compared both ways; the ignore check reads a `cfg_attr` broken over lines; both runner choices in the Makefile are tested; Playwright collects every functional spec in each engine and the CI command is matched whole; the dev-server check walks both onboarding steps; the perf gate asserts motion is on; disposal is checked for timers at once; the phone checks the 7-day chart, the held row status and the 50% line again; the browser checks the sticky header and gap row, and the used / limit slot. Three rejected: the client write deadline (its test hangs without the deadline on macOS, where `make check` runs), listing the docs site's tests (it is its own Bun project, not installed here or in CI), and a backoff listener that disposes the transport while being called (nothing does).
- Fix review (Opus): all seventeen fixes confirmed; one stale module comment in `history_tick.rs` corrected.
- Final gate: on the Mac `make check bindings-check` (2,365 Rust tests in 21.4 s, 3,260 Vitest), `make e2e-perf` (16) and `make mobile-rust-check`; on prod 584 browser tests with no retries, `bun run check`, 945 phone tests in 25 s and 1,916 portable Rust tests in 15.1 s, all passing.

## Follow-ups

- `playwright.config.ts`: two browser runs in one worktree share `target/e2e-dist`, so the second build pulls files from under the first. They already shared `test-results/`.
- D17: nothing times `mergeCoverage` over 40,000 records any more. The 500 ms wall-clock limit was load-dependent; a perf-gate case would be the place for it.
- Hosts page: the grid holds each card at 400 px or more, so at a 360 px window the cards are clipped (found by lane 2/a, not fixed: product code).
- Ten-host handover offers are 1,282 bytes; `rfc-ios-app.md` says about 1 KB and an ignored test expected under 1,200. Nothing enforces a size. `handover_bundle_fits_ten_hosts_in_a_qr` still shows the code fits.
- Wall-clock limits left: the agent's first-pass test, the desktop query settle guard and the opt-in usage-volume checks.
- `network_process_ticks_stay_within_allocation_and_call_budgets` (`make rust-perf`) goes over its limit of 12 engine allocations per tick when other programs start many processes during the run. On 2026-12-23 this work and the commit before it both averaged about 11 on a quiet Mac and both exceeded 12 on a busy one.
