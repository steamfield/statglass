# RFC: StatGlass for iPhone, parity with the Mac

Status: Draft, 2026-12-11, revised after a devil's-advocate review. Research: a read-only Codex
(gpt-6.3-astra) audit of `apps/mobile` against the desktop, spot-checked against the code by the
orchestrator.

## 1. Problem

The iPhone app shows the same hosts and the same measurements as the Mac, and it reads worse.
The owner uses both daily and named four symptoms: spikes are hard to see, RAM on the hosts list
is a line where the Mac shows a bar, charts are short, and the hosts list has no range control
of its own and ignores the one the detail screens use.

The goal set on 2026-12-11 is parity: the phone should look and feel the same as the Mac at
phone size. That changes how earlier phone decisions read. `plan/rfc-ios-polish.md` modelled the
phone on the popover, a compact live surface, and then the global chart window
(`PROGRESS.md`, 2026-11-27) stretched popover-sized charts across ranges up to seven days. Most of
the gap is that mismatch. The phone's screens now behave like the dashboard (selectable history)
while drawing like the popover (60 slots, 40 to 52 pt tall).

## 2. What the audit found

### 2.1 Resolution is a data-source problem, not a rendering one

At the default 15 minutes, the desktop CPU chart draws 900 one-second samples. The phone's CPU
module chart draws 90 ten-second averages, and the host page's CPU card draws 60 averaged slots.
The phone has three chart paths and none of them matches the desktop's:

| Phone surface | Source | Points at 15m | Desktop reference | Points at 15m |
|---|---|---:|---|---:|
| Module page (`useModuleHistory`, `data/history.ts:221`) | Stored history only, `max_points = clamp(width/2.5, 30, 200)` | 90 (10 s) | Dashboard module (`useModuleSeries`) | 900 (1 s ring) |
| Host page card (`data/card-window.ts`) | Ring averaged into 60 slots (48 for Network), history before the ring | 60 (15 s) | Popover card (60 s live window) / Overview | 60 / up to 1,200 |
| Hosts list row (`data/host-sparkline.ts`) | One 30-minute history read sized for a third of the screen, then 5 s summaries | 36 distinct (50 s) at open | Hosts card (`use-host-recent-history.ts`) | 61 (10 s, over 10 min) |

Three specific defects sit inside that table:

1. Module charts never use the live ring, even at 5 minutes, although the page holds a full 1 Hz
   subscription. A one-second spike moves the headline figure and never reaches the chart at full
   height. The chart also stands still between history refreshes (30 s cache, 1 min clock).
2. The hosts list budgets its history read for three side-by-side columns
   (`hosts/hosts-list.tsx:37`, `(screenWidth - 74) / 3`), but the row now draws its charts at full
   card width. On a 390 pt screen it asks for 42 points and gets 36 fifty-second buckets.
3. Network module charts drop any bucket that touches a gap (`historyGrid` with the default
   `breakAtGaps = true`); the desktop keeps the measured part and overlays the band.

Rust is not the bottleneck for what is stored. The engine keeps min, max and average per bucket,
the store merges them correctly, and the mobile facade already returns all three
(`statglass-mobile/src/sessions/history.rs:31-71`). `historyGrid` in `packages/core` projects only
`avg`, which is also what the desktop's module charts draw (design system, Chart rules: module
plots keep average lines; envelopes stay in Timeline and container history).

One real limit is upstream of both clients. When a session opens, its ring is refilled from the
host's recent 10-second rows (`statglass-session/src/source/recent.rs`, D-159), so the stretch
before the phone connected is 10 s data even though the host itself holds an hour of 1 Hz samples.
The Mac hides this because it stays connected to its hosts all day; the phone connects when you
open the app. Section 4.2 covers it.

### 2.2 Geometry was copied from the popover, not the dashboard

| Plot | Phone | Desktop equivalent | Desktop |
|---|---:|---|---:|
| Hosts-list CPU | 36 | Hosts card CPU | 72 |
| Hosts-list Memory | 36 pt sparkline | Hosts card `HostMemoryMeter` (`InlineBar`, row layout) | bar |
| Module CPU total | 160 | `DASHBOARD_CHART_HEIGHT` | 220 |
| Module GPU utilization | 160 | GPU usage card | 200 |
| Module Network | 161 | `LiveMirrorChart` | 193 |
| Module System power | 160 | `DASHBOARD_CHART_HEIGHT` | 220 |
| Memory, swap, GPU power, battery | 160 / 110 / 140 / 140 | same | same |
| CPU core and thermal heatmaps | 21 / 18 / 14 columns (square cells) | Heat matrix | 60 columns |

The heights are literals in each phone page. The desktop values are literals too, in
`src/app/widgets/chart-frame.tsx` and the individual cards. Nothing ties them together, so they
drifted.

### 2.3 The range is already global, except where it isn't

`PhoneSettings.chartWindowMs` is one persisted, app-wide window that the host pager and all six
module pages share. The hosts list is the exception: `SPARKLINE_MS = 30 min` is a constant
threaded through its query, summary retention, slot count, Network grouping and accessible text.
Swapping in the setting naively breaks at long ranges, because the list plots onto a five-second
grid: seven days would be 120,961 slots per series per visible host.

The desktop has the same exception. Its Hosts cards use a fixed ten-minute window and ignore
`general.chart_window`. Parity in the direction the owner asked for (the list follows the global
range) means changing the Mac too; see section 6.

### 2.4 Other gaps

The full table with evidence is in the research hand-off (`foreman result ios-ux-gaps`). The ones
this RFC takes on, ranked for a daily user:

| Screen | Gap | Severity |
|---|---|---|
| Host page, cellular | With cellular live updates off, demand drops to compact; compact frames carry `held` values and empty raw `values`, the ring reads raw values, and the card prefers ring slots even when null. Inferred: charts go blank while figures update. Needs a device check. | High |
| Host page | A failed first history read leaves the older part of a card empty with no error or retry. Module pages have `HistoryNotice`; cards don't. | High |
| Host page | No "Sensor read failed" / last-good-reading notice when one collector stops while the connection stays live (popover has it via `use-read-failure`). | High |
| Module pages | Live headline figures and history charts sit together with no note about their different time bases; the desktop has one. Mostly fixed by 4.1. | High |
| Network | Partially measured buckets touching a gap are dropped (2.1). | High |
| Hosts list | Network headline sums up and down; the Mac shows each direction. The Mac also shows load, memory pressure and free disk context. | Medium |
| Host page | Compact Power has figures but no 14 px power trace or battery meter, unlike the compact popover card. | Medium |
| Host page | Expanded Network card lacks the popover's LAN/public address lines. | Medium |
| Module scrub | Readout lacks the desktop hover's per-series point markers, bucket resolution and gap context; the pinned cursor can't be dragged. | Medium |
| Power & Sensors | Embedded battery chart is always 24 h, ignoring the global range; the desktop's follows it. Thermal heatmap has no time axis. | Medium |
| Units | The phone always formats memory in decimal bytes and rates in bytes/s. A Mac set to GiB or bits/s shows different numbers for the same host. | Medium |
| Settings | A failed settings write keeps the new value in memory and silently reverts on relaunch; the desktop reports it. | Medium |
| Update from Mac | Removing a host there skips the destructive confirmation that Settings uses. | Medium |
| Events | Truncated event lists (server clamp of 200) show no indication. | Medium |
| Memory | Swap's 100 MB floor is hard-coded decimal; the desktop follows the memory unit. | Low |
| Network | Scrub timestamp isn't tabular, so digits shift while scrubbing. | Low |
| Pairing | "Code expired" shows while Confirm stays enabled. | Low |

## 3. Goals and non-goals

Goals. Every phone surface names a desktop reference surface and matches its data source, point
budget, chart geometry (scaled to width only), widget variants, states and copy. A difference is
allowed only when it is listed in section 7 with the phone-specific reason. The mapping:

| Phone surface | Desktop reference |
|---|---|
| Hosts list row | Dashboard Hosts card |
| Host page cards | Dashboard Overview cards (selectable range), with popover card anatomy for compact density |
| Module pages | Dashboard module routes |
| Scrub and pin | Dashboard chart hover |
| Settings that change numbers (units) | The Mac's display settings |

Non-goals (owner, 2026-12-12): Disk, Containers, Processes and Timeline routes, brush or touch
range selection and per-app history tables, because the phone is for monitoring, not
investigation. Also out: landscape and iPad, background refresh and an offline mirror (D-154).
Min/max envelopes and peak
readouts on module charts are out too (decision 10).

## 4. Design

### 4.1 One series source for module charts and host cards

The phone gets a `useModuleSeries` twin with the desktop's rule: rolling windows up to
`RING_SPAN_MS` (1 h) plot the live ring, and longer or fixed windows read stored history. Two
phone-specific rules sit on top of it.

The first is a history fallback. The ring is the source only while it holds raw rows for the
window. With "Live updates on cellular" off, demand is compact. Compact frames carry `held` values
and no raw `values`, and the session never refills the ring, because `refill_ring_from_recent`
returns early without detail interest (`statglass-session/src/source/recent.rs:128`). Today's
history-only charts work on cellular. A ring-only rule would blank every module chart there. So
the source is the ring when the ring has raw rows covering the plot, and history otherwise: under
compact demand, before the first frame, and after a refill times out. A test pins it: compact
frames only, and the module chart shows the history grid.

The second is a history head. The desktop doesn't stitch. `useModuleSeries` returns ring data and
`ringLoading` while the ring fills, because the Mac's ring is usually full. The phone's ring
starts when the page opens, so the part of a short window before the first ring sample comes from
history. It is stitched by bucket as `card-window.ts` does today. That is a phone-only behavior,
listed in section 7. The stitch draws 10 s history inside 1 to 3 s ring buckets, so each stored
value repeats across several slots. That is honest about the data, since the ring never had
those seconds, and it is the same at every range.

Bucket widths and point counts follow the desktop. Area charts use `MAX_CHART_POINTS` (1,200)
and the brush ladder (`brushBucketMs` from `@core/brush`). The phone composes the ladder itself,
so a 1 h chart draws 720 five-second points on both apps, not 720 on the Mac and 1,200 on the
phone. Network uses the desktop's mirror-bucket rule with up to 120 bars. History replies are
capped by the remote server at 500 points per series (`statglass-remote/src/history_query.rs:13`),
so long ranges request `min(desktop cap, 500)`. That still draws more than one point per two
device pixels at 3x.

What is shared stays small. The bucket math is already in `@core/series-stats` (`bucketAverages`,
`bucketIndex`, `liveBucketCount`), `@core/live-state` (`windowSlots`, `visitWindow`) and
`@core/brush`. The desktop's remaining composition is three lines (`use-window-series.ts:43-52`).
This RFC adds one pure function, `plainBucketMs(windowMs, intervalMs, cap)`, plus the
mirror-bucket math with its `brush` parameter removed (`mirrorBuckets` in
`live-mirror-chart.tsx` takes it today). Brush snapping stays in each app's composition, and the
stitch stays in `apps/mobile`. A shared model with `brush`, `stitch` or cap options would be a
flagged model, which `rules/shared-packages.md` guard 3 forbids.

Long ranges refresh like the desktop. Over an hour, the desktop moves its history key once per
displayed bucket (`useOpenEdge`, `use-history-series.ts:29-35`). The phone moves its clock once a
minute and refetches after 30 s (`history.ts:67,161`). The phone switches to the bucket-edge rule,
so a 3 h chart's right edge moves every 10 s, not every minute.

Pinned scrub on a moving chart. The scrub cursor is a timestamp (`chart-scrub.ts:16-26`). On a
ring chart a pinned reading slides left each second and then falls off the left edge, and
VoiceOver's adjustable value changes on every tick. Pinning freezes the plotted window until the
pin clears, as hovering does on the desktop while the pointer is still.

Network module history calls `historyGrid(..., breakAtGaps = false)` like the desktop's
`use-module-buckets.ts:12`. That keeps partial buckets and overlays the gap. Heatmaps drop square
cells for the desktop's 60 columns with rectangular cells, so the column count no longer shrinks
with Dynamic Type. The rows still grow.

Host page cards use the same source with Overview's caps instead of 60/48 slots. That change
lands in this phase, not with the geometry, so its cost is measured once.

Cost. The phone's per-tick chart work isn't cached today. `card-window.ts` re-visits the whole
window for every key on every tick (`ringBuckets`, `:53-77`, called at `:175`). The desktop only
recomputes closed buckets when a bucket closes (`useRingBuckets`, `src/app/hooks/use-ring.ts:84-98`).
The phone hook must do the same, using `bucketAverages` and `liveBucketCount`. `ModuleChart`
must also stop rebuilding `times`, gap bands and annotations on each render. The budget is a
number in `perf-budget.json`: JS-thread milliseconds per tick and dropped frames during a scroll.
It is measured on the registered iPhone 13 Pro, not the simulator, in two scenarios: a 15 m
module page, and the host page with every card at Overview caps. If the paths miss the budget,
the fallback is min/max-preserving decimation to one point per 1 to 2 pt in the shared model. It
keeps a one-second spike visible, which plain decimation at 900 points on a 1,080-pixel plot
would not.

### 4.2 Host-served 1 Hz backfill (one-way door, separate decision)

With 4.1 the phone has 1 Hz data from the moment a page opens, and 10-second rows before that.
That matches what the Mac shows for a remote host it just connected to. It doesn't match the Mac's
everyday experience, because the Mac stays connected all day.

Closing that needs the host to refill the ring from its own 1 Hz engine ring instead of 10-second
rows. `plan/architecture.md` lists the wire format as a one-way door, so this RFC doesn't decide
it. Several constraints shape the decision entry:

- The rings are row-shaped. A series a row didn't measure is `NaN`, which reads as a gap
  (`packages/core/src/live-state.ts:57-66`). Backfilling 1 Hz rows for only the focused module's
  series would leave every other card full of gaps when you go back to the host page. Either the
  refill covers the full live projection (`PHONE_LIVE_SERIES`), or the subset arrives as a
  separate per-series overlay that the chart reads and the ring never sees.
- The refill runs once per stretch of live detail (`recent.rs:117-131`), so moving from CPU to GPU
  doesn't ask again. A subset design needs a refill per module page.
- Two five-minute horizons are hard-coded: the session's request (`now - 300_000`,
  `recent.rs:55-58`) and the JS ring's backfill (`PHONE_BACKFILL_MS`,
  `apps/mobile/src/data/live-subscription.ts:11`). `prepareCatchUp` clears the TS ring after a
  longer absence (`packages/core/src/live-session.ts:90-104`). The decision names both. 1 Hz on
  the wire changes nothing if JS still keeps five minutes.
- Cost is measured end to end: bytes on SSH, the JSON across UniFFI and the Expo event bridge,
  and decode time on the JS thread, for an hour of the chosen projection.
- A capability bit keeps older hosts on today's 10 s refill.

### 4.3 Geometry: the desktop values, chosen by the phone

The phone's module chart heights move to the desktop's: CPU 220, GPU 200, Network 193, Power 220.
The rest are already equal. The values stay in `apps/mobile`. `rules/shared-packages.md` keeps
layout and spacing per platform, and `rules/mobile/expo.md` says not to copy desktop pixel values
blindly. On a 360 pt plot, 220 pt gives a different aspect ratio than on a wide dashboard card.
The heights above are a deliberate phone decision that happens to match. They get checked in the
simulator for slope and scroll length before they are fixed, and a value that reads worse at
phone width goes in section 7. Drift is caught by the screenshot pairs and the design-system
column in 4.6, not by a shared literal.

The hosts list changes as follows:

- The CPU plot goes from 36 to 72 pt, the Mac lane height.
- The Memory sparkline becomes the `InlineBar` row the Mac's `HostMemoryMeter` uses.
  `apps/mobile/src/widgets/inline-bar.tsx` already sits over the shared model.
- Network shows up and down separately, as the Mac's card does.

Host page expanded cards move to Overview's 88 pt areas and 44 + 44 pt mirror. Compact cards keep
the popover's 14 to 15 pt.

- The row also gets the Mac card's context lines: load average, memory pressure and free disk
  (owner, 2026-12-12). The row grows by those lines; heights come from the Mac card, scaled to width.

### 4.4 The hosts list follows the global range

The hosts header gets the same `RangeControl` as the host pager and module pages, bound to
`PhoneSettings.chartWindowMs`. Changing it anywhere changes it everywhere.

The row keeps compact demand. A list of many hosts shouldn't hold full 1 Hz sessions
(`rfc-ios-polish.md` section 4.8). Summaries are `held` instants: one 1 s reading per summary
period, not an average (`host-sparkline.ts:108-111`). The period is at least 5 s, and longer when
the host samples slowly (`host-sparkline.ts:90`). The row model is built around that:

- Bucket width is `max(window / 60, 10 s, summary period)`. At 5 m that gives 30 buckets of 10 s.
  The stored tier is never drawn into slots finer than it is, and a summary lands in every
  bucket. At 15 m a bucket is 15 s, and at 7 d it is 2.8 h.
- Summaries fold into the open bucket as a running average, merged with that bucket's stored
  partial value. Retention is the open bucket only, not the window (`appendSummary` would hold
  120,960 entries at 7 d).
- When a bucket closes, the row refetches history for it. That is cheap with the cache below, and
  it is how the Mac's card stays current (`refetchInterval`, `use-host-recent-history.ts:58`). It
  also replaces summaries that might have missed a one-second spike with the stored bucket's
  average and max.
- The row's history cache survives the row scrolling out of view at ranges over an hour. Today it
  is dropped (`host-sparkline.ts:61-64`), which at 7 d would mean re-reading a week per host over
  SSH on every scroll back.

Everything `SPARKLINE_MS` fed moves to the setting: query key and bounds, gap bands, Network
grouping, the accessible "last N" text (via `windowLabel`), and the mock's special case in
`packages/core/src/mock/host-history.ts`.

The Mac's Hosts cards change to follow the window too (decision 3). That is more than a constant.
`ChartWindow` can be a fixed range and runs to 90 days (`chart-range.ts:11`). The query hard-codes
`tier: "s10"` and a 10 s refetch (`use-host-recent-history.ts:52,58`), and `HostMetricLane`
hard-codes its `-10m` ticks and "last 10 minutes" label (`host-metric-lane.tsx:65,112`). The
desktop change uses `tier: "auto"`, the same bucket-close refetch, and labels from the window.

### 4.5 States and smaller gaps

These go in one phase after the structural work, each with a test:

- Host card history failure gets a compact `HistoryNotice` with retry.
- Collector read failure gets the popover's notice through `@core/read-failure`, which is already
  shared.
- Compact Power gets the 14 px system-power trace and the battery meter.
- Expanded Network shows the address lines.
- Scrub shows a point marker per series and the bucket width in the readout ("15 s avg"), as the
  desktop hover does.
- The embedded battery chart follows the global range. The thermal heatmap gets a time axis.
- Units: the phone reads the Mac's memory and network unit settings during pairing and handover
  (owner, 2026-12-12), and the swap floor follows them. A phone paired without a Mac keeps today's
  decimal bytes and bytes/s.
- A settings write failure reverts and says so, as the desktop does.
- Removing a host from Update from Mac uses the Settings confirmation.
- Truncated event lists say so.
- The desktop's live-versus-history note appears on phone module pages wherever 4.1 leaves a
  history plot: ranges over an hour, and the cellular fallback.
- The Network scrub timestamp becomes tabular. Pairing Confirm is disabled once the code expires.

The cellular card path moves out of this list into phase 0 (section 5), because phase 1 depends
on what it finds.

### 4.6 Keeping it at parity

Parity drifts back without a check, so this RFC adds two:

1. A parity screenshot pair per surface: the browser dev server on the mock transport at 375 px
   width next to the simulator on demo data, in the same scenario. The `ios-simulator` skill gains
   a step that takes both and puts them side by side. `rules/verification.md` already asks for
   screenshot comparison; this names the counterpart.
2. `plan/design-system.md` gets a "Phone" column in its screen map. It names each phone screen's
   desktop reference, the phone's chart heights, and the allowed differences from section 7.

## 5. Phases

| Phase | Scope | Layers | Exit |
|---|---|---|---|
| 0 | Device check: cellular with live updates off, on the module page and the host page; record today's per-tick JS cost as the baseline | iPhone 13 Pro, release build | Findings written into this RFC; perf baseline in `perf-budget.json` |
| 1 | 4.1 source rule with history fallback and head, desktop bucket ladder, closed-bucket caching, bucket-edge refresh over 1 h, frozen pin, host cards to Overview caps, Network gap handling, heatmap columns, the hosts-list width bug | `@core` `plainBucketMs` and mirror buckets, `apps/mobile/src/data`, module pages, host cards; desktop `use-window-series.ts` and `live-mirror-chart.tsx` move to the shared functions | Phone and desktop tests on the shared functions; compact-only test shows history; 15 m CPU is 1 Hz after open; budget met on device for both scenarios; desktop render-count tests and `make e2e-perf` green (guard 6) |
| 2 | 4.3 heights, Memory bar, Network directions, row context lines, host card geometry | `apps/mobile` pages and cards | Screenshot pairs for the hosts list, host page and every module page; height choices recorded in the design-system column |
| 3 | 4.4 global range on the hosts list, and the Mac's Hosts cards | `host-sparkline.ts`, `sparkline-model.ts`, `hosts-list.tsx`; desktop `use-host-recent-history.ts`, `host-metric-lane.tsx` | 5 m and 7 d row tests (bucket widths, bounded retention, refetch on close); cache survives scrolling at long ranges; range change carries across tabs |
| 4 | 4.5 states and smaller gaps | mostly `apps/mobile` | One test per item |
| 5 | 4.2 1 Hz backfill, after its decision entry | `statglass-proto`, `-session`, `-remote`, `-engine`, `apps/mobile` backfill horizon; codec skew tests | Old and new hosts both work; bytes on the wire, bridge JSON size and decode time measured |

Phases 0 to 3 address the owner's four symptoms and land first. Phase 5 doesn't depend on 2 to 4
and can run in parallel once it is decided.

## 6. Decisions this RFC asks for

1. Parity is the bar for the phone, and the desktop is the spec (owner, 2026-12-11). This is
   recorded as a D- entry that supersedes the popover-as-model direction in `rfc-ios-polish.md`
   section 3.
2. Host page cards follow Overview, not the popover, because they now cover selectable history.
3. The Mac's Hosts cards follow `general.chart_window`, matching the phone. For a fixed range they
   show that range without refreshing. Over 7 days they read the store's automatic tier, at
   Overview's caps.
4. Remote history's 500-point cap stays, and the phone requests `min(desktop cap, 500)`.
5. On cellular with live updates off, module charts show stored history, not 5 s held values.

Decided by the owner on 2026-12-12:

6. Disk, Containers and Processes stay off the phone. Parity covers the surfaces the phone has.
7. The hosts-list row carries the Mac card's load, memory pressure and free disk lines.
8. Units come from the Mac's display settings; the phone has no Units setting.
9. No touch range selection. The phone is for monitoring.
10. Downsampled charts follow the common convention: the bucket is sized from the range and the
    points the chart can draw, and each point is the bucket average, on both apps. No envelopes
    and no peak readout. Section 8 records the reasoning.

## 7. Allowed differences

| Difference | Reason |
|---|---|
| Scrub and pin by touch instead of hover; VoiceOver adjustable charts; pinning freezes the window | Input model |
| Range control in the navigation bar instead of a page toolbar | iOS layout |
| Plot widths and axis tick counts from the measured width | Screen size |
| Short-window charts stitch a history head before the first ring sample | The phone's ring starts when the page opens; the Mac's is usually full |
| Module charts read history on cellular with live updates off | Compact demand carries no raw samples |
| Hosts-list rows use summaries every 5 s or more, folded into buckets of at least 10 s | Many hosts at once over SSH |
| History replies capped at 500 points | Remote server limit; still more than one point per two device pixels |
| 10 s data before the page opened, until phase 5 | Session refill |

## 8. Background for decision 10: spikes in downsampled charts

Monitoring tools don't downsample at a fixed range. They size the bucket from the range and the
number of points the chart can draw: Grafana's default step is the range divided by the panel's
pixel width, and Datadog aims for roughly 300 points per graph. StatGlass does the same, so
averaging already starts well under an hour. At 1 Hz the Mac draws raw samples up to 20 minutes
(the 1,200-point cap); at 1 h it draws 720 five-second averages, and at 3 h it reads stored
10-second rollups. A one-second CPU spike to 100% on an idle host shows as roughly 20% at 1 h and
10% at 3 h, and it shrinks further as the range moves to one-minute rollups.

So the decision is which aggregate a bucket draws, not where averaging starts. The common default
(Grafana, Datadog) is the average, which is the behavior users complain about when a spike
vanishes. Tools built for capacity and incident work keep the extremes: RRDtool archives MAX
beside AVERAGE, and min/max-preserving downsampling (M4) is the standard way to draw dense series
without losing peaks.

The owner chose the common default (2026-12-12). Phase 1 fixes the case behind the original
report, since ranges up to 20 minutes draw raw 1 Hz samples and ranges up to an hour draw
buckets of a few seconds. Longer ranges dilute short spikes on both apps, as they do in Grafana
and Datadog. If that turns out to matter, the max envelope is the follow-up: stored rollups
already carry `max` and the phone facade already returns it.
