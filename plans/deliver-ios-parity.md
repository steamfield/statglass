# Plan: iPhone and Mac parity

Skill: deliver. Profile: deliver. On resume, re-read shared/lane-dag.md before anything else.
plan_graph: /Users/riley/.claude/plugins/cache/claude-essentials/ce/6.3.0/shared/scripts/plan_graph.py
Started: 2026-12-12. Timebox: none. Landing branch: deliver/ios-parity.
Worktree: /Users/riley/Projects/statglass/.claude/worktrees/deliver-ios-parity
Gate: `/private/tmp/claude-501/s/809468823404/scratchpad/gate.sh <worktree>` (about 10 min). It is `.claude/delegate.md`'s iPhone gate with `mobile-check` run step by step minus `expo install --check` and `expo-doctor`, which fail on main because Expo published newer patch versions (not this branch's doing). Filtered tests: `bun run test -- <path>` (desktop and core, Vitest), `bun run --cwd apps/mobile test -- <path>` (jest-expo, never `bun test`), `cargo test -p <crate> <filter>`. Typecheck: `bun run typecheck` and `bun run --cwd apps/mobile typecheck`.
Commits: conventional commit subjects are enforced by the commit hook (`type(scope): subject`).
Runner: plain commands.
Worktree setup: `bun install --frozen-lockfile`.
Executors: Claude `builder` lanes on opus or sonnet (Agent tool, worktree isolation), and foreman runs on Codex `gpt-6.3-astra` or agy `gemini-4-neon`, each started with `--from <scaffold sha>` and a contract built from the lane brief plus `.claude/delegate.md`. A foreman lane's branch is `foreman/<run name>`; the orchestrator reviews its diff, commits if the run didn't, and runs `check-lane`.
Parallelism (owner, 2026-12-12): as many lanes at once as is reasonable, so the four-lane cap is raised to about seven for phases 2, 3 and 4, which own disjoint files.

## Spec

The iPhone app should look and feel the same as the Mac at phone size (`plan/rfc-ios-parity.md`, owner decisions 2026-12-11 and 2026-12-12). Phone charts read the same data source at the same point budgets as the desktop, use the desktop's chart geometry, the hosts list follows the global range on both apps, and the phone gets the desktop's states. The owner uses both apps daily.

In scope:
- RFC 4.1: phone module charts and host cards plot the live ring for rolling windows up to `RING_SPAN_MS`, history beyond and for fixed ranges; history fallback when the ring has no raw rows (compact demand); history head before the first ring sample; desktop bucket ladder (`plainBucketMs` + `brushBucketMs`, 1,200 cap, history `min(1200, 500)`); closed-bucket caching; bucket-edge refresh over 1 h; pin freezes the plotted window; Network `breakAtGaps = false` and mirror buckets; heatmaps at 60 columns; host cards at Overview caps.
- RFC 4.2 as a per-series overlay (owner, 2026-12-12): a new on-demand query returns the host's raw ring rows for one module's series since a time, gated by a negotiated feature; old hosts keep the 10 s refill. The overlay never enters the JS ring.
- RFC 4.3 geometry: CPU 220, GPU 200, Network 193, Power 220 on module pages; hosts row CPU 72, Memory `InlineBar` row, Network up and down separately, the Mac card's load, memory pressure and free disk lines; host page expanded cards 88 pt areas and 44 + 44 mirror.
- RFC 4.4: hosts list follows `PhoneSettings.chartWindowMs` with a `RangeControl`; bucket model `max(window/60, 10 s, summary period)`; running-average fold of summaries into the open bucket; refetch on bucket close; cache survives scroll-out over 1 h; the Mac's Hosts cards follow `general.chart_window`.
- RFC 4.5 states, each with a test.
- Units: the Mac sends its memory and network units in the pairing reply as an optional field; the phone stores them and formats with them. A phone paired without a Mac, or paired before this change, keeps decimal bytes and bytes/s.
- Phase 0 as a simulator-only benchmark (owner, 2026-12-12): a Node script measures per-tick chart math; numbers go in `perf-budget.json` under a new `mobile` section.

Out of scope: Disk, Containers, Processes and Timeline routes on the phone; touch range selection; min/max envelopes and peak readouts (decision 10); landscape and iPad; background refresh; offline mirror; units via Update from Mac (the bundle is positional and versioned; adding a field means a version bump old phones reject); device (iPhone 13 Pro) perf measurement.

Assumptions:
- The overlay horizon is the open window, at most `RING_SPAN_MS`, and it is fetched once per module page open and per range change, not on every tick.
- The host's ring holds raw rows at the host's actual tick (2 s when nobody watched, 10 s for IOReport series). The overlay sends what the ring has, with each row's interval; it never claims 1 Hz.
- `perf-budget.json` `mobile` thresholds are set from the phase 5 measurement at no more than the phase 1 baseline per tick for equal work.

Error model:
- History reads keep today's `CommandError` kinds (`remote_busy`, `remote_unreachable`, `remote_unsupported`, `internal`). A chart whose history read fails shows `HistoryNotice` (module pages) or a compact notice with retry (host cards), never an empty plot with no message.
- The series hook reports `{ source: "ring" | "history", loading, error }`. A ring with no raw rows is not an error: it selects history. History failing while the ring covers the window is not shown as an error on that chart.
- The overlay query maps an un-negotiated feature to `RemoteError::Unsupported` → `CommandError::RemoteUnsupported`; the hook then keeps the 10 s head silently. Any other overlay failure is logged with host and module and the chart keeps the head; it is never shown as a chart error, since the chart still has correct (coarser) data.
- `units` in the pairing reply decodes leniently (the `lenient`/`Unknown` pattern in `statglass-proto/src/query.rs:261-272`): an unreadable or unknown value reads as absent, so it can never fail a pairing the Mac has already authorized, and a future unit variant can't break older phones. A reply without readable `units` leaves the phone's stored units unchanged (pairing a Linux agent after a GiB Mac keeps GiB).
- The phone reads a stored `units` value leniently too: an invalid value is dropped, never thrown, because `readSettings` throwing resets every phone setting to defaults (`phone-settings.tsx:114-141, 214-222`).
- A settings write failure (debounced whole-state JSON) shows one alert per failing write ("Couldn't save settings. Changes may not be kept after StatGlass closes.") and retries with the next change; in-memory state is kept, since a revert would clobber newer edits.

## Contracts (scaffold commits)

Phase 1 scaffold:

    packages/core/src/chart-buckets.ts   MAX_CHART_POINTS, MIRROR_MAX_BARS, plainBucketMs, mirrorBucketMs, bucketCount: bucket widths shared by both apps; pure
    apps/mobile/src/data/history.ts      useHostHistory gains `cacheMs` (staleTime and gcTime), implemented in the scaffold
    packages/core/src/series-stats.ts    HEATMAP_COLUMNS exported

Phase 2 scaffold (written while phase 1 runs):

    apps/mobile/src/data/ring-buckets.ts   useRingBuckets twin: closed buckets cached on bucket close, open ones per tick
    apps/mobile/src/data/module-series.ts  useModuleSeries(host, keys, windowMs, opts): source rule, fallback, head stitch, ladder

Phase 3 scaffold: `apps/mobile/src/hosts/row-model.ts`, the row view model lane a produces and lane b renders (CPU series, memory fraction and label, network up and down series and figures, context lines from `HostVitals`).

Phase 4 scaffold: every struct literal of `PairReply::Approved` gains `units: None` (`statglass-session/src/pairing.rs`, `statglass-remote/tests/pairing.rs`, `statglass-proto/tests/handover_skew.rs`, `statglass-mobile/src/pairing/tests.rs`); a `units` seam on the pairing host read at approval time (like `set_handover`, `statglass-remote/src/pairing.rs:134`), None for the headless agent; `sessions/tests/mod.rs` registers the new test module; proto `Query::RecentSamples` / `Answer::RecentSamples`, feature constant, IPC request and reply types, `MobileCall` variant, `PairReply::Approved.units` and `PairedHost.units`, `make bindings`, `PhoneQueries.recentSamples` and the mock stub, the decision entries.

## Phases

### Phase 1: shared bucket widths, chart fixes and the baseline (MVP)

Scaffold: 68b57603

Demo: `bun run test -- packages/core/src/chart-buckets` passes; the desktop draws the same buckets as before; the phone CPU cores and thermal heatmaps show 60 columns at every text size; a pinned scrub reading on a module chart stays put while the chart updates; `bun apps/mobile/scripts/chart-bench.ts` prints per-tick baselines.
Test cases:
- plainBucketMs: raw interval while the window fits the cap (15 m, 20 m at 1 s); whole-interval widening (1 h at 1 s → 3 s, 1 h at 2 s → 4 s, 30 m at 1 s cap 500 → 4 s); 7 d at 5 s cap 500 → 1,210 s; window under one interval → interval; default cap 1,200; RangeError for non-positive or non-finite window or interval and cap below 1.
- mirrorBucketMs: 1 min at 1 s → 1 s; 30 m at 1 s → 15 s; 15 m at 1 s 40 bars → 23 s; default 120 bars; never above the bar cap and always a multiple of the interval; RangeError on bad inputs.
- bucketCount: rounds (30 m / 15 s → 120, 15 m / 23 s → 39); at least 1.
- Desktop: existing `live-mirror-chart.test.ts` and `use-window-series.test.tsx` stay green unchanged.
- Heatmaps: CPU cores and thermal history request 60 columns at fontScale 1 and 2; cells are no longer square.
- Pin: pinning a module chart reading and then delivering newer history keeps the readout's time and values and the plotted times; clearing the pin shows the newer data.
- Bench: runs under `bun`, prints JSON with ms per tick for the scenarios in its brief.

| Lane | Size | Owns files | Reads | Tests | Model | Status | Branch | Done when |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| a | S | packages/core/src/chart-buckets.ts, src/app/hooks/use-window-series.ts, src/app/hooks/use-module-series.ts, src/app/components/live-mirror-chart.tsx, packages/core/src/chart-buckets-regressions.test.ts | packages/core/src/chart-buckets.ts, packages/core/src/brush.ts | packages/core/src/chart-buckets.test.ts, src/app/components/live-mirror-chart.test.ts, src/app/hooks/use-window-series.test.tsx | codex gpt-6.3-astra | running | foreman/parity-1a | chart-buckets and desktop tests pass, typecheck clean |
| b | M | apps/mobile/src/module/module-chart.tsx, apps/mobile/src/module/chart-scrub.ts, apps/mobile/test/module/chart-pin.test.tsx | apps/mobile/test/helpers/module-screen.tsx, apps/mobile/test/module/cpu/cpu-page.test.tsx | | sonnet | running | deliver/ios-parity-1b | chart-pin tests pass, existing module tests green |
| c | S | apps/mobile/src/widgets/heat-matrix.tsx, apps/mobile/src/module/pages/cpu/core-load.tsx, apps/mobile/src/module/pages/power/thermal-history.tsx, apps/mobile/test/module/heatmap-columns.test.tsx, apps/mobile/test/module/cpu/cpu-page.test.tsx, apps/mobile/test/module/power/power-page.test.tsx, apps/mobile/test/widgets/heat-ring/heat-ring.test.tsx | packages/core/src/series-stats.ts, src/app/widgets/heat-matrix.tsx | | agy gemini-4-neon | running | foreman/parity-1c | heatmap tests pass, existing cpu and power page tests green |
| d | S | apps/mobile/scripts/chart-bench.ts, apps/mobile/tsconfig.node.json, perf-budget.json | packages/core/src/series-stats.ts, apps/mobile/src/data/card-window.ts | | sonnet | merged | deliver/ios-parity-1d | bench prints baselines; numbers recorded in perf-budget.json |

#### Lane a brief

- Goal: implement `packages/core/src/chart-buckets.ts` and move the desktop onto it, with no behavior change on the desktop.
- Interface: `MAX_CHART_POINTS = 1200`, `MIRROR_MAX_BARS = 120`, `plainBucketMs(windowMs, intervalMs, cap = MAX_CHART_POINTS): number`, `mirrorBucketMs(windowMs, intervalMs, maxBars = MIRROR_MAX_BARS): number`, `bucketCount(windowMs, bucketMs): number`, as stubbed in the scaffold.
- Behavior: `plainBucketMs` = `Math.ceil(windowMs / intervalMs / cap) * intervalMs`, but never below `intervalMs` (a window shorter than one interval returns `intervalMs`). `mirrorBucketMs` = `per * intervalMs` where `samples = max(1, round(windowMs / intervalMs))` and `per = max(1, ceil(samples / maxBars))`. `bucketCount` = `max(1, round(windowMs / bucketMs))`. These are today's desktop formulas (`use-window-series.ts:44`, `live-mirror-chart.tsx:23-35`).
- Entry points: `src/app/hooks/use-window-series.ts` (remove the local `MAX_CHART_POINTS`, import it and `plainBucketMs` from core; the brush composition `brush ? brushBucketMs(plainMs, interval) : plainMs` stays here); `src/app/hooks/use-module-series.ts` (imports `MAX_CHART_POINTS` from core now); `src/app/components/live-mirror-chart.tsx` (keep the exported `mirrorBuckets(windowMs, intervalMs, brush = false, maxBars = MIRROR_MAX_BARS)` with the same signature and results, implemented as `const plain = mirrorBucketMs(...); const bucketMs = brush ? brushBucketMs(plain, intervalMs) : plain; return { bucketMs, count: bucketCount(windowMs, bucketMs) }`; remove its local `MAX_BARS`). Grep for any other importer of `MAX_CHART_POINTS` from `use-window-series` and report it if it is outside Owns.
- Invalid inputs: `RangeError` with a message naming the argument when `windowMs` or `intervalMs` is not a finite number above 0, or `cap`/`maxBars` is below 1. `bucketCount` with a non-positive `bucketMs` throws `RangeError`.
- Mutations: plainBucketMs without the `intervalMs` floor; mirrorBucketMs using `floor` instead of `ceil` for `per`; the desktop's brush snapping moved into core (a `brush` parameter appearing in core is a failure of guard 3); `bucketCount` using `ceil`.
- Decisions already made: brush snapping stays in each app (RFC 4.1, `rules/shared-packages.md` guard 3); no `brush` parameter in core.
- Out of scope: any phone file; changing desktop chart behavior; render-count changes.
- Done when: `bun run test -- packages/core/src/chart-buckets src/app/components/live-mirror-chart src/app/hooks/use-window-series` passes and `bun run typecheck` is clean.

#### Lane b brief

- Goal: a pinned scrub reading freezes the module chart's plotted window until the pin clears, and `ModuleChart` stops rebuilding gap bands, annotations, ticks and the ceiling on renders where their inputs didn't change.
- Interface: `ModuleChart` (`apps/mobile/src/module/module-chart.tsx:227`) keeps its props (`ModuleChartProps`, `:48`); `useChartScrub(times, range, width)` (`chart-scrub.ts:11`) keeps its return shape `{ gesture, selection, slot, isPinned, clear, togglePin, handleAction, x }`.
- Behavior: "range change" below means a change of window length or of `rolling`, not the fresh `{fromMs, toMs}` that `useHistoryRange` produces every minute and on refetch (`history.ts:56-74`). While `isPinned`, `ModuleChart` renders from a snapshot of the `series`, `gaps`, `events`, `grid`, `range` and `nowMs` props taken at the moment of pinning; new props are held, not drawn, until the pin clears, then the latest props draw. The readout's time and values come from the snapshot. Unpinned scrubbing (pan) behaves as today. VoiceOver adjustable actions (`handleAction`) operate on the frozen times while pinned. `gapBandsModel(...)`, `annotationsModel(...)`, `valueTicks`, `timeTicks` and `chartCeiling` (`:265-280` and nearby) are memoized on their inputs.
- Entry points: pin (long-press `history-pin`), unpin (`clear`, long-press again, "Clear pin" button), `handleAction` activate, range change (a range change while pinned clears the pin and draws the new range), host change (component remount; nothing to keep), loading → loaded transition while pinned (keep the snapshot).
- Invalid inputs: pin with empty `times` does nothing; a snapshot whose `selection` is no longer in the new data after unpin falls back to no selection.
- Mutations: snapshot taken but readout reads live props; pin cleared on every prop change; range change while pinned keeps the old range; memo dependencies missing `range` (stale ticks after a range change).
- Tests (lane writes, in `apps/mobile/test/module/chart-pin.test.tsx`, through `openModule`, `setModuleClock` and `watchHistory` from `test/helpers/module-screen.tsx` and the mock transport, never `jest.mock` of hooks): pin then refetch newer history keeps readout text; clear pin shows newer data; range change while pinned clears the pin; pin with no data is a no-op.
- Decisions already made: pin freezes the window (RFC 4.1, section 7 "pinning freezes the window").
- Out of scope: point markers and bucket-width text in the readout (phase 6); the Network chart's own scrub (`network/history-chart.tsx`); data source changes.
- Done when: `bun run --cwd apps/mobile test -- test/module` passes and `bun run --cwd apps/mobile typecheck` is clean.

#### Lane c brief

- Goal: the CPU cores and thermal heatmaps use the desktop's 60 columns with rectangular cells, so the column count no longer shrinks with Dynamic Type.
- Interface: `HEATMAP_COLUMNS` (60) from `@core/series-stats` (`packages/core/src/series-stats.ts:186`). The phone `HeatMatrix` (`apps/mobile/src/widgets/heat-matrix.tsx:61`) keeps its props.
- Behavior: `core-load.tsx` and `thermal-history.tsx` request `{ columns: HEATMAP_COLUMNS }` from `useHostHistory` once laid out (width > 0), instead of `squareCellColumns(...)`. `HeatMatrix` draws cells `plotWidth / columns` wide and `CELL_HEIGHT` (10) tall, with the existing gap rule; the square-growing `MAX_CELL_HEIGHT` logic goes. Remove `squareCellColumns` and `MAX_CELL_HEIGHT` once unused; keep `scaled` and `HeatColumns` (still used for side columns).
- Entry points: both pages' column computation and history width; `HeatMatrix` cell geometry; Dynamic Type changes (fontScale) must not change the request; layout before measure (width 0) still requests nothing.
- Invalid inputs: history returning fewer columns than asked (merged buckets) draws the columns it got across the plot width; zero rows draws the existing empty state.
- Mutations: column count still derived from width; fontScale still feeding the request; cell height still `max(CELL_HEIGHT, cellWidth)`.
- Tests (lane writes `apps/mobile/test/module/heatmap-columns.test.tsx` with the shared helpers and mock transport): the CPU cores heatmap's history request has `max_points` 60 at fontScale 1 and at a large fontScale; same for thermal history.
- Out of scope: the thermal time axis (phase 6); history source changes.
- Done when: `bun run --cwd apps/mobile test -- test/module` passes and `bun run --cwd apps/mobile typecheck` is clean.

#### Lane d brief

- Goal: a Node benchmark of per-tick chart math, run with `bun apps/mobile/scripts/chart-bench.ts`, and its baseline recorded in `perf-budget.json`.
- Interface: `apps/mobile/tsconfig.node.json` includes the script so `bun run --cwd apps/mobile typecheck` checks it (today it includes only `*.mjs`, `:18`). The card path's `ringBuckets` is private and React-bound, so the bench re-implements it in a few lines from `card-window.ts:53-77` and says so. The script imports only `@core/*` modules (`live-state`, `series-stats`, `history-grid`) and pure phone code with no React Native imports; it prints one JSON object `{ scenario: { msPerTick, ticks } }`.
- Behavior: builds a synthetic ring (`HostLive` via `reduceLive` from frames, 1 s interval, `PHONE_LIVE_SERIES`-sized layout, 1 h of rows) and measures, over 300 ticks each after a 30-tick warmup, median ms per tick for: `hostCardsRecompute` (today's card path: for each of 4 keys, visit a 15 m window into 60 slots every tick, as `card-window.ts` `ringBuckets` does), `moduleRawWindow15m` (`seriesWindow` for one key over 15 m), `bucketAveragesClosed1h` (`bucketAverages` over 1 h at 3 s buckets for 4 keys, computed once, plus `liveBucketCount` open buckets per tick), and `historyGrid90` (a 90-point `historyGrid` per tick). Adds `"mobile": { "_doc": "...", "chartTickMs": { <scenario>: <baseline ms rounded up to 0.05> } }` to `perf-budget.json` with a `_doc` saying these are Node measurements on the dev Mac, a proxy for JS-thread cost, not device numbers.
- Entry points: none besides the script.
- Invalid inputs: none; the script takes no arguments.
- Mutations: n/a (no tests); the brief's numbers must come from running the script, quoted in the report.
- Out of scope: Makefile targets, device or simulator measurement, changing app code.
- Done when: `bun apps/mobile/scripts/chart-bench.ts` prints all four scenarios, `bunx biome check apps/mobile/scripts` is clean, and `perf-budget.json` parses (`node -e "JSON.parse(require('fs').readFileSync('perf-budget.json'))"`).

### Phase 2: the phone series source

Demo: a 15 m CPU module page in the simulator draws 1 Hz after open with a history head before; compact demand shows the history grid.
Depends on: phase 1

| Lane | Size | Owns files | Reads | Tests | Model | Status | Branch | Done when |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| a | L | apps/mobile/src/data/ring-buckets.ts, apps/mobile/src/data/module-series.ts, apps/mobile/src/data/history.ts, apps/mobile/src/module/pages/cpu/index.tsx, apps/mobile/test/data/module-series-regressions.test.tsx | | | opus | pending | | |

### Phase 3: hosts list follows the range, on both apps

Demo: the phone hosts list has a range control; 5 m and 7 d rows draw; the Mac's Hosts cards follow the dashboard range.
Depends on: phase 1

| Lane | Size | Owns files | Reads | Tests | Model | Status | Branch | Done when |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| a | M | apps/mobile/src/data/sparkline-model.ts, apps/mobile/src/data/host-sparkline.ts, apps/mobile/src/data/hosts.ts, apps/mobile/src/hosts/hosts-list.tsx, apps/mobile/src/app/(hosts)/index.tsx, packages/core/src/mock/host-history.ts, packages/core/src/mock/demo-hosts.test.ts, apps/mobile/test/hosts/hosts-list.test.tsx, apps/mobile/test/hosts/row-range.test.tsx | | | opus | pending | | |
| b | M | apps/mobile/src/hosts/host-row.tsx, apps/mobile/src/hosts/row-context.tsx, apps/mobile/test/hosts/host-row-layout.test.tsx | | | codex gpt-6.3-astra | pending | | |
| c | M | src/app/hooks/use-host-recent-history.ts, src/app/hooks/use-host-recent-history.test.tsx, src/app/routes/dashboard/hosts/_components/host-metric-lane.tsx, src/app/routes/dashboard/hosts/_components/host-metric-lane.test.tsx, src/app/routes/dashboard/hosts/_components/host-card.tsx, src/app/routes/dashboard/hosts/_components/host-cards.tsx, src/app/routes/dashboard/hosts/_components/host-memory-meter.tsx | | | codex gpt-6.3-astra | pending | | |

### Phase 4: 1 Hz overlay on the wire, and units in the pairing reply

Demo: `cargo test -p statglass-proto --test recent_samples_skew` and the facade test return raw ring rows for a requested series; a phone paired with a Mac set to GiB stores GiB.
Depends on: phase 1

| Lane | Size | Owns files | Reads | Tests | Model | Status | Branch | Done when |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| a | M | crates/statglass-remote/src/host_queries.rs, crates/statglass-remote/src/scope.rs, crates/statglass-remote/src/host_server.rs, crates/statglass-proto/tests/recent_samples_skew.rs | | | codex gpt-6.3-astra | pending | | |
| b | M | crates/statglass-session/src/calls.rs, crates/statglass-session/src/source/queries.rs, crates/statglass-mobile/src/sessions/samples.rs, crates/statglass-mobile/src/sessions/commands.rs, crates/statglass-mobile/src/sessions/tests/samples.rs | | | opus | pending | | |
| c | S | apps/mobile/src/transport/native-transport.ts, apps/mobile/src/transport/envelope.ts, packages/core/src/mock/recent-samples.ts, packages/core/src/mock/recent-samples.test.ts, packages/core/src/query-keys.ts | | | sonnet | pending | | |
| d | M | crates/statglass-remote/src/pairing.rs, crates/statglass-mobile/src/pairing.rs, crates/statglass-proto/tests/pairing_units_skew.rs, src-tauri/src/pairing.rs, apps/mobile/src/data/display-units.ts, apps/mobile/src/data/phone-settings.tsx, apps/mobile/src/pairing/flow.ts | | | agy gemini-4-neon | pending | | |

### Phase 5: every chart on the series source, desktop geometry

Demo: all module pages and host page cards draw from the series source at desktop heights; screenshot pairs against the desktop.
Depends on: phase 2

| Lane | Size | Owns files | Reads | Tests | Model | Status | Branch | Done when |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| a | M | apps/mobile/src/module/pages/gpu/, apps/mobile/src/module/pages/memory/, apps/mobile/src/module/pages/power/index.tsx, apps/mobile/src/module/pages/battery/ | | | sonnet | pending | | |
| b | M | apps/mobile/src/module/pages/network/ | | | opus | pending | | |
| c | M | apps/mobile/src/data/live-stream.ts, apps/mobile/src/data/card-window.ts, apps/mobile/src/cards/, apps/mobile/src/host/live-card.tsx | | | opus | pending | | |

### Phase 6: states, and the overlay on the chart

Demo: host cards show history and read-failure notices; scrub shows markers and bucket width; a module page on a new host draws 1 Hz back to the start of a 15 m window.
Depends on: phase 4, phase 5

| Lane | Size | Owns files | Reads | Tests | Model | Status | Branch | Done when |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| a | M | apps/mobile/src/data/module-series.ts, apps/mobile/src/data/samples-overlay.ts | | | opus | pending | | |
| b | M | apps/mobile/src/cards/, apps/mobile/src/host/live-card.tsx, packages/core/src/read-failure.ts | | | sonnet | pending | | |
| c | M | apps/mobile/src/module/module-chart.tsx, apps/mobile/src/module/module-frame.tsx, apps/mobile/src/module/pages/network/history-chart.tsx, apps/mobile/src/module/pages/battery/battery-day.tsx, apps/mobile/src/module/pages/power/thermal-history.tsx, apps/mobile/src/module/events-list.tsx | | | agy gemini-4-neon | pending | | |
| d | S | apps/mobile/src/settings/, apps/mobile/src/data/phone-settings.tsx, apps/mobile/src/handover/update-selection.tsx, apps/mobile/src/pairing/screens/preview.tsx | | | codex gpt-6.3-astra | pending | | |

### Phase 7: the Mac's units everywhere on the phone

Demo: a phone paired with a GiB, bits/s Mac shows GiB and bits/s on the hosts list, host page and module pages.
Depends on: phase 3, phase 6

| Lane | Size | Owns files | Reads | Tests | Model | Status | Branch | Done when |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| a | M | apps/mobile/src/hosts/host-row.tsx, apps/mobile/src/data/sparkline-model.ts, apps/mobile/src/host/live-card.tsx, apps/mobile/src/module/pages/memory/, apps/mobile/src/module/pages/network/, apps/mobile/src/data/processes.ts | | | sonnet | pending | | |

## Log

- 2026-12-12 plan critique (opus): all eight findings held and were applied: lenient `units` decode and unchanged-on-absent (1); the units seam and `src-tauri/src/pairing.rs` ownership (2); lenient stored units and a write-failure model that matches the debounced whole-state write (3); `review: lane` on 4 a, 4 b, 4 d (4); `cacheMs` now sets staleTime too (5); `HEATMAP_COLUMNS` exported in the scaffold, bench in `tsconfig.node.json` (6); `sessions.rs` not `sessions/mod.rs`, test registration and `PairReply` literals in the phase 4 scaffold (7); phase 3 row-model scaffold, pin clears on window-length change only (8).

- 2026-12-12: scaffold deviation, accepted for speed: phase 1 UI lanes (b, c) write their own tests from the test-case list instead of a scaffold-written read-only file; the orchestrator reads them against the list before merge. Core chart-bucket tests are scaffold-written and read-only.
- 2026-12-12: the gate drops `expo install --check` and `expo-doctor`; both fail on main today because Expo published newer patch versions.

- 2026-12-12 lane 1/c asked to update three existing tests that assert square cells (cpu-page, power-page, heat-ring); added them to its Owns, since the brief changes that behavior.

## Follow-ups
