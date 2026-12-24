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
  `PerMetric<T>`, one value per resource, indexed by the resource. `ALL`'s order is the order the
  usage codec writes coverage in, so a test pins it.
- `statglass_store`: `Writer::write_usage_bucket` takes `impl Into<Arc<UsageBucket>>`, so by-value
  callers stay as they are and the engine can share the bucket it keeps.

Layout, new modules:

    crates/statglass-collect/src/macos/nstat/dict.rs  reads NetworkStatistics dictionaries (phase 1)
    crates/statglass-engine/src/engine/demand.rs      which interests are due and held this tick
    crates/statglass-engine/src/engine/sampling.rs    reads the collectors due on a tick into the scratch frame
    crates/statglass-engine/src/engine/clock_step.rs  wall-clock steps, stalls and layout bumps
    crates/statglass-engine/src/usage/by_app.rs       reads the live usage ring per app
    crates/statglass-store/src/reader/merge.rs        joins history rows and recent rows per series
    crates/statglass-schema/src/settings/menu_bar.rs  menu bar settings types
    src-tauri/src/tray/follow.rs                      the tray thread's loop over the bus
    src-tauri/src/tray/render/layout.rs               sizes and positions of the parts of an item
    src-tauri/src/tray/render/graphs.rs               draws the five graph kinds
    src-tauri/src/tray/model/build.rs                 turns readings and settings into tray items

## Phases

### Phase 1: cheaper collectors (MVP)

Tag: deliver-perf-audit-phase-1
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
| a | M | crates/statglass-collect/src/macos/, scripts/perf.sh, perf-budget.json, crates/statglass-engine/tests/perf_gates.rs | contracts | crates/statglass-collect/src/macos/nstat/tests.rs | opus | merged | deliver/perf-audit | parallel runs show the drop; perf gates pass |

Inline: one unit of work, and it needs live measurement on this Mac.

### Phase 2: structure

Demo: the app runs on the mock transport and natively with unchanged screens; `make architecture-check` with fewer ceilings.
Depends on: phase 1
Scaffold: 907a35f13db3d3fd5476350f38e0d368df4722bf
Tag: deliver-perf-audit-phase-2

| Lane | Size | Owns files | Reads | Tests | Model | Status | Branch | Done when |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| a | M | crates/statglass-engine/src/, crates/statglass-engine/tests/durable_usage.rs, crates/statglass-engine/tests/memory_gates.rs, crates/statglass-collect/src/, crates/statglass-store/src/usage/, crates/statglass-store/src/reader/usage.rs, crates/statglass-store/tests/usage.rs, crates/statglass-store/tests/usage_volume.rs, crates/statglass-store/tests/usage_codec.rs, crates/statglass-store/tests/sync.rs, crates/statglass-store/tests/disk_limits.rs, crates/statglass-remote/src/host_server.rs | crates/statglass-schema/src/durable_usage.rs | crates/statglass-engine/tests/engine_cadence.rs, crates/statglass-engine/tests/engine_processes.rs, crates/statglass-engine/tests/net_history.rs, crates/statglass-engine/tests/engine.rs | opus | merged | deliver/perf-audit-2a | engine, collect and store tests pass; no resource index or collector id string outside its definition |
| b | M | crates/statglass-store/src/writer/, crates/statglass-store/src/db.rs, crates/statglass-store/src/lib.rs, crates/statglass-store/src/disk_io.rs, crates/statglass-store/src/reader.rs, crates/statglass-store/src/reader/merge.rs, crates/statglass-schema/src/lib.rs, crates/statglass-schema/src/catalog.rs, crates/statglass-schema/src/settings.rs, crates/statglass-schema/src/settings/, crates/statglass-ipc/src/vitals.rs, crates/statglass-session/src/mirror_policy.rs, crates/statglass-session/src/source/recent.rs, crates/statglass-remote/src/history_query/read.rs | crates/statglass-schema/src/durable_usage.rs | crates/statglass-store/tests/store.rs, crates/statglass-store/tests/net.rs | opus | merged | deliver/perf-audit-2b | store and schema tests pass; rows and bindings identical |
| c | M | src-tauri/src/, crates/statglass-ipc/src/live/ | plan/design-system.md | src-tauri/src/tray/model/tests.rs, crates/statglass-ipc/src/live/tests.rs | opus | merged | deliver/perf-audit-2c | shell tests pass; tray pixels identical |
| d | M | src/app/, packages/core/src/popover/series.ts | packages/core/src/live-session.ts | src/app/stores/host-store.test.tsx, src/app/stores/host-store-live.test.tsx, src/app/routes/popover/render-counts.test.tsx | opus | merged | deliver/perf-audit-2d | vitest and typecheck pass; screens unchanged |

Rules for every lane: behavior stays the same, so tests listed under Tests pass unedited, and an
edit to any other existing test is only for a changed type or a moved path. No new dependency.
`scripts/architecture/rust-size-ceilings.txt` belongs to the orchestrator: report the new line count
of any file listed there. Skip an item when the code shows it is wrong or not worth its risk, and
say so in the report.

#### Lane a brief: usage resources by name, and the tick split up

- Goal: no array index or string id stands for a usage resource, and `Engine::sample` (now one
  function under a `too_many_lines` expectation in `engine/tick.rs`) is split by responsibility.
- Interface: `HistoricalUsageMetric::{ALL, index}` and `PerMetric<T>` from the scaffold.
  `SampleBuf::set_usage_observation(metric, UsageObservation)`, `SampleBuf::usage_observations() ->
  &PerMetric<Option<UsageObservation>>`, `UsageFacts.coverage` and `UsageBucket.source` become
  `PerMetric<UsageSourceCoverage>`. `CollectorId` gets the constants for the three collectors that
  feed usage and one function from id to the resources it measures
  (`fn usage_metrics(self) -> &'static [HistoricalUsageMetric]`: processes give Cpu, Memory and
  Energy; `gpu_per_process` Gpu; `net_per_process` Network; others none). Test fakes use these ids,
  so the mapping stays by id and is not a `Collector` trait method.
- Behavior, all as now:
  - `engine/usage.rs`: `failed_read` releases a collector with usage resources and marks each
    `ReadFailed`; `sync_usage_generation` releases the network and GPU collectors, not processes;
    `account_usage` builds enabled and supported as `PerMetric<bool>` from one place that says
    which module and capability stand behind each resource.
  - `durable_usage/mod.rs`: `Coverage { spans: [Spans; 6] }`, whose slot 5 means "present", becomes
    a `PerMetric<Spans>` and a named `present`. Enabled and supported travel together as one named
    value instead of two arrays. The `concurrent` map (app memory summed per batch, for the peak)
    may go if the sum can live in the open bucket without changing the result.
  - `store/usage/codec.rs` writes the same bytes. `METRICS` in `usage/query.rs` and
    `RESOURCE_COUNT` go away in favor of `ALL`.
  - `Engine::sample` becomes a short sequence. `engine/demand.rs` decides, as plain functions over
    the shared interests, the mode and the clock, which interests are due and which are held.
    `engine/sampling.rs` owns the slot loop (release on lost demand, period with slowdown, due
    check, read, error log, value spans) and the join of network and GPU columns onto process rows.
    `slot_period` and `slot_sampled_at` become fields of the slot. `engine/clock_step.rs` takes
    `check_clock`, `on_clock_step`, `bump_layout` and their constants. `complete` in the GPU join
    is worked out once per batch, not per process.
  - `latest`, `sampled_at` and `span_ms`, three vectors indexed by series, may become one vector of
    a named struct if the held-value and rollup code reads better for it.
  - `usage.rs` (850 lines): the part that reads the ring per app moves to `usage/by_app.rs`.
- Allocations: `cargo test -p statglass-engine --test perf_gates -- --nocapture` prints engine-core
  allocations per tick (now 10 to 13, ceiling 12, noisy with process churn; compare runs with a
  similar "quiet" count). Find what allocates on an ordinary tick and take out what is avoidable:
  a closed usage bucket is cloned to be written and kept (share it with `Arc`), layouts and row
  vectors rebuilt when a buffer could be reused. Report before and after.
- Entry points: every caller of `set_usage_observation` and `usage_observations` (collect macos and
  linux, `usage_observation.rs`, engine tests), of `UsageFacts.coverage` and `UsageBucket.source`
  (engine, store usage, `reader/usage.rs`, `remote/src/host_server.rs`), and of the slot fields:
  probe, reprobe, sleep and wake, pause and settings paths in `engine/*.rs`. `writer/usage.rs`
  belongs to lane b and already compiles with either type; if it does not, report it.
- Invalid inputs: a stored blob with a bad version, count or length stays an error, as its tests say.
- Mutations: swap Memory and Energy in the codec's coverage loop; release `processes` in
  `sync_usage_generation`; keep a slot's last sample time after its release; report the GPU of an
  absent pid as zero when the read was partial.
- Out of scope: any period, cadence or log text; the `Collector` trait; the usage SQL.
- Done when: `cargo test -p statglass-engine -p statglass-collect -p statglass-store -p statglass-remote`
  and `cargo clippy --workspace --all-targets -- -D warnings` pass.

#### Lane b brief: fewer statements in the writer, and long files split on their seams

- Goal: the usage writer asks SQLite once where it asks twice, the metric catalog is built once,
  and `reader.rs` and `settings.rs` each hold one subject.
- Interface: `Catalog::shared() -> &'static Catalog`, built once; `Catalog::builtin()` stays for
  callers that need their own copy.
- Behavior:
  - `writer/usage.rs`: `usage_app_id` and the process row upsert end in `RETURNING id` instead of a
    second `SELECT`. The upserts keep `last_ms=max(...)`, which always updates, so a row always
    returns. `write_usage`'s first insert, its `DELETE` and the deletes in `flush_usage_pending`
    use `prepare_cached`, as does the `next_seq` update in `writer/txn.rs`. Check the connection's
    statement cache holds the statements an ordinary batch uses (rusqlite's default is 16) and
    raise it where the writer connection is opened if it does not.
  - `reader.rs`: `Merge`, `SeriesMerge`, `gap_spans` and their helpers move to `reader/merge.rs`,
    with their tests.
  - `Catalog::shared()` replaces `Catalog::builtin()` where it only reads: `reader.rs:584`,
    `disk_io.rs:100`, `ipc/src/vitals.rs:99`, `session/src/source/recent.rs:176`,
    `remote/src/history_query/read.rs:92`.
  - `schema/settings.rs`: `MenuBarSettings`, `BarSettings`, `Readout`, `ReadoutSettings`,
    `ItemMode` and `ItemSettings` move to `settings/menu_bar.rs`, re-exported from the same paths.
  - Dead code out: `CRATE_NAME` in `schema/lib.rs`; `MirrorPolicy::auto_choice` if nothing calls it.
- Entry points: every path that writes a usage bucket (`Op::Usage`, sync import, prune and rolldown
  if they call `usage_upsert` or `usage_app_id`).
- Invalid inputs: an empty, NUL-holding or over-long app name is still the same error, before any
  statement runs.
- Mutations: return a new id for an app that already has a row; merge recent rows without their gaps.
- Out of scope: the SQLite schema, an id cache that outlives one bucket, `writer/mod.rs` splits,
  `reader/usage.rs` (lane a).
- Done when: `cargo test -p statglass-store -p statglass-schema -p statglass-ipc -p statglass-session`,
  `make bindings-check` and clippy pass.

#### Lane c brief: the tray loop and renderer, and settings shared per frame

- Goal: a frame reaching the tray copies no settings, and `tray::follow`, `tray::render::render`
  and `tray::model::build` each lose their `too_many_lines` expectation by being split.
- Interface: the settings owner keeps an `Arc<Settings>` and `settings()` returns it. The wire type
  `SettingsSnapshot` stays as it is.
- Behavior, all as now:
  - `tray/follow.rs`: the loop as a struct holding what the locals hold (items, status, series,
    readings, history, counters), one method per event: frame, status, settings changed, timer.
    Settings are read once per event. While the display is idle or the menu bar is off, a frame
    only counts as idle.
  - `tray/render.rs`: measuring (widths, gaps) in `render/layout.rs`, the graph kinds in
    `render/graphs.rs`, and text sizes that depend only on the scale worked out once per scale.
  - `tray/model.rs`: `build` moves to `model/build.rs`, with one function per kind of item. The
    order of items, the words for VoiceOver and the empty combined item stay.
  - Item ids and menu ids that are string literals in `tray/mod.rs` become constants.
  - The "attach the Docker recorder to the store" step is repeated in `state.rs` (two places) and
    `history/retry.rs`: one method. The clear-history sequence keeps its order and is not otherwise
    touched, since its order is a recovery invariant.
  - `ipc/src/live/registry.rs`: the `(Option<u32>, bool, bool, bool, bool)` in `Inner::applied`
    becomes a named struct.
  - `docker.rs`: the stream clones the snapshot only when it will send it.
  - Stale comment: `commands.rs` says `query_events` is not there; check and correct it.
- Entry points: every caller of `settings.settings()` in `src-tauri/src`; every path that builds or
  redraws tray items (frames, status, settings change, retry timer, pause, display wake).
- Check for pixels: before changing the renderer, write a throwaway test that hashes the RGBA of
  every frame the existing render tests build, at scale 1 and 2, and compare the hashes after. Do
  not commit it. Report the result.
- Mutations: keep the history when the display goes idle; draw a held frame while the display is
  idle; swap up and down in the rates graph.
- Out of scope: the `setImage:` path, pacing rules, moving the tray into a crate, windows and popover.
- Done when: `cargo test -p statglass -p statglass-ipc` and clippy pass.

#### Lane d brief: less work for hidden and unchanged views

- Goal: a hidden window stops asking for frames it will not get, a clock redraws only its own text,
  and dead components are gone.
- Behavior:
  - `stores/host-store.tsx`: the live session's `visible` and `onVisible` read only
    `document.visibilityState`, which stays "visible" in a hidden Tauri window, so the watchdog
    resubscribes while hidden. Use the transport's `windowVisible` and `onWindowVisibility` as well:
    visible means both say so. Until the native answer arrives, go by the document. A browser and
    the tests, whose mock says visible, behave as now.
  - `popover/route.tsx` calls `useNow(MINUTE_MS)` for the uptime, which redraws the whole popover
    once a minute. Move the clock to a small component that shows the uptime.
  - `OverviewHistoryChart` and `OverviewNetworkChart`: `React.memo` only if a render count shows
    the parent redrawing them with equal props; say what you measured.
  - `process-group-table/use-group-order.ts` sorts twice while rows are held. Sort the live rows
    only when no order is carried.
  - The selectors that parse series labels on every frame (`overview/_lib/selectors.ts` and
    others you find): parse once per layout if they do it per frame; report which.
  - `containers/_components/docker-surfaces.tsx` imports `PresentationProps` from the popover, which
    imports it back. The type moves to a file both can import, and the popover summary and the
    timeline lane become two files if nothing else ties them.
  - Dead code out, after checking `src`, `packages`, `apps/mobile` and `tests` for uses:
    `components/ui/scroll-area.tsx`, `CollectingNote`, `topRowsView`, `useCpuCores`, `useSelfCpu`,
    `POPOVER_CARD_SERIES`.
- Tests to add: a hidden native window with a visible document does not resubscribe, and starts
  again when shown (in `stores/host-store-regressions.test.tsx`); held rows keep their order (if not
  covered).
- Mutations: use only the native answer; ignore the native answer.
- Out of scope: visual changes, `packages/core` beyond `popover/series.ts`, mobile.
- Done when: `bun run test -- src/app packages/core`, `bun run typecheck` and `bun run lint` pass.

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
- Phase 2, cut from the plan: `Arc<str>` names in `NetApp`, which would save little, and
  `useHostRecentHistory`'s refetch delay, which the library works out again after every fetch, so
  it is not a bug. `ProcRow`'s names were cut too, then done after the lanes merged, because the
  allocation gate still counted them. Five tests changed one line each, for the type.
- Final review, two reviewers over the whole diff: no difference in the Rust crates, one in the
  frontend. A window could ask whether it was visible before macOS had registered its listener,
  miss being hidden, and stream on. The answer now waits for the listener. The other findings were
  missing tests, fresh catalogs where a shared one exists, and the tray's menu and clicks living
  with its loop. All applied, except the wording of the visibility log line, which a test pins, and
  tests for the network chart's memo and for labels parsed once per layout, which could only be
  seen by mocking internal modules.
- Fix review (Codex Astra): all nine fixed, one regression, a macOS-only import, fixed.
- The final CPU comparison found the store writer's thread at 0.079% against 0.018% on base. Lane
  b's `RETURNING id` was the cause: SQLite builds a temporary table each time such a statement runs.
  Two statements brought it back to base (0.021% against 0.022%). No gate had caught it:
  `make perf` prints the thread but only limits the total. Its baseline went from 0.25% to
  0.20% (0.165% and 0.191% measured), so the 0.295% that build used would now fail.
- Native check: the packaged bench build ran the tray, popover and onboarding scenarios with no
  warnings or crashes, and opening the popover moved the engine to its 1 s tick. The lid was closed, so
  nobody has looked at the native windows and `make bench` has not run.
- Screens: the comparison with the base build is 31 of 31 identical on most runs and differs on one
  screen, never the same one, on others. The base build compared with itself does the same in three
  of six runs.

## Follow-ups

- Nothing says at run time which mode the network collector opened in; the collect crate has no logger.
- The memory-pressure decoder exists twice (Rust and TypeScript) with different rules for unknown codes.
- The live test `live_traffic_off_the_reported_interfaces_is_not_charged` hangs at a Tailscale address
  on this Mac, before and after this change.
