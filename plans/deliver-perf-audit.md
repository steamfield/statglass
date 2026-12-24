# Plan: macOS performance and architecture audit

Skill: deliver. Profile: deliver. On resume, re-read shared/lane-dag.md before anything else.
plan_graph: /Users/riley/.claude/plugins/cache/claude-essentials/ce/6.3.2/shared/scripts/plan_graph.py
Started: 2026-12-23. Timebox: none. Landing branch: deliver/perf-audit. Base: b860359a (0.18.0).
Gate: `make check bindings-check rust-perf e2e-perf`. Filtered tests: `cargo test -p <crate> <filter>`, `bun run test -- <path>`. Typecheck: `cargo clippy --workspace --all-targets -- -D warnings`, `bun run typecheck`.
Runner: plain commands.
Worktree setup: `bun install --frozen-lockfile`.

## Spec

Make the Mac app cheaper to run and its code easier to change, with nothing a user can see
changing: same numbers, cadences, history rows, settings and screens. Existing tests are the
check on that, so they pass unedited except where one constructs a type whose shape changed.

### What was measured (M3 Max, base commit)

- The installed 0.17.0 app used 106 CPU minutes in 9.2 days: 0.80% of a core against the 0.5%
  background target. Its engine thread took 42 of them, its main thread 1.4, and it had no
  WebKit helpers. Much of the rest was used by GCD workers that have since exited.
- Release engine, tray-only: 0.279% (`make perf`). In a 139 s run at load 13 to 22: 0.419%, of
  which unnamed GCD threads 0.245%, the engine thread 0.133%, the store writer 0.024%.
- Those GCD threads are NetworkStatistics: Apple's framework builds a dictionary with every
  address, UUID and TCP detail of a flow for each counts and each description callback. In a
  180 s probe at a 30 s query period it built 6,797 of them; 1,349 of the 3,399 counts were
  for loopback flows, which the collector then throws away, and 3,398 were descriptions, needed
  only for the 23 flows with no known owner.
- `make perf` prints collectors and engine core only, so that cost, the largest one, was not
  in its output.

In scope:

1. Collectors (phase 1): fewer NetworkStatistics callbacks, one libproc call per known process
   instead of two, two IOKit calls per GPU client instead of three, and `make perf` printing
   every thread.
2. Engine: usage resources named by type instead of by string id and array index;
   `Engine::sample` split by responsibility; allocations and copies on the tick path.
3. Store: redundant SQL in the usage writer; `Catalog::builtin()` built once; long files split
   on real seams.
4. Shell: settings shared instead of deep-copied per frame; the tray loop and renderer split.
5. Frontend: native visibility for the stream watchdog, isolated clocks, no redraws for
   unchanged data, dead code out.

Out of scope: any cadence, period or default; the wire format, series model and SQLite schema;
the tray's `setImage:` draw path (D-094 names a subview spike for it); moving the tray model to
a crate; the clear-history sequence, whose order is a recovery invariant; an id cache across
usage buckets in the writer; mobile code, except a type it shares.
Assumptions: private-API flag values come from Apple's published XNU header
(`bsd/net/ntstat.h`) and were checked against the live framework on macOS 27.2.
Intended differences, too small to see: a flow on loopback no longer marks network usage
"unresolved identity" or uses up the hourly cap on new names, so coverage can only read as more
complete. A socket handed to another process moves to its new owner at the next counts rather
than at a description (0 of about 5,000 descriptions named a new owner).
One difference is visible, and it is a bug fix: per-app network bytes no longer lose what a flow
moved before its owner was known (three 4 MB downloads read as 1.3 MB on the base commit), so
per-app figures go up (D-168).
Error model: no new failure reaches a caller. A NetworkStatistics release where the update calls
are missing, refused or show no flow opens a manager the way it does today, at today's cost. Collector failures keep
their paths: no value for the tick, a rate-limited log, and the resource marked incomplete.

## Contracts (scaffold commit)

Phase 1 adds no contract.

Phase 2 scaffold:

- `statglass_schema::durable_usage`: `HistoricalUsageMetric::ALL` and `index()`, and
  `PerMetric<T>`, a five-slot array indexed by the metric. `ALL`'s order is the order the usage
  codec writes coverage in, so a test pins it.
- `statglass_store`: `Writer::write_usage_bucket` takes `impl Into<Arc<UsageBucket>>`, so by-value callers stay as they are; `ProcRow.name` is
  `Arc<str>` and `NetApp.name` is `Option<Arc<str>>`.

- `SampleBuf::set_usage_observation` takes the metric; the two engine tests that pass an index change with it.

Layout, new modules:

    crates/statglass-collect/src/macos/nstat/dict.rs  reads NetworkStatistics dictionaries (phase 1)
    crates/statglass-engine/src/engine/demand.rs      which interests are due and held this tick
    crates/statglass-engine/src/engine/slot.rs        one collector's cadence, period and read
    crates/statglass-engine/src/engine/clock_step.rs  wall-clock steps, stalls and layout bumps
    crates/statglass-engine/src/usage/by_app.rs       reads the live usage ring per app
    crates/statglass-store/src/reader/merge.rs        joins history rows and recent rows per series
    crates/statglass-schema/src/settings/menu_bar.rs  menu bar settings types
    src-tauri/src/tray/follow.rs                      the tray thread's loop over the bus
    src-tauri/src/tray/render/metrics.rs              sizes that depend only on the scale

## Phases

### Phase 1: cheaper collectors (MVP)

Demo: base and new `dump --perf` run in parallel; per-thread CPU and per-app network bytes compared.
Test cases:
- TCP is added with a filter that leaves out loopback; UDP is not filtered. UDP counts cover every
  interface a socket used, so a filtered socket moving from loopback to Wi-Fi would charge its
  loopback bytes to the app. A TCP connection cannot move.
- Where the release has them, the kernel's update messages carry counts and owner together, so no
  description is asked for; a release without them, or one that ignores them, uses the calls the
  module used before.
- Live: per-app bytes on reported interfaces match an unfiltered manager over the same span.
- A known process is not asked for its bsd info again; a reused pid is a new process.
- A zombie keeps no row (rusage answers for zombies, bsd info does not).
- A GPU client's creator is read once; a client whose creator does not parse is still skipped.

| Lane | Size | Owns files | Reads | Tests | Model | Status | Branch | Done when |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| a | M | crates/statglass-collect/src/macos/, scripts/perf.sh, perf-budget.json, crates/statglass-engine/tests/perf_gates.rs | contracts | crates/statglass-collect/src/macos/nstat/tests.rs | opus | pending | | parallel runs show the drop; perf gates pass |

Inline: one unit of work, and it needs live measurement on this Mac.

### Phase 2: structure

Demo: the app runs on the mock transport and natively with unchanged screens; `make architecture-check` with fewer ceilings.
Depends on: phase 1

| Lane | Size | Owns files | Reads | Tests | Model | Status | Branch | Done when |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| a | M | crates/statglass-engine/src/, crates/statglass-collect/src/, crates/statglass-store/src/usage/, crates/statglass-store/src/reader/usage.rs | contracts | crates/statglass-engine/tests/ | opus | pending | | engine and collect tests pass; no resource index or id string left |
| b | M | crates/statglass-store/src/writer/, crates/statglass-store/src/reader.rs, crates/statglass-store/src/reader/merge.rs, crates/statglass-schema/src/catalog.rs, crates/statglass-schema/src/settings.rs, crates/statglass-schema/src/settings/ | contracts | crates/statglass-store/tests/ | opus | pending | | store and schema tests pass; rows identical |
| c | M | src-tauri/src/, crates/statglass-ipc/src/live/registry.rs | contracts | | opus | pending | | shell tests pass; tray pixels identical |
| d | M | src/app/, packages/core/src/ | contracts | src/app/stores/host-store.test.tsx | opus | pending | | vitest and typecheck pass |

(Briefs are written after phase 1 lands.)

## Log

- 2026-12-23: the audit's claim that `SCNetworkInterfaceCopyAll` runs in every counts callback
  was wrong. It runs once per interface index, about 28 ms in all at start-up.

- Phase 1, better than planned: `NSTAT_FILTER_SUPPRESS_SRC_ADDED` with
  `NStatManagerQueryAllSourcesUpdate` drops the per-flow announcement and names owners in the
  counts, so the planned attach-and-detach of description blocks was removed again. The ordinary
  counts query undercounts with that filter (215 KB of 307 KB), so the two always go together.
- The byte comparison with the base build failed at first (`claude` 8.8 MB against 3.6 MB). A flow
  by flow probe and downloads of known size showed the base build losing bytes; the fallback path
  had the same bug and got the same fix, with a live test that fails without it.
- `make rust-perf`'s engine-core allocation ceiling (12) fails on noisy runs, at 11 to 14: it follows
  how many processes start during the run (passing runs had 79 or more quiet samples of 120, failing
  ones 37 and 63). Phase 2 lane a cuts these allocations.
- Phase 1 review (5 findings, all applied): a refused TCP or UDP add no longer passes as working,
  a timeout while opening is retried before falling back, and the pid-reuse, creator-once and
  mode-choice rules have tests. Two parts were not taken: treating a filter that reports no TCP
  flow as refused, because at login a Mac can have none, and logging the mode, because the
  collect crate has no logger.
- Found while checking those fixes: updates name every flow's interface in the first query, so the
  slow first `SCNetworkInterfaceCopyAll` (150 to 260 ms in a cold process) ran inside its 250 ms
  timeout. Interfaces are now classified before the manager opens.
- The full gate passed on the phase commit; after the review fixes the collect and engine suites,
  clippy and the live tests ran again, and the full gate runs once more at the end.
- Plan critique (8 findings). Applied: TCP-only filter, refused-add fallback, the ledger decides
  when a description block is attached, `nstat/dict.rs`, `impl Into<Arc<_>>`, the setter in the
  contracts, the missing test file, intended differences listed. Rejected: marking phase 2 lanes
  `review: lane` for the usage codec, because no lane changes its bytes and `ALL`'s order is
  pinned by a scaffold test.

## Follow-ups
