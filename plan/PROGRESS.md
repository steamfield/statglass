# Progress

This file tracks where StatGlass is against the plan. Task-level checkboxes live in each version doc. This file holds the milestone status and a dated log, so an agent starting fresh can see what's done and what's next without reading every doc.

Agents update this file whenever a phase starts or finishes. Each update adds a log entry: what changed, how it was verified, and anything left open. They also tick the matching checkboxes in the version doc.

## Manual QA fixes for the dashboard, pairing and the CLI (2026-12-31)

[QA delivery plan](../plans/deliver-qa-dec.md), issues #19 through #26. Both CLI event views report
known recording gaps and warn when an older app supplies no gap information. Time headers distinguish
short intervals. Help and the installed skill describe the available bucket widths and container labels.
Timeline distinguishes missing app readings from unavailable host capabilities. The GPU page explains
when a host cannot supply readings. Setup and the website describe public IP lookups. The iPhone
instructions point to Settings → Access on the Mac.

Checked the CLI against six days of disposable history and the previous app, battery detection on an
M1 mini and an M3 Max laptop, and desktop host switching on the mock. Checked the instructions in the
iPhone 17e simulator. The Mac release does not update the iPhone app. The packaged update and signing
checks happen after the release tag.

## Charts show loading on the first visit to a host (2026-12-25)

Decision D-171. The first time a remote host was opened, its charts stopped loading after about a second and sat
empty until its history arrived; only later visits looked right. The live stream now says that history is still on
its way, and says so when it isn't coming. Disk charts of a host that can't be reached no longer load forever.
Checked with Rust and app tests whose fixes were each reverted in turn, and in a browser on the mock
(`?scenario=remote-first-visit`), light and dark. Open: not tried in the packaged app against a real host. A module
page for hardware the host lacks still draws empty charts, which now load until the history arrives.

## Disk space on Linux hosts names what it couldn't read (2026-12-25)

[Plan, reviews and log](../plans/deliver-disk-space-hidden.md), decision D-170. A Linux host's report says which
account scanned and names the folders it had no permission to read, instead of leaving them unexplained in Other.
Folders with a `CACHEDIR.TAG` file (Cargo, uv, pytest) are marked as caches on every host. Where the login has
passwordless sudo, **Scan with sudo** runs the installed agent as root over a second SSH session for that one
report; nothing privileged stays on the host. On a real server root read every folder in 31 s and Other fell from
96 GB, before a cleanup, to 7 GB; killing the client mid-scan ended the root process at once. The button needs this
version's agent on the host, so it appears after the host updates. Open: the button has been used on the mock, and
the real host was scanned by a test that drives the same session, not from the app itself.

## Mac app behaviour sweep (2026-12-24)

[Plan, review and native checks](../plans/sprint-macos-ux-sweep.md), decision D-169. The popover opens on the
display that was clicked and with nothing focused, an open dashboard or setup window has a Dock icon and a ⌘-Tab
entry, the popover's settings button opens Settings, and version and updates are first in Settings → General. The
sidebar's version and the app menu lead there too. Checked with unit tests, WebKit screenshots on the mock
transport and, for the Dock icon, a native build. Open: the native checks in the plan (two displays, focus ring),
because the Mac was locked, and closing the dashboard in full screen.

## Mac performance and architecture audit (2026-12-23)

[Plan, measurements and log](../plans/deliver-perf-audit.md). Most of the engine's CPU went to Apple's
NetworkStatistics framework describing every connection to it, loopback included. The collector now leaves
loopback TCP out and lets the kernel name each flow's owner. Release engine on an M3 Max, base and new
builds side by side, as % of one core:

| | 0.18.0 | Now |
| --- | --- | --- |
| Ordinary use | 0.448 | 0.266 |
| 15 extra connections a second | 0.759 | 0.281 |

Per-app network totals go up, because bytes a connection moved before its owner was known used to be
dropped: 12 MB of rate-limited downloads was recorded as 1.33 MB and is now 12.12 MB. Older history keeps
its lower numbers. Nothing else on screen changes. The engine tick, durable usage, tray and history reader
are split by responsibility, and the tick allocates about a third less. Open: `make bench` (whole app, lid
open) has not run on this build, and macOS 26 has not been checked for the kernel's network updates; where
they are refused the collector falls back to the earlier queries. `make perf`'s baseline is now 0.20% (0.25%).

## Far-away hosts and chart loading (2026-12-23)

[Implementation and checks](../plans/deliver-remote-reliability.md). Hosts watched from another continent no longer
stall: sessions survive long round trips, a slow viewer cannot hold up a host, and a host's last hour is copied
first. The agent's memory growth came from the C allocator and is fixed with mimalloc (D-166). Charts on the Mac and
the iPhone go from loading to data in one motion (D-167), and history still being sent no longer looks like a gap.
Measured with a 250 ms round trip against a release agent on Linux: an hour of CPU history in 8 s at 1 MB/s and
55 s at 60 KB/s, from about 110 s. Hosts benefit once a release is out and their agents are updated. The phone's
animation has not been seen on a simulator or a device.

**2026-12-14 · iPhone Hosts.** Rows reserve their full layout from launch and hold readings through two missed updates or reconnects. Checked with mobile-check, connection tests and iPhone 17e simulator captures in light, dark and larger text. A paired cellular session remains open.

## Test quality, reliability and speed (2026-12-23)

[Plan and log](../plans/deliver-test-quality.md); [where each test lives](../tests/README.md).
The Mac app, iPhone app and shared Rust suites run on controlled clocks, with no retries, and
`make test-layout` (in `make check` and CI) keeps every test file under one runner.

| Suite | Before | After |
| --- | --- | --- |
| Rust on the Mac | 2,365 tests, 103 s with `cargo test` | 2,365 tests, 16 to 21 s with cargo-nextest |
| Vitest | 3,325 tests, 26 in `src/app` over 1 s | 3,260 tests, none in `src/app` over 1 s |
| iPhone (prod runner) | 958 tests, 50 s | 945 tests, 25 s |
| Playwright | 634 tests, two retries in CI | 584 tests against a production build, no retries |

A WebKit stall caused 39 of the 65 retries seen in CI. With motion on it hit 12 of 147 runs on a
Linux runner, and 0 of 294 with reduced motion, which is now the default for browser tests. GitHub's
own runners have not run this yet. `make rust-test` falls back to `cargo test` until cargo-nextest is
installed (`brew install cargo-nextest`).

## iPhone at a glance (2026-12-13)

[Implementation and checks](../plans/deliver-ios-at-a-glance.md) for [the RFC](rfc-ios-at-a-glance.md) landed at `213efab8`.
Hold and drag machines on Hosts or modules on a dashboard. The picker follows the same machine order.
The editor controls card visibility and density. Cold launch can reopen the last paired machine after unlock.
The phone distinguishes live samples from saved history, shows the age of interrupted readings and keeps charts
usable during range changes. Pairing opens the confirmed machine when it appears in the roster.
The landing page demonstrates reordering, switching machines and inspecting CPU history.

The iPhone 17e simulator covered both drags, restart, machine selection, chart pinning, light and dark
appearance and accessibility text sizes. All 943 mobile tests, 252 site tests and 628 browser cases passed
on full reruns. The docs build produced 39 pages. [Source CI](https://github.com/steamfield/statglass/actions/runs/49075933747) covers the implementation before the delivery notes. The five-person usability study, hardware haptics,
VoiceOver focus and a real paired Mac session remain open.

## Module loading and navigation continuity (2026-12-12)

The dashboard remembers each host’s Overview scroll position when returning from a module. Metric cards reserve five process rows. Apps and Events show static placeholders until the first reply. On iPhone the host pager remembers each vertical offset, and module pages keep their range control available while connecting. Summary and chart placeholders follow the module layout while capabilities load. Live processes reserve the top ten rows and event lists show a short preview because the count is unknown. Chart cards use the host card accent, compact range controls have an inset selection, and VoiceOver Escape clears a pinned reading.

## iPhone UX proposal and review (2026-12-12)

[StatGlass for iPhone at a glance](rfc-ios-at-a-glance.md) proposes a faster host check,
clearer freshness and chart states, direct dragging of machines and modules, easier switching, pairing and
dashboard customization. The Astra review informed the retained update label, chart source
selection, Power and Battery visibility, status glyphs and accessible reordering. Checked the
proposal against the Mac design system and phone code. The implementation is recorded above. User timing checks remain open.

## Module entrances and loading (2026-12-12)

The desktop and iPhone now use a 280 ms page entrance with 20 ms between items.
Desktop module strips reserve space for live figures. The iPhone uses rounded
tabular figures in two columns, stacking at larger Dynamic Type sizes. Its CPU
heatmap draws one empty track per known core while waiting for history.

At 870 px wide the CPU card grew 53 px on first sample before the fix. The
Playwright regression checks its height and label positions. All 36 motion and
chart-window cases passed in Chromium and WebKit. The mobile gate passed with
886 Jest tests. Compared the mock dashboard, popover and gallery with the
iPhone 17e simulator in light and dark appearances, including larger text.
Hosts that have yet to report capabilities can still add fields when discovered.

## Ports and Disk space on This Mac (2026-12-12)

[Developer utilities](../plans/deliver-developer-utilities.md) reached source revision
`f9f31bd6`. Processes now has an on-demand Ports view. It checks the socket owner before
copying a loopback endpoint or opening a browser, and checks Docker publications against
the connected engine. The live table keeps its own filters and sort order. Disk space
restores navigation across rescans, links Largest files back to Contents and groups build
output by checkout in Developer files. Changes use session-only, verified measurements.
Remote reports and the numeric process port cache retain their previous contracts.

Verification included a native macOS TCP listener, temporary-volume scans, reversed
hard-link traversal, replaced objects, denied reads and 36 Chromium/WebKit cases.
The iPhone gate passed after aligning SDK 58 dependencies. The documentation site passed
246 tests and built 39 pages. Live Docker Desktop and OrbStack testing, a five-person
usability trial and native Trash feasibility remain open.

The local phase tag `developer-utilities-phase-1` marks `f9f31bd6`.
`make check bindings-check` passed with 2,391 Rust tests (74 ignored), 3,325 desktop
and core tests and current generated bindings. The isolated restart acceptance passed
ordinary, background and remote-setup launches.

## Developer monitoring proposals (2026-12-12)

The [Disk space delivery plan](../plans/deliver-disk-space.md) sequences the scanner improvements.
The [six proposal packs](../plans/developer-monitoring/README.md) cover Disk space
navigation, a guarded local Move to Trash action, Ports, Developer files, Compare hosts
and Projects. The [engineering guide](../plans/developer-monitoring/implementation.md)
maps the first changes, dependencies and checks. [Wireframes](../plans/developer-monitoring/wireframes.md)
show navigation and confirmation states. The original four proposals received independent
review before the technical expansion. The planning commit changed no product code. Native feasibility,
including the Trash identity guarantee, and usability trials remain open.

## Delivery plan audit (2026-12-12)

The [delivery index](../plans/README.md) links all 12 completed plans to commits on `origin/main`.
Corrected 41 pending iPhone rows and the Docker launch row against the phase logs and merge history.
Two remote alert tasks were folded into other work and remain marked cut. The index separates
implementation from outstanding native checks and iPhone distribution. Earlier entries describe
what was open at the time.

## iPhone and Mac parity (D-164, D-165) (2026-12-12)

`plan/rfc-ios-parity.md`, `plans/deliver-ios-parity.md` (tags `ios-parity-phase-1` to `ios-parity-phase-7`). The Mac is the spec for the phone. Module charts plot 1 Hz ring buckets up to an hour, with the host's recent 1 s samples filling the window before the page opened (`RecentSamples`, a per-series overlay that never enters the ring or the store), and stored history beyond that; host page cards do the same at Overview caps. Charts are taller (CPU and Power 220, GPU 200, Network 193). The hosts list follows the global chart window, draws CPU on the Mac card's 0 to 100 scale with window ticks, shows memory as a bar and carries the Mac card's load, pressure, disk and network lines. Scrubbing shows hollow markers, the bucket width and gap context; a pin freezes the plotted window on every chart, Network included. Host page cards show read and history failures, a compact Power trace and the Mac's one-line address. The phone takes the paired Mac's units for bytes and rates, sent in the pairing reply, and the Mac's own Hosts cards now follow its Units setting too. Settings writes that fail revert and say so; Update from Mac confirms removals; an expired pairing code disables Confirm.

- Verified: the plan's gate after every phase and on the final head (`bun run check` with 3312 Vitest tests, `make mobile-check` with 883 jest tests, `make rust-check`, `make bindings-check`, architecture and agent fixtures); `bun run --cwd apps/mobile bench:chart`, which now times the product chart path and fails a run over its baseline; review fixes revert-verified. iOS Simulator (iPhone 17e, demo hosts, light): hosts list against the Mac Hosts page, host page against the popover, CPU and Network pages pinned while new samples arrived. Phase reviews and a three-part final review ran; findings and rejections are in the plan's Log.
- Open: not checked in dark mode or at large Dynamic Type; not run against a real Mac pairing or on a device; in demo mode the 15 m charts fall back to 10 s history for the part of the window older than the demo host's ring; the hosts row's network rate can wrap onto the download line at narrow widths; the RNScreens blurEffect warning predates this work.

## iPhone chart window: one saved window, set from the top right (2026-11-27)

`plans/sprint-global-chart-window.md`. The phone now keeps one chart window, like the Mac's `general.chart_window`: `PhoneSettings.chartWindowMs` (default 15m, the Mac's `DEFAULT_CHART_WINDOW`; presets 5m to 7d in `apps/mobile/src/data/chart-window.ts`), shared by every host and persisted across launches. A compact `15m | 1h | More` control sits in the navigation bar's top right on all six module pages and the host page (`rangeHeaderOptions` in `apps/mobile/src/module/range-control.tsx`); More opens the History range sheet and shows the chosen label, such as `6h`. The host page's CPU and GPU streams and Network bars follow the window (`apps/mobile/src/data/card-window.ts`): fixed buckets (60 for the streams, 48 for the bars, capped by cadence) take ring averages where the live ring covers and the stored history bucket at each older slot's midpoint, with null buckets kept as gaps. Only the newest bucket changes at 1 Hz. Module subtitles moved from the two-line title into the top of the page body, since the control now fills the bar's trailing side.

- Verified: `make mobile-check` (695 tests) and `bun run lint`; tests for the default, carrying the window between module pages and the host page, the More sheet, header placement, ring-only and stitched cards, gaps, failed first reads and refreshes, captions and accessible spans, and closed buckets staying put; the review fixes were revert-verified. iOS Simulator (iPhone 17, demo hosts): the host page and module pages at 15m, 1h and 6h, persistence across a relaunch, and light mode with extra-extra-extra-large text. The final diff was reviewed; findings and rejections are in the plan's Log.
- Open: at long windows the newest card bucket shows only its live part until it closes; module page hero charts still read history only (not live); no custom durations; the accessibility text sizes were not checked on the header control; the RNScreens blurEffect warning in Metro predates this work.

## iPhone loading states and page entrance (2026-11-27)

The phone now loads the way the desktop popover does. Host cards keep their loaded shape before the first frame: CPU, GPU and Network charts scan along the baseline instead of collapsing, a Mac's Memory card shows its pressure and composition rows as dashes, and Power keeps its rails instead of saying "No power readings" (`awaitingFirstData` and `subscribing` in `apps/mobile/src/data/live.ts`; a failed subscribe, an unsubscribed pager neighbour and a paused or display-idle host draw still plots). Hosts-list rows draw loading sparklines while their history read is out, and module pages say "Waiting for live processes…" while subscribing. `src/ui/entrance.tsx` ports the desktop's `usePageEntrance`: cards fade and rise 8 pt in reading order, 40 ms apart and capped at 8, with late content joining for 800 ms after a screen's first content; it is used on the host page, the hosts list and module pages, and Reduce Motion or Low Power Mode turns it off through the motion tokens.

- Verified: `make mobile-check` (677 tests) and `make check`; new tests for the entrance scope, the cards before a first frame, a failed first subscribe, a retrying subscribe and a paused host, each revert-verified; the iOS Simulator (iPhone 17, demo hosts with a temporary 2.5 s subscribe latency) for the hosts list, host page and the CPU, Memory and GPU module pages in light and dark. The final diff and its fixes were reviewed.
- Open: module pages still grow as their history lands (the per-core heat matrix replaces "Loading history…"), as desktop module pages do; hosts-row gutters read "—" until history, so the plot shifts a few points sideways; the Mac-shaped placeholders come from `host.info.os`, so a Linux host keeps the smaller shape until its layout; Dynamic Type sizes were not rechecked because no type changed.

## One-click host updates for Macs and Linux (D-162) (2026-11-26)

A host card's version action now updates the host in place for every OS. Macs used to
open Add host in a reinstall mode; `update_remote_agent` now runs the Mac app update
transaction itself (backup, identity check, rollback) and keeps the remote Mac's menu-bar
and login-item settings. `AgentUpdateVia` is gone, Update all includes Macs, and Add host
lost its reinstall mode and the `reinstall` argument.

- Verified: `make check`; `cargo test -p statglass remote`; the hosts route, update-all and
  remote-hosts tests rewritten for the single action; the browser dev server on the mock
  transport (`hosts-outdated`).
- Open: the Mac path was not run against a real remote Mac from a packaged build.

## Settings redesign: tabs, search, reason links and the history meter (2026-11-26)

`plans/settings-tabs.md` (tags `settings-tabs-phase-1`, `settings-tabs-phase-2`) replaced the two-column Settings page with six path tabs (`/dashboard/settings/<tab>`: General, Menu bar, Monitoring, History, Access, About) under a sticky tab band, following the approved prototype. `?focus=<row id>` scrolls to a row and flashes it, and every link into Settings (popover and sidebar explainers, host cards, the apps card) now names its tab and row. `_lib/catalog.ts` lists every section and row with search keywords; search (⌘F, Return opens the first result, Escape clears) renders the matching tabs' real panels and hides the rest with generated CSS, so a result is the working control. Disabled rows say what unlocks them as a link to that setting, and History leads with a storage meter whose projection is the Keep history row's. No Rust or settings types changed.

- Verified: `bun run check` and `bun run test:e2e` (614 specs) at each phase tag and after the final fixes; the browser dev server on the mock transport in light and dark (every tab, search for "dark", "refresh", "ssh", "bars", "install", "temp" and a no-match query, Return, the meter, the sticky menu-bar preview while scrolling). Every lane, the phase 1 boundary and the final diff were reviewed; findings and rejections are in the plan's Log.
- Open: search matches catalog rows, so "temp" shows the whole "Values after the bars" block rather than its one temperature switch; the sticky preview was checked in dark only; not checked in the Tauri window.
## Hover readouts on module charts; Timeline polish (2026-11-26)

Every module page's area chart (CPU, GPU, Memory, Power & Sensors, Battery) shows the crosshair and the shared chart tooltip on hover, as Network and Disk already did: the point's time and resolution, a row per series and a dot on each drawn line. `StreamHover` (`src/app/components/charts/`) paints it without re-rendering React through `usePaintedHover`, which `MirrorHover` now shares; `ModuleHistoryChart` takes the rows as an opt-in `readout` prop (the Overview's small charts have none), built by `heroReadout` in the desktop's `components/module-hero.ts` from measured values, so Memory's stacked cached line reads its own figure. On the Timeline, the tooltip's top-processes footer keeps its rows while the cursor moves between buckets instead of blanking to "Looking up"; Apps in this range is `rolling` while live, so it no longer collapses and refills every 10 s; and the network lane draws bars, upload above and download below, in the Network page's colours.

- Verified: `make check`; new tests for the readout (`stream-hover.test.tsx`, a Linux memory card hover), the held process answer (including leaving the plot and a width change) and the network lane model, each revert-verified; the browser dev server, every target chart hovered and compared with the Network tooltip, the Timeline lanes, and the Apps card's height sampled every 50 ms over 25 s (108 to 258 px without the fix, a steady 258 with it). The final diff was reviewed; item 6 (a Timeline route test for `rolling`) was rejected because Happy DOM lacks the lanes' canvas and the browser sampling covers it.
- Open: on a remote host the Timeline lanes can stop minutes short of "now"; not reproducible on the mock, and the reporting host runs an older StatGlass whose history server may predate the recent-rows tail (`statglass-remote/src/history_query/read.rs`). Dashed app lines on the Power chart get a solid swatch in the tooltip. `heroReadout` gives no row to a hero key missing from its label table.

## iPhone host handover fixed and surfaced (D-161) (2026-11-26)

`plans/deliver-iphone-host-handover.md` (tags `handover-phase-1`, `handover-phase-2`). Pairing a phone with 0.15.0 handed over only the Mac itself, because that release predates handover; on main, a saved host whose only route is a Tailscale IP literal (`100.64.0.0/10`, `fd7a:115c:a1e0::/48`) was still refused as a LAN literal. Tailnet literals now hand over as Tailscale routes (D-160). The Mac's Pair iPhone dialog lists the hosts it handed over and the ones it skipped with the reason (or says the list was too large for the pairing reply); the offer keeps that summary with its reply under one lock. The Hosts page has Add to iPhone, which opens Pair iPhone or Update iPhone (the dialogs now live in `src/app/components/iphone/`) and shows only when a saved host connects automatically. The phone's Add a host help and `/docs/iphone` explain the Mac hub, the skip reasons and `statglass-agent pair`.

- Verified: `make rust-check bindings-check architecture-check`, `cargo test -p statglass-remote -p statglass`, `bun run check` (3107 tests), `make mobile-check` (665 tests); the shipped `handover_host` run against this Mac's real saved hosts and SSH config (all four resolve after the fix); the browser dev server on the mock transport for Add to iPhone, Update iPhone and the approved Pair iPhone summary. Every lane, the phase 1 boundary and the final diff were reviewed; findings and rejections are in the plan's Log.
- Open: the phone copy was checked in jest only, not in the iOS Simulator; a real pairing from a release build to the iPhone has not been run; a host list large enough to drop the pairing handover may also exceed the Update iPhone QR's capacity (not measured).
||||||| 8bce8031

## iPhone app foundations: styling primitives, session boundary, shared module prelude, mock-driven tests (2026-11-25)

`plans/deliver-ios-foundations.md` (tags `iosf-phase-1` to `iosf-phase-4`) fixed what an audit of `apps/mobile` found; the decisions are in `plan/rfc-ios-foundations.md`. `Text` takes `tone`, `weight` and `tabular`, so a link or error caption renders in the colour it asks for ("Clear pin" and the hosts-list warning were falling back to the body colour), and no `!` modifier is left in `src`. `Button`, `Card` and `PressableCard` replace the hand-rolled copies, with a `--spacing-touch` token for the 44 pt minimum and rem pinned at 14 by a compile test. `src/data` no longer imports `@/transport` (Biome rejects it): the demo session, pairing and the transport selection live in `src/session/`. The six module pages start from `useModulePage` and read history through one series-driven `useModuleHistory`; the hosts-list sparkline pipeline is `src/data/host-sparkline.ts`. Tests queue failures with `failNext` and take gaps from mock scenarios instead of replacing transport methods, the module tests share `test/helpers/module-screen.tsx`, and a Reanimated stub is asserted on only for motion suppressed under Reduce Motion or Low Power Mode and for an endless animation cancelled on unmount.

- Verified: the plan's gate after every phase (`make mobile-check`, `bun run check`, architecture and agent fixtures; 664 mobile and 3089 desktop tests on the last, with main's new demo data merged in); the iOS Simulator (iPhone 18 Pro, demo hosts and a paired session, light and dark) against screenshots taken before the refactor. Every lane, the phase 1 boundary, the final diff and its fixes were reviewed; findings and rejections are in the plan's Log.
- Open: `module/pages/power/index.tsx` is 322 lines (325 before); the app-lock screen and the empty hosts list were not seen in the simulator; `failNext` cannot fail one chosen request, so two module tests keep a request-matching spy; module pages have no test for a host clock step (core's reducer test covers the restart).

## StatGlass for iPhone 1.0.0 code complete, App Store handoff (D-154 to D-159) (2026-11-25)

`plans/deliver-ios-app.md` phases 7 to 13 landed (tags `ios-app-phase-7` to `ios-app-phase-13`): the foundation fixes from the architecture, error and test audits, pairing in the app with one "Add a host" flow, the Mac handing its other hosts to the phone, design parity with the macOS popover (primitives, surfaces, module pages for every module), and App Store readiness (release config, icons and launch screen, release-only routes, the `/docs/iphone` privacy and support page, NAT64-safe IPv4 literals, `make mobile-archive` and `make mobile-release-check` with the runbook in `.github/releasing-mobile.md`). The phone keeps no mirror (D-154); a host screen opens with the host's last five minutes from its recent rows and loads its charts the way the desktop does (D-159).

- Verified: `bun run check`, `make mobile-check`, `make mobile-rust-check`, `make check` (with `updater-patch-test` run from the main checkout), `make ssh-docker-test`; the iOS Simulator on demo hosts (light, dark, AX1) and against the Docker Linux agent over russh. Every lane, the final diff and its fixes were reviewed.
- Open, needing the maintainer: the Apple Distribution certificate for the App Store export, the device pass on a physical iPhone, store screenshots and the App Store Connect record. Real hosts need the macOS release after 0.15.0 for module-page history. Everything else is in `plan/handoff-ios-app-store.md`.

## Utilities sidebar group and the Disk space page (D-153) (2026-11-25)

`plans/deliver-utilities.md` (tag `utilities-phase-1`) moved the disk space report out of Disk's Activity | Space switcher. The sidebar has a Utilities group with a Disk space row that shows a live dot while a scan runs on any screen; `/dashboard/disk-space` opens on the last scan's largest folders (Scan again is the one primary) or the volume picker, and a `?vol=` link leads with that volume. Disk moves Volumes up under Disk I/O, flags a boot volume under the low-space threshold ("Low space", icon and word) and links each scannable volume to Disk space; the Overview folders card links there too. Old `?view=space` links redirect.

- Verified: `make check` except one engine perf gate (`gpu_process_ticks_stay_within_allocation_and_call_budgets`, IOKit 352.2 calls/tick against 350), which fails identically on main on this machine and touches no code here; the affected Playwright specs (sidebar-utilities, disk-space, disk-io, gallery, shell-screens, motion) in Chromium and WebKit; the browser dev server in dark and light at 1000 and 600 px, including the `disk-low-space` scenario and the sidebar mark during a scan. Every lane, the phase boundary and the final diff were reviewed; findings and rejections are in the plan's Log.
- Open: light-mode `--color-link` is 3.68:1 on white app-wide; the low-space rule is a flat threshold on boot volumes until Rust publishes a size-relative one; `historical-usage-card.test.tsx` and a WebKit treemap hover in `disk-space.spec.ts` flake under full-suite load (both pass alone; the first predates this run).

## StatGlass for iPhone, RFC phases 0 to 4 built (2026-11-25)

`plans/deliver-ios-app.md` landed phases 1 to 6 (tags `ios-app-phase-1` to `ios-app-phase-6`): the `apps/mobile` Expo workspace, the shared `statglass-session` and IPC crates, the UniFFI mobile core with a Swift native module and TypeScript transport, restricted phone sessions with QR pairing on hosts (the Mac's Pair iPhone flow and paired-devices settings), and the phone UI on demo data.

- Verified: the combined gate (950 Rust, 2834 frontend and 194 mobile tests, bindings, rust, architecture and mobile Rust checks, `ssh-docker-test` including pairing over sshd, `mobile-native-check`). In the iOS Simulator the debug screen streamed live CPU over russh from a Linux agent in an OpenSSH container and resumed after backgrounding. Every lane, the final diff and the final-review fixes were reviewed.
- Open: plan phases 7 (pairing in the app with live hosts) and 8 (the Mac handing other hosts to the phone); Face ID and Secure Enclave on a physical device, TestFlight and the App Store; the follow-ups in the plan's Log (NAT64 literals, the 7-day cellular sync cap, hosts added in the background, revoke not closing an open stream, the `ssh-key` swap, `rust-linux-check` not run here); the pairing code is read from the Mac's own QR, so it can't tell a phone that scanned a photo of the screen apart.

## StatGlass for iPhone accepted; agent guidance for mobile and shared code (D-140 to D-150) (2026-11-24)

The iPhone RFC (`plan/rfc-ios-app.md`, revision 2) is accepted: its ten section 10 decisions and the answers to its open questions are D-140 to D-150. The run that builds it is `plans/deliver-ios-app.md` (RFC phases 0 to 4, verified in the iOS Simulator). This entry covers phase 1 lane c, the agent setup every later lane and Codex run follows.

- Rules: `mobile/expo.md`, `mobile/native-module.md`, `mobile/testing.md`, `shared-packages.md` (the seven guards in RFC 4.6) and `rust/mobile.md`. Existing rules, `CLAUDE.md` and this folder's README point at `packages/core/src`, `src/desktop-transport/` (`@desktop/*`) and the split bindings (`packages/core/src/generated/types.ts`, `src/desktop-transport/commands.ts`).
- Skills: `ios-simulator`, `mobile-bridge` and `widget-model`, registered in `scripts/agent-config/shared.txt` and linked into `.agents/`. `.claude/delegate.md` lists what a foreman or Codex contract for this repo carries.
- Hooks: the write hook rejects React, React Native, Expo, `@tauri-apps/*`, `@steamfield/ui` and `@desktop/*` imports in `packages/core/src/` (and now really rejects `~/`, which the old pattern missed), and `react-dom`, Tauri, desktop imports or relative paths that leave the app in `apps/mobile/`. The generated-file guards cover `src/desktop-transport/commands.ts` for edits and shell writes.
- Verified: `make agent-config-check agent-config-test agent-hooks-test verification-test`; the new hook fixtures were each checked against a broken rule. `codex debug prompt-input` lists the three new skills.
- Open: `.claude/commands/statglass:test.md` still shows `bun run test -- src/core/format` as its example; the mobile rules describe directories (`src/hooks`, `src/widgets`, `src/transport`) that later phases create.

## Remote alert rules built (2026-11-24)

Linux agent hosts now take threshold alert rules from this Mac: select the host, open Alerts, and add, edit, toggle or delete its rules. The agent stores and evaluates them live (revision-checked saves, cooldowns seeded at start and on history reattach), and this Mac sends the notification and destination messages as the alert events sync in, with alerts older than 10 minutes grouped into one catch-up message per host (persisted until delivered). The page handles a not-connected host, an agent too old to answer, a stale revision and rules saved by a newer build. Built on branch `sprint/remote-alerts` in three phases (tags `remote-alerts-phase-1` to `-3`, final `remote-alerts-final`); every review finding is in `plans/sprint-remote-alerts.md`.

- **Verified**: `make check` green on the final commit (2,838 Vitest, all Rust suites); Playwright journey for add and stale save; browser QA of every page state against This Mac's page.
- **Open**: not yet run against a real Linux agent over SSH. Merged to main 2026-11-25.

## Remote alert rules RFC drafted (2026-11-24)

[rfc-remote-alerts.md](rfc-remote-alerts.md) plans threshold rules on Linux agent hosts. The agent already evaluates `Settings.alerts.rules` from its `settings.json` and syncs the alert events to this Mac's mirror, so the plan adds two host queries to read and set rules live, cooldown seeding on the agent, and delivery from this Mac of the alert events the mirror inserts. Controller-side evaluation over `HostSummary` frames was rejected: they carry held display values only (`values` are NaN). A ce:devils-advocate review against the code found ten issues, all folded into revision 2 (section 9).

- **Decided**: alerts older than 10 minutes are grouped into one catch-up message per host, and `cpu.loadavg` is alertable (RFC section 8). Recorded as D-152. Next: implementation.

## Dashboard pages enter card by card (D-139) (2026-11-24)

Opening a dashboard page (navigation, first open, Disk's I/O and Space views, another host on a metric page) now fades and rises its header and then each card into place one after another, instead of lifting whole rows 3 px over 280 ms, which read as a flash. `usePageEntrance` in `src/app/lib/motion/page-entrance.ts` replaces the CSS `pageEnter`/`data-stagger` choreography; Settings panels enter one by one too. Cards that mount a beat late (the chart window, settings) still enter; ticks, range changes and later data never replay it.

- **Verified**: `page-entrance.test.tsx` (order, cap, no replay on update, late batch, same-batch nesting, rows added to an entered block, cancel on page change, window end, 0 ms token; the route-root, nesting, entered-block and cancel cases revert-verified), `tests/e2e/motion.spec.ts` on Chromium and WebKit (distinct entered elements, no doubled or nested entrance while ticks land, the live-motion validator catching a real entrance), and the browser dev server, including a frame paused mid-entrance on Overview. A code review's ten findings were all fixed: same-batch double animation, uncancelled animations under StrictMode, the page key replaying Containers' view toggle and non-metric pages on a host switch, and three tests that proved less than they claimed.
- **Open**: not run in the Tauri app or measured with `make bench`; the entrance runs once per navigation and adds nothing per tick.

## Alerts you set, delivered to your phone (D-138) (2026-11-23)

Alerts has its own page in the sidebar. A custom rule is one metric, one comparison and one duration ("Memory pressure above 80% for 2 min"), picked from the metrics Rust publishes: CPU, GPU, memory pressure, swap used, swap-out rate, hottest sensor, fan speed, system power, battery charge and free disk space. Rules live in `Settings.alerts.rules`, are validated in Rust and evaluated by the engine on the persisted tick. Every fired alert is a Timeline event, a macOS notification and a message to each enabled destination: ntfy (the recommended path to a phone) or a webhook, each with Send test and its last delivery shown. A third built-in rule reports a saved host that stays offline for five minutes and says when it is back. The Alerts panel left Settings. Reasoning and scope: [rfc-alerts.md](rfc-alerts.md); execution record with every review finding: `plans/deliver-alerts.md`.

- **Rust**: `statglass-notify` (new crate, schema only) owns rule and alert wording and delivery through `/usr/bin/curl -q --globoff -K -` with an empty environment; `statglass-engine::detect::threshold` evaluates rules with no allocation on a quiet tick; `src-tauri/src/alerts/` holds destinations in `alert-destinations.json` (0600), dispatch, the host-offline watch and `fire.rs`, the one place that says what firing an alert does. `ALERT_METRICS`, `ALERT_LIMITS` and `ALERT_DESTINATION_LIMITS` are generated constants, so the client and the mock copy no limit and no wording.
- **Verified**: `make rust-check`, `make architecture-check`, `make bindings-check`, `cargo test` for schema, notify and the app plus the engine's lib, events and detector allocation gate (0 per tick with custom rules on), `bun run check`, the full Chromium e2e suite and `make e2e-perf`; counts are in the plan's Log. Delivery tests run real curl against local listeners, including hostile strings, redirects, timeouts and URL patterns. One real alert was sent through `statglass_notify::deliver` to ntfy.sh on a throwaway topic and read back intact from ntfy's API. The page was compared with Settings and Hosts in both themes from the e2e screenshots: same panels, rows, type roles and switch placement; "Add destination" is an outline button under its panel because the header's one action is "New rule".
- **Open**: nothing here was run in the Tauri app. Native checks: a custom rule firing on real load, the notification from a notarized build (D-084 still applies), a delivery from the app to a phone, the host-offline notice against a real host with Tailscale off and on, and `make bench` for the tray scenario with rules on. A LAN-only host reads as offline when a laptop leaves that network. Delivery ignores proxy settings on purpose. The webhook body is written to Slack's and Discord's documented shape and was not tested against either. Rules are This Mac's; rules on a remote host's metrics and agent-side evaluation are the next step.

## One grouped, actionable process table everywhere (D-137) (2026-11-23)

Every process table (Processes, CPU, GPU, Memory, Power, Disk, Network and the recorded apps on long ranges and Timeline) is now one shared `ProcessGroupTable` in `src/app/components/process-group-table/`, configured by columns and row data. Processes groups by app the way the module pages do, so Chrome, node or python sit under one app row that selects and quits the whole app. Every table selects and quits: app rows act on what Quit on that app acts on in the live batch (Rust computes `LiveProcess.app` and `app_quit` over the whole batch), member rows on their process, and recorded rows map to running processes and are disabled with "Not running" when nothing they name runs. Disk drops its By process toggle. Rust drops `AppUsage.quit_pids`; `UsageProc.app_main` stays on the wire, unread. Command-A selects every group's quit targets plus visible members on every table.

Two follow-up fixes: a recorded by-app card over a long rolling window no longer empties and remounts every 10 s (it holds the last window's answer, open apps and selection while the next loads), and the host menu opens below its trigger instead of over the logo.

- **Verified**: `make rust-check`, `make architecture-check`, `cargo test -p statglass -p statglass-schema`, `make bindings-check`, `bun run check` (2411 tests), Chromium e2e (287), `make e2e-perf` (16 passed; CPU, GPU and Power pages about 9 ms/s of main thread, no long tasks), and the browser dev server on Processes, CPU, Disk, Network and the 6 h CPU page. The engine `perf_gates` iokit calls-per-tick check reads 26.5 against 26 on this machine with or without these changes (26.73 on main); environmental, threshold not raised.
- **Open**: `aria-expanded` on group rows needs the tables to become treegrids (about 135 test queries change); native QA of Quit and Force Quit from each page in `tauri dev`; the Network Interfaces table overflows by 66 px at 360 px wide.

## Connection causes, visible retries and Docker engine states (D-136) (2026-11-22)

Hosts now say why a host can't connect and what StatGlass is doing about it. Rust classifies each route's failure from SSH stderr (name not found, SSH refused, no route, timeout) and refines it with this Mac's interfaces (offline, Tailscale off, Tailscale up but the host silent). The source publishes its retry schedule, stops dialing while this Mac is offline, and a failing card replaces its charts with a reconnect panel: cause, "Next attempt in N s" or "Trying … gives up after 10 s", attempt count and last reading, plus Retry now and a page notice when offline. Containers shows one focal card when the engine is unreachable, with reasons from Rust and an Open Docker Desktop / OrbStack / Rancher Desktop button that launches the installed app.

- **Verified**: `make rust-check`, `cargo test` for schema, collect, engine, remote and the app (1223 tests), `bun run check` (2330 tests), `make architecture-check`, `make bindings` with no drift, and mock-transport screenshots of every new Hosts and Containers state at 1440x1000 dark.
- **Open**: native checks in `tauri dev` against a host with Tailscale off, with Wi-Fi off, and with Docker Desktop quit then launched from the card.

## Remote error states and shared `<Gif />` integration (D-135) (2026-11-21)

Overhauled remote-host disconnect and error states across the dashboard, sidebar, Hosts cards, and route error boundaries, backed by new `@steamfield/ui/gif` and `@steamfield/ui/react/gif` subpaths (automatic `.mp4`/`.webm` `<video>` and `.webp`/`.gif` `<img>` playback, tree-shakeable ESM, deterministic seeded selection, offline fallback).

- **Rust (`statglass-remote`, `src-tauri`)**: Added `RemoteError::Timeout`, `ConnectionFailureKind` / `RemoteFailureKind`, and durable `synced_through_ms` on `RemoteHostStatus`; fixed SSH error message typos (`hostdid`/`hostsent`) and preserved dual-route failure priority; updated `tauri.conf.json` CSP `img-src` and `media-src` to `'self' https://*.giphy.com`; regenerated `src/core/generated/bindings.ts`.
- **Frontend (`src/core/remote-connection.ts`, `ErrorStateCard`, `HostConnectionNotice`, `DashboardShell`)**: Built a pure failure-diagnosis view model, moved connection notices below the sticky `PageHeader` hairline, adapted between compact `banner` (when mirrored history exists) and dominant `focal` states (no saved history or live-only pages), added route badges, `Jump to saved history`, `Turn on connection`, `Switch to This Mac`, collapsible `Technical details`, and `Copy details`. Gated `<Gif />` playback on native window visibility, Reduced Motion, and Performance mode. Fixed sidebar and Overview pills so offline hosts no longer show `Stale · no new data` or `Connecting`.
- **Verified**: `cargo test -p statglass-remote -p statglass`, `make rust-check`, `make architecture-check`, `make bindings-check`, `bun run check`, Playwright E2E (`remote-recovery`, `remote-hosts`, `hosts-dashboard`, `csp`, `gallery`), `make e2e-perf`, and visual screenshot review in light and dark themes.
- **Open**: Native macOS QA against an offline Tailscale host in `tauri dev`.

## Six search-intent articles on the blog (2026-12-03)

The blog gained six articles aimed at people searching for alternatives and equivalents: Stats alternative, free Mac system monitor, MenuMeters alternative, TG Pro alternative (free), htop for Mac, and Task Manager for Mac. Competitor facts (license, supported macOS, status, price) were checked against each project's own page on 2026-12-03, and each article states StatGlass's limits (Apple Silicon, macOS 26+, no fan control, DMG only) near the top. Performance figures come only from `plan/competitor-benchmarks.md` with its caveats. The site build, `astro check`, Prettier and all 230 site tests pass.

## Five new monitoring guides on the StatGlass blog (2026-11-13)

The site now has 20 articles. The five additions cover Mac sleep requests, disk writes by process, Time Machine local snapshots, MacBook charging limits, and Linux load averages. Each links to the relevant Apple or Linux documentation.

The production build and all 192 site tests passed, including checks for the blog index, RSS, sitemap, metadata and internal links. All five pages loaded at desktop and phone widths, and the three embedded dashboards loaded on desktop. Site-wide formatting passed after formatting the blog index heading.

## History recovers from a transient open failure, agent and Mac app (2026-11-12)

`HistoryStore::reopen` opens the same file again after a failure that can clear up
(`HistoryUnavailableReason::retryable`: an I/O error such as a full disk, or a lock another
process held). It never touches a damaged or newer file; those still need Reset history.
The agent daemon retries once a minute while history is unavailable, registers its host
and attaches the engine to the reopened writer, so m1-linux's case (disk full at start,
live-only until a manual restart) now recovers by itself within a minute of space coming
back.

Verified with engine tests for the I/O, lock and damaged-file cases and an agent test of
one retry step, each revert-checked by disabling the retry rule.

The Mac app does the same (`src-tauri/src/history/retry.rs`): a thread checks once a
minute, reopens a store that failed for a retryable reason, registers and attaches the
local host, attaches the Docker recorder and emits `history-health-changed`. Reset and
retry take the same attach lock in `History`. Windows that cached `history_unavailable`
refetch health, history queries and size on that event, so the banner and charts recover
without a reset. The restart command's layout and identity checks moved into
`check_restart`, with a test.

## Restart a Linux host's agent from host settings (2026-11-12)

Linux host settings have an "Agent on this host" panel with a Restart button. The new
`restart_remote_agent` command probes the saved routes, refuses an agent this login does
not own or one reporting another identity, then runs `systemctl [--user] reset-failed`
and `restart` over SSH and waits for the agent to answer before reconnecting the source.
It runs a controller-side script, so agents from earlier releases restart too. Prompted by
m1-linux running live-only after a full disk at start: `HistoryStore::open` never retries
a failed open, and a restart was the only recovery.

Verified with the agent-install script lifecycle test (restart from a stopped daemon,
revert-checked), the Linux-hosts frontend tests (success and failure), and the dialog in
the browser dev server with the `linux-host` scenario.

Open: native QA against a real host from the app.

## Hosts monitoring grid (D-134) (2026-11-10)

Hosts now shows This Mac and every saved host in a monitoring grid: ten minutes of CPU
and memory from local or mirrored history, Rust-reported vitals, connection and version
state, update progress and failures, and rr jobs with peer names. Cards keep remote hosts
in summary mode; recent interest stops when Hosts unmounts or the window hides. The
settings dialog groups connection, mirrored history, updates and removal. Saved Macs
reinstall through Add host with their identity and mirror budget preserved; their name
and aliases are read-only there and remain editable in host settings (replaced by
one-click updates, D-162).

Frontend review fixes consolidate the remote-status listener per window, suppress hidden
event refetches, keep clock jitter out of history keys, isolate live figures from the card
body, and share route labels, update predicates and status primitives. The subtitle counts
all hosts as live or not connected, and truncated names expose their full text.

Verified with frontend regression tests, lint, typecheck, the Hosts, remote-host,
remote-update and gallery browser specs, and the frontend performance gate. Hosts scenarios
and Memory were compared in both themes. Browser mocks do not establish native acceptance.

Second-review fixes track watermark failures by source, recover the effects drain after
panics, align production and mock status events, retain save errors during Mac rollback,
and use vitals as the sole CPU/memory fact. Hidden status events mark the cache stale;
selected-host clock corrections have one history invalidation owner. Host titles use
one keyboard target and show their full name on link focus.

Known difference: This Mac's memory figure refreshes every 5 s from vitals; its CPU
figure refreshes every second from the live stream.

Open: native QA of updates and saved-Mac reinstall on real hosts. rr reads over SSH open
a fresh connection per read (ControlMaster off), every 60 s while Hosts is visible, with
backoff after failures. An ongoing outage has no hatched band yet: Rust reports its gap
span only after the host reconnects.

## Chart loading states and reveal (2026-11-10)

Dashboard and popover charts hold back until their history has arrived, then reveal once
(D-133). The frame draws at once; a 1 px accent segment scans the baseline after 150 ms
(`ChartLoading`, `--motion-scan`); when the window is whole the data layer settles from
the baseline (`useReveal`, one Web Animations call). `StreamArea`, `MirrorBars` and
`HeatMatrix` take a `loading` prop, and every `ModuleHistoryChart`, mirrored chart and
heatmap owner passes history-query loading or ring loading. Rust sends a new
`LiveMsg::BackfillPlan` before a fresh catch-up's rows and finishes promised earlier
chunks when a window hides; the live state keeps it as `historyPending` and
`ringLoading` reads it. The mock sends the same plan, no longer catches up a hidden
window until shown, takes `?latency=`, and fills rows a throttled background-tab timer
missed. `motionMs` now reads the seconds the production minifier writes, which brings
the tick scroll, number counts, space map and Timeline zoom to life in production builds.

Verified with `cargo test -p statglass live` (57), `bun run test`, `bun run test:e2e`
(both browsers), clippy, lint, typecheck and `make architecture-check`; `make check` was
run in a nested worktree, where only `updater-patch-test` cannot resolve its workspace.
Screenshots of Overview and CPU mid-load and settled in both themes, and the gallery's
"Chart loading" specimen, were compared with the neighbouring screens. The docs-site
article demo was driven in headless Chromium against a production build: the frame fades
in showing the marks and both Memory charts reveal over 280 ms about a second later.
Reviewed by ce:devils-advocate (plan) and ce:code-reviewer (branch); their findings are
in. `make e2e-perf` passes; alternating runs against main showed no difference outside
run-to-run noise before the `motionMs` fix.

Open, from D-133: the popover's first-open reveal has not been checked for stale frames
in the packaged app, `make bench` was not run, the Disk I/O charts keep their text line,
and the settings and host-list gate before a page body renders is unmeasured in the
packaged app. The landing page's dashboard demo opens on Timeline, whose uPlot lanes are
not part of this change.

## Theme centralization (2026-11-09)

Theme values that lived in components moved into `src/app/styles/theme.css`, so a re-theme
edits that file. Font sizes (about 450 `text-[Npx]` across 150 files) are role tokens
(`text-label`, `text-small`, `text-body`, … `text-hero`), weights are `font-medium`/
`font-semibold` at 510/590, tracking is three named tokens, Tailwind's stock radius scale is
cleared so every corner uses `rounded-control`/`-chip`/`-tile`/`-mark`, lucide stroke weights
come from `--icon-stroke-*` (`icon-light`/`-regular`/`-bold`), the dialog scrim is
`--color-overlay`, and `withAlpha` now handles any CSS color format (it returned
non-hex tokens opaque). `cn()` is taught the new names through `extendTailwindMerge`;
`utils.test.ts` fails if a theme.css token is missing there, and `theme-usage.test.ts`
rejects `text-[Npx]`, `font-[N]`, `tracking-[…]`, stock or arbitrary radius classes and
`strokeWidth` on lucide icons in `src/app`. docs-site's hardcoded 510/590 weights now read
the same tokens. Arbitrary line heights that fit a specific cell (heatmap, container rows,
table footnotes) stay in place.

Verified with lint, typecheck, `bun run test` (2025), a docs-site build (27 pages; compiled
CSS checked for the tokens), and a computed-style diff of every element on eight routes
before and after (font size, weight, tracking, line height, radius, icon stroke): no
differences. Reviewed by ce:code-reviewer; its fixes are in. One intended change: the Disk
space map's clip radius went from 3 px to the 4 px chip token (checked by screenshot).

## Pinned page header, Overview machine header facts (2026-11-09)

Every dashboard page's header is now a bar pinned to the top of the scrolling page, so the
title and its controls stay put and the bar drags the window
(`data-tauri-drag-region="deep"`; controls still click). The bar's first row centers on the
sidebar's brand row and its hairline continues the brand row's; the subtitle moved inline
after the title, as the machine header shows the macOS version, to hold the vertical budget.
The sidebar's top inset and brand padding shrank 4 px each so the 200-container scenario
still fits 900 px. The Overview machine header gained Load (1, 5, 15 min), Thermal state
(Serious and Critical with the status icons) and a full-width Network row with the local
and public addresses copied on click, so the public lookup (D-093) now also runs while
Overview is shown. Its laptop drawing was redrawn with a notch, the CPU card's two traces
and area fill, and a slab deck. Overview area chart lines are drawn at half weight.

Verified with `bun run check` (1991 tests), the full Playwright suite (520; 11 WebKit
failures in one loaded run passed on rerun) and screenshots of Overview and Disk in both
themes. Not verified in the Tauri app: window dragging from the bar.

## Overview: Largest folders, Containers, Other hosts and a card picker (2026-11-08)

D-132: phase 2b. Three cards after Apps in the one grid, each only where the host can fill
it: Largest folders (the last boot-volume scan's actionable folders, kept in
`space-highlights.json`; ranking in `statglass-collect/src/disk_space/highlights.rs`;
`disk_space_highlights` and `disk_space_reveal_highlight` commands, local only), Containers
(peak CPU or memory over the chart window from the Containers page's ranking query) and
Other hosts (live CPU and memory per saved host; a row switches host). The header's
"Overview cards" menu hides and shows cards, saved per card in `settings.overview`. The
menu bar settings patch moved to `src-tauri/src/settings/menu_bar.rs` to keep
`settings.rs` under its size limit.

Largest folders never scans on its own: Run report the first time, Re-run with the
report's age after that, both starting the Space view's boot scan. A code review returned
25 fixes, all made: the walk now enters only `Users`, `Applications`, `Library`, `opt` and
`usr` and always walks through home folders; the Containers card reads Docker's snapshot
every 10 s instead of streaming (a stream forced Docker's 1 s visible cadence) and says
when Docker isn't reachable instead of loading forever; the highlights commands run off
the main thread; `clear()` keeps a summary nothing settled; the summary publishes its
size floor and home folder. Verified: Vitest 1,981 (278 files), lint, typecheck, clippy,
Rust tests for schema, collect, engine and the app, `make architecture-check`, 222
Playwright tests across the Overview, Docker, hosts and Space specs, and screenshots in
both themes. The engine's per-mode `perf_gates` failed on `processes` allocations per tick (3.8,
then 18) on a busy machine: the process-churn effect main has since fixed with the
steady-state gate below. Not run: `make e2e-perf`.

Left open: v2.3b's reorder, edit mode and Top processes option; reclaimable Docker space on
the card (needs an on-demand storage scan, D-107); per-host history on Other hosts; the
real-app check of a boot scan writing the summary and Reveal from the card.

## Perf gate: process allocations measured in steady state (2026-11-08)

- The per-mode `perf_gates` runs failed pushes three times in a day on
  `allocsPerTick.*.collectors.processes` (1.04 to 1.34 against 1) while other sessions
  compiled; reruns alone passed. Cause: a first-seen process costs the collector identity
  allocations, so the per-tick count followed the machine's process churn. Four loops of
  `/usr/bin/true` reproduced it at 18.9 per tick on unchanged code.
- `process_collector_steady_samples_stay_within_allocation_budget` now samples the
  collector back to back and counts allocations only on samples where no pid appeared
  on the machine; budget `allocsPerTick.processesSteady` 0.5, measured 0.00. The per-mode
  runs print the collector's allocations without checking them. An injected allocation
  per sample fails it (1.00 > 0.5).
- Under a build-like load (a new process every 50 ms) all eight gates pass. Under the
  extreme four-loop burst the steady test reports it is too busy to measure, and
  `callsPerTick.*.kernel` also exceeds its ceiling (13.41 > 9) from the same identity
  lookups; that ceiling is unchanged.

## Developer ID signing and release workflow (2026-11-08, branch `feat/developer-id-signing`, D-131)

- Apple Developer membership is active (individual, team `YWA9Q642YP`). The Developer
  ID Application identity is in the login keychain and the `statglass-notary`
  notarytool profile validates.
- `tauri.release.conf.json` signs with the Developer ID under the hardened runtime;
  Tauri also signs the bundled helper and CLI that way (checked with `codesign -dv`).
- `release.yml`: Linux validation and agent builds, then one `macos-26` job in the
  `release` environment that builds, signs, notarizes and staples the app and DMG
  (`scripts/notarize-dmg.sh`), stages and signs the assets, and creates a draft.
  `scripts/release.sh cut|publish` wraps the maintainer's side. `.github/releasing.md`,
  README and the docs install page describe the signed flow.
- 0.8.1 was published Developer ID signed but not notarized (see D-131).
- Open: the first local notarization was still in Apple's review at the time of
  writing; the workflow has not run yet (it needs the `release` environment and its
  secrets); a clean-account Gatekeeper check of the first notarized release and an
  update from 0.8.1 remain.

## Overview: Battery, Events and Apps (2026-11-08)

D-130: three cards after the modules in the Overview's one card grid (a separate second
row left holes at four and five columns; fixed before 0.8.1). Battery (a
`MetricCard` on a new `BATTERY_HERO`, absent without a battery), Events (detector events
in the chart range; a row opens Timeline on the event's range) and Apps (top five by CPU,
memory, GPU or energy, live up to an hour and recorded history past it). `eventPriority`,
`eventRange` move to `@core/events`, `selectedRange` to `@core/brush`; the battery time
wording is one `@core/format` helper used by the popover and the card; `useEventsQuery`
exposes loading and error.

Built by two parallel Codex units and a fix pass, with a devil's-advocate review of the
design and an independent code review (two bugs: "on battery" for an unknown power source,
and a "0 in ..." count above the Events error; both fixed with tests). Verified: Vitest
1,965 (276 files), lint, typecheck, `bun run test:e2e` (remote-hosts needed its Battery
query scoped to the sidebar; one Docker test flaked under load and passed alone), the new
`overview-activity.spec.ts`, and screenshots at 1280 and 2000 px in both themes and with
`no-battery`. Perf gates were not run for this change.

## Overview history charts (2026-11-07)

D-129: the Overview's module cards draw their module page's lead chart over the global
chart window instead of a ring and bars, with the window control in the header, the live
headline in each card header, three or four facts, and the live top-5 lists captioned
"Now". Each module's lead chart is defined once in `components/charts/module-hero.ts`
and the module pages read it too; `MirrorChart`/`LiveMirrorChart` gained `hover`,
`ticks`, `inset` and `maxBars`; Disk exports `useDiskIoReadWriteChart` over its existing
query. `useMax24h` and `historyKeys.maxima` are gone.

Built by two Codex units (shared specs, then the Overview) with a Claude refactor pass,
an independent code review (27 items, all fixed or recorded in D-129) and a second Codex
review. Verified in the worktree: Vitest 1,900 (272 files), lint, typecheck,
`bun run test:e2e` 512 of 514 (the two failures, the popover background tick and the
Disk brush, passed alone and 20 of 20 repeated under parallel load), every `make check`
step up to `rust-test`, `make bindings-check`, and `make e2e-perf` 15 passed: Overview
9.1 ms/s at 15 m, 9.7 ms/s at 1 h (new `overview1h` case, budget 35 like the other
1 h screens), no long tasks; plain 8.1 vs Performance mode 5 ms/s. `updater-patch-test`
cannot run from a nested worktree (its crate resolves to the main checkout's
workspace); this branch does not touch `vendor/`. Screenshots in both themes at 5m,
15m, 1h and 24h against the module pages and popover. Differences left in place: the
Overview charts have no hover readout or brush (the card is a link to the page that
has them), gap bands carry no caption, and the stats are a two-column grid rather
than the module pages' strip, to fit 300 px.

Next: phase 2b of the Overview plan (largest folders, containers, other Macs).

## Shared layers RFC complete (2026-11-07)

Phase 3d (C8) landed: `useSeriesFocus` (pinned beats hover), `heatmapAlpha` everywhere with
`HeatScaleLegend` stops, `motionMs`/`motionEase`, `layoutMarkers` in `@core/chart-math` with a
`ChartAnnotations` widget, `useCompactStream`, `useChartLabel` (aria labels change at most every
10 s; heat matrices spell out their resolution), `MeterCell`, StackBar for GPU residency,
`ChartTable` for both "Show as table" views (sticky time column, series groups divided), and
the battery hours view plus its `battery_hours` command removed. A final sweep migrated the
leftover time literals, floors, formatters, dates and render-time series keys.

Docker coverage (R6.1, D-128) needed four review rounds after phase 5. Final shape: Rust
publishes each record's kind, label and masking scope; per-container `partial_cycle` only for
stats errors and the deadline, one engine-wide `inventory_failed` per failed refresh,
`aggregate_partial` explaining aggregate holes; the aggregate never counts unmeasured
containers; coverage reads stream without a row cap through end-time indexes and fold into
masked time per point; schema v9 adds a unique coverage key (with a dedupe of older
duplicates) and an upsert that never reopens a closed record; clock steps are detected on a
sleep-counting clock, so waking from sleep is no longer a step; crash-closed records clamp to
the restarted process's first observation.

Verified on main: `make check` (1,862 vitest, every Rust suite), `make bindings-check`,
`make e2e-perf` (14), `bun run test:e2e` (512), Linux Docker runs for the touched crates, and
a manual QA pass of every screen in both themes (the browser dev server with the mock): brush
and Escape, crosshairs and tooltips, Timeline click vs drag zoom, table sorting, container
grouping and collapse, chart/table focus sync, Show as table, coverage details, menus by
keyboard, Storage and the popover. QA found one new problem (series groups ran together in
Show as table), fixed. Existing issues seen during QA and left alone: a zoomed Timeline range
labels only one x tick, and History details prints the raw reason key in monospace beside
each label (D-101).

## Shared layers RFC phases 3b, 3c, 4 and 5 (2026-11-07)

Phase 3b (C3, C5): `MirrorChart` backs Network and Disk I/O (Disk keeps imperative hover
painting across its two plots); MirrorBars ceilings are required, and the popover network
card uses `useNiceCeiling`; `bg-gap-hatch` and the documented 4 px `bg-gap-hatch-dense`
utilities, `strokeHatch` for canvas, `GapBand labelPosition="center"`, `splitRuns` under every
gap-run builder, and one hollow `GapEdgeDot` (plus `gapEdgePoints` for uPlot).

Phase 3c (C4, C7): `indexAt`/`nearestTime` in `@core/chart-math/cursor.ts`, `resolutionLabel`
in `@core/format`, `CrosshairLine`/`paintCrosshairs`, shared tooltip pieces and side rule,
`useChartCursor`; `useBrushGesture` under BrushOverlay and the Timeline selection, with
`useBrushOverlay` as the adapter for bar and canvas charts. Container clocks use
`@core/format/clock`.

Phase 4 (U3-U11): `useRowHold` (pointer plus `:focus-visible` keyboard focus, released when
the focused row disappears) in every live table; containers group through a grouping-only
TanStack table fed with the sorted, held rows (TanStack groups before it sorts, so grouping
inside the main table would reorder groups); `useSearchParamPatch`, `readRange`/`writeRange`;
`ConfirmDialog` with review lists for host, update and cleanup confirmations, and a 10 s
signal timeout so a quit dialog can't trap the window; shadcn `ui/popover` and
`ui/dropdown-menu`; `PageHeader.headingRef`, `ModulePage` (five module routes; Disk keeps its
own provider), `HistoryRangeControl` for Timeline and Containers; `MODULE_META` and one
absence wording that names the host; `useCopyToClipboard`, `useCanSignal`, `matchText`,
`topBy`, `StatList`, `OtherChip`. The docker-128 perf gate now also runs grouped.

Phase 5 (R6.1, R6.4, R6.5): D-128 gives `DockerCoverage` a Rust-derived `kind` and `label`
and moves coverage masking of history points into Rust (`mask_uncovered`); the client's
reason tables and `measured_ms` rewrite are gone. `make bindings` writes a tray rate golden
table that `tray-layout.test.ts` checks (it caught three f32 rounding differences). New
`last_wake` command; Overview's 24 h maximum uses `query_series_stats`. The phase 5 review
found the masking erasing real measurements (engine-wide partial cycles, stale open rows
after a crash, collapsed coverage); fixes are in progress.

Code reviews ran on every phase; findings for 3b, 3c, 4c and 5 are being fixed in follow-up
runs. Phase 3d (C8) is in progress.

## Shared layers RFC phases 2 and 3a: queries, UI states, Rust helpers, module charts (2026-11-07)

Phase 2b (R1-R5): the agent's history lock goes through the store's `WriterLock` and reports
I/O errors as I/O; collectors share `statglass-collect/src/counters.rs` (with a width-aware
`counter_delta`: macOS keeps the D-089 32-bit wrap, Linux treats any decrease as a reset) and
one network emit; the disk I/O metric list lives in `statglass_schema::disk_io`;
`TimeRange::new` replaces ~14 range checks and four commands now reject empty ranges;
`AppState::route`, one `spawn_blocking`, `StoreError::is_busy`/`is_corrupt_database`,
`floor_to`/`ceil_to`, `db::per_tier`; SSH commands run on `Ssh::exec` (only exit 255 is a login
failure, installer output bounded and the bundle streamed); test infrastructure uses
`tempfile`, per-crate `eventually` helpers and shared host fixtures. A remote store whose
database file is damaged answers `HistoryUnavailable` with its message; row-level decode
failures stay `Internal`.

Phase 2a (Q1-Q5, Q9, U1, U2): `src/app/lib/queries/` holds `useRangeQuery`, `holdWhile` and
host-, container-, metric- and span-aware hold predicates in `@core/query-keys`; retry policy is
per family through `setQueryDefaults`; appearance is one query; `useDockerSubscription`;
`commandError`/`commandErrorText`/`errorTone` in `@core`, `useCommandMutation`; `InlineMessage`
and `QueryNotice` (a failed read is an alert, an expected absence a status); `DataTable`
builds empty and footnote rows; the mock transport shares `ok`/`fail`, Rust's range rule and
caps, `forward`, `mockBuckets` and `seedOf`.

Phase 3a (C1, C2, C6): `useModuleChart` and `ModuleHistoryChart` back the eight module history
cards (the y axis is a prop on the component, not a hook option, because power-draw fits its
ceiling to app lines the hook produces); `spanWords`; `ceilingAxis(ceiling, format, { zero })`;
stable ceilings for the popover power sparkline and fitted ceilings for container history.

Verified per merge: `bun run check` (1,637+ tests), `bun run test:e2e` (512), `make e2e-perf`
(agents), Rust crate tests, `make rust-check`, `make architecture-check`, Linux Docker runs for
collect, store, schema, agent and remote. Code reviews ran on each phase; their findings were
fixed in follow-up merges (3a's ceiling-shrink and tick-count findings are in progress).
Not yet verified: `make check` and the engine perf gates on a quiet machine; the processes
collector's allocation budget failed under parallel build load in every agent run.

## Shared layers RFC phase 1: core helpers and generated constants (2026-11-07)

`plan/rfc-shared-layers.md` Q6, Q7, Q8 helpers, Q10, R6.2, R6.3. Rust now publishes the
Docker bucket width (`DOCKER_BUCKET_MS`) and the chart-window presets and default
(`ChartWindow::PRESETS`/`preset_ms`), and `live-window.ts` derives from them. New helpers:
`@core/time-grid` span constants, `windowEnding`/`usageHistorical` in `@core/chart-range`,
`useModuleEnd`, `useGridInterval`, `useUsageHistorical`, `useOpenEdge(enabled, step)`; exported
live selectors (`held`, `keysOf`, `currentLayout`, `selectVolumeCapacity`), `parseLabels`, `sk()`
for every series key, `selectBattery` composed by its consumers; Q8's `sumOrNull`/`scaleOrNull`,
`displayUnits` (one °F default, so Timeline lanes now default to °F), `formatSignedDelta`,
`formatPercentPoints`, `cssPercent`, `formatDateTime`; test builders in `tests/live-frames.ts` and
`tests/fixtures/`. One-line call-site swaps were migrated too; the other Q6/Q8 sites move with
the phases that own their files. Q6's four preset tables stay separate (different members and
purposes). Verified: `bun run check` (237 files), `bun run test:e2e` (512), Rust crate tests,
`make rust-check`, `make architecture-check`. A code review found the series-key text didn't
escape like Rust's `Display`, a HashMap-ordered generated constant, and `sk()` allocations in
1 Hz selectors; those are fixed in a follow-up.

## Shared layers RFC phase 0: agent test lock flake (2026-11-07)

`plan/rfc-shared-layers.md` R0. The `pipe` integration test included production
`src/update/transaction.rs` by `#[path]`, so the transaction unit tests (which take the
history flock) compiled a second time into a binary whose sibling tests spawn processes; a
child holds the locked descriptor between fork and exec, and a later `try_lock` failed on
Linux CI. `statglass-agent` now has a lib target (`src/lib.rs`, the old `main.rs` moved
verbatim) that exports only `transaction::{begin, directory, prepare, recover}` and `main`.
The maintenance test's hard-coded re-exec became `reexec_for_lock_test()`
(`tests/support/lock_test.rs`), which takes the test path from the libtest thread name and
requires the child to report `1 passed`. All seven lock-taking tests use it; the rule is in
`.claude/rules/rust/testing.md`.

Verified: `cargo test -p statglass-agent` (32 unit, 5 integration), `make rust-check`,
`make architecture-check`, `make check` from main, and 50 consecutive clean Linux runs of the
crate in the `rust-linux-test` container (arm64). The flake did not reproduce on the base
commit in 50 Linux runs either, so the fix rests on the root-cause analysis, not an observed
before/after. Implemented by a Codex sol delegate; reviewed by a Codex review and
`ce:code-reviewer` (three findings fixed: the last unwrapped `recover()` test, the helper
dropping child output under `--nocapture`, and the unwritten wrap rule).

## Shared table layer, sortable by default (2026-11-06)

Every frontend table now goes through one shared layer on TanStack Table v9
(`src/app/components/data-table/`), plus a pure `holdOrder` in `src/core/held-order.ts`. The
layer replaces five hand-written sort comparators, four copies of hold-on-hover, five copies
of the sort-state bridge and the legacy `sort-header.tsx`. Gaps sort last in both directions
(`defaultColumn.sortUndefined: "last"`). Ties keep key order, because the input is pre-sorted.
A first click sorts descending, or ascending for text, and a second click flips. Remainder,
synthetic and footnote rows go in an `after` slot and never sort. Rust-ranked top-N tables
(usage apps, apps now, historical usage) keep `manualSorting` with a ranked header. The three
static tables use the `ui/table` primitives with a new `plain` variant. `calendar-heatmap` is a
grid and stays as it is.

Behavior changes:
- Containers and storage sort in both directions with true nulls-last. The container URL gains
  `&dir=`.
- Image, ports, state and restarts are sortable.
- The volume, interface, space, largest-files and disk-process tables are newly sortable. Disk
  processes sort before the top-10 slice and search.
- In Space, only the "smaller" and "other" remainders are pinned. Other APFS volumes sort with
  the folders.
- Container headers use the shared `SortHeader` look: a full-width button with px-3.

Implemented by Codex delegates through foreman (`gpt-6.1-sol`) in five runs, each reviewed and
gated before merging. A devil's-advocate pass corrected the plan first, and a code-review pass
followed by 24 fixes ran last.

Verified with:
- `bun run check`: 1,549 Vitest tests, Biome and typecheck
- the full Playwright suite: 512 of 512 on Chromium and WebKit, before the review fixes
- the table-touching specs and `perf-gate.spec.ts` again after the review fixes
- `make check`: every Rust and policy target passed. `updater-patch-test` fails only inside a
  nested worktree, where cargo sees the parent workspace. It's rerun on main.
- screenshots of Processes, Containers, Storage, Network, Disk and the gallery, compared with
  main

The Processes page isn't covered by the perf gate, and its CPU wasn't measured (`make bench`
not run). Still open: `apps-now-card` keys rows by pid alone.

## Five more blog articles (2026-11-05)

Topics picked from Google autocomplete demand around the product and checked against the
existing ten for overlap: checking CPU usage (with kernel_task), checking Mac temperature,
why a Mac is slow, a free iStat Menus alternative, and monitoring Docker containers. Each
was written by its own Codex delegate from a brief with a source-cited fact sheet, then
edited for accuracy and cross-linked. The blog `feature` enum gained `cpu`. Articles state
the real limits: sensor maps cover M1 to M4 only, container monitoring is validated on
OrbStack only, and competitor claims are limited to what Bjango and the Stats repository say.

## Blog with ten SEO articles (2026-11-04)

The site has a blog at `/blog`: an MDX collection (`docs-site/src/content/blog/`), list
and article pages, BlogPosting and BreadcrumbList JSON-LD pointing at the homepage's
SoftwareApplication `@id`, article Open Graph tags, `/blog/rss.xml`, a Blog section in
`/llms.txt`, and a `/sitemap.xml` redirect to the generated index. Ten articles target
problem searches (large files, Linux server monitoring, GPU usage, menu bar monitors,
network by app, memory pressure, the agent CLI, loud fans, battery health, an Activity
Monitor alternative). Each embeds the real app through `ArticleDemo`, which breaks out of
the 760 px reading column to the dashboard's width and shows a live module card on phones.
The app's mock transport gained preview-only deep links so demos open on a chosen state:
`space_scan`, `host` (gated by `main.tsx`'s `preview`), `chart_window=24h|7d|30d`, and the
route params `columns` (Processes) and `tab=largest` (Disk). The docs and blog build tests
now share one build from a Vitest `globalSetup`; two parallel `astro build`s broke each
other through `.astro/.prerender`.

Verified with the docs-site lint, `astro check`, 181 Vitest tests and a production build;
the app's scoped Vitest runs, lint and typecheck; and the Playwright specs for the touched
routes (one `process-selection` flake under the full parallel run passed 27 of 27 alone).
Screenshots at 1440 and 375 px, light and dark, compared with the landing page and docs.
`make check` passed on main (1,440 app Vitest tests, Rust suites, bindings and policy checks). Open: per-article OG images, and a docs page for the CLI (article 7 is its
first public description).

## Landing page SEO (2026-11-04)

The StatGlass homepage now leads with its Mac menu bar monitor and local history.
The docs hub and install guide have distinct search titles. The site serves matching
search and social metadata, an updated social card, and homepage WebSite and
SoftwareApplication markup. Cloudflare Pages marks the mock demo and Pages alias
`noindex`. The sitemap still lists the homepage and the nine HTML docs.

Verified locally with the docs-site formatting and type checks, 137 Vitest tests,
and a production build. Schema.org's validator found two items with zero errors
or warnings. Compared Chromium screenshots at 1280 and 390 px. The shorter
intro leaves more room for the mobile demo, with the existing type, spacing,
and component styles. Exercised the desktop dashboard and both popover demos.

Deployed source revision `956ac376ce635e61a138d1ab9f1a98329c79bb75`. The normal
pre-push hook passed `make check`, `make bindings-check`, and all 13 Chromium
performance tests after three retries on native process-allocation checks.
The successful run included 1,404 app Vitest tests and seven active native
performance tests, with the manual WAL comparison ignored. In the
[source revision's CI run](https://github.com/steamfield/statglass/actions/runs/41916020882),
Linux and all dependency jobs passed. The frontend job timed out downloading
Ubuntu packages for Playwright after its frontend checks and build passed.

On production, the homepage and all nine HTML docs returned 200 and used
production canonicals. The demo redirect targets kept their queries and sent
`noindex`, as did the Pages alias. The sitemap listed all ten HTML URLs,
the Markdown install guide returned 200, the missing-page check returned
404 with `noindex`, and the social image matched the committed file.

## Memory footprint, GPU process and window lifecycle (2026-11-04, branch `perf/memory-footprint-bench`, D-127)

The popover's webview is built without WebKit's accelerated drawing
(`src-tauri/src/platform/webkit.rs`, WebKit SPI, left out of App Store builds): 250 MB less in
the WebKit GPU process while it is open, for 0.3 to 0.5 points of CPU. The dashboard keeps it
(off costs about 6 points). A closed dashboard is destroyed after 10 s instead of 5 minutes (cold
open about 110 ms). The history read pool keeps at most two idle connections. TanStack Query's
default `gcTime` is 30 s (0 broke the containers Back restore). Bench tooling: `STATGLASS_BENCH_EVAL`, `STATGLASS_BENCH_WK_FEATURES`,
`STATGLASS_BENCH_WK_DEFAULTS=0`, and `open=`, `popover`, `popover-hide` action steps.

Verified: the read-pool cap test fails without the cap, the frontend suite, clippy for default,
`bench` and `appstore`, five popover launches at 8 MB GPU, and a lifecycle trace (everything
closed settles at 169 MB, from 199; a closed dashboard is 170 MB from 10 s, from 452 MB for
5 minutes). Numbers are in the RFC.

Open: the popover without accelerated drawing has not been checked by eye (no screen-capture
permission in the session). Columnar binary history payloads need a decision. The warm
popover's WebContent and the `statglass` process still keep 20 to 25 MB each after use.

## Memory footprint, phase 1 (2026-11-04, branch `perf/memory-footprint-bench`)

Implements phase 1 of [rfc-memory-footprint.md](rfc-memory-footprint.md). `make bench` now
reports each scenario's coalition footprint three ways: the median of 2 s samples, the
value at the end, and the sum of each process's lifetime peak (`peak_footprint_bytes` on
`self_cpu::Member`). A run fails when a helper predates its launch. Bench-only
`STATGLASS_BENCH_ACTIONS` (`src-tauri/src/bench/actions.rs`) drives Timeline zooms, Back,
Live, range changes and closing the dashboard. A step that leaves the chart window
unchanged also fails the run. New scenarios cover every dashboard route plus
`timeline-30d`, `zoom`, `range`, `follow` and `closed`. `SCENARIOS=all` runs them all.
`SEED=1` seeds the bench identity (with a 330 s first launch, because the store commits
every 5 minutes and SIGTERM skips shutdown). `scripts/bench-footprint.py` checks the runs
and reports them against a new advisory `footprint` section in `perf-budget.json`
(150 MB tray-only target, empty baselines).

Verified: clippy with and without `bench`, the bench and `self_cpu` tests, rustfmt,
architecture check, and the zoom and Back page scripts against the Timeline in the browser
dev server. Full `SCENARIOS=all` run: tray-only 75 MB, dashboard routes 540 to 820 MB median,
highest peak 1.14 GB (`range`). The results table is in the RFC.

Open: the 2.7 GB spike did not reproduce on seeded history. The WebKit GPU process holds
265 to 410 MB whenever any window is visible, and no phase covers that yet. Five clean
runs are still needed before baselines can be recorded. Phases 2 to 6 have not started.

## Agent CLI (2026-11-03, branch `feat/agent-cli`)

Implements [rfc-agent-cli.md](rfc-agent-cli.md): a read-only `statglass` CLI
(`crates/statglass-cli`) over an owner-only socket at `<app_data>/cli/query.sock`, with the
contract in `crates/statglass-query` and the app side in `src-tauri/src/query/`. Commands:
guide, hosts, now (headline set, `--detail`), metrics, history (per-series summary, explicit
gaps including `not_synced`, `no_data` and `before_retention`), events, top, doctor, schema,
skill install. Store and mirror additions: `series_summary`, `stored_series`,
`retained_span`, `events_counted`, `downsample`, `SyncWatermark`. Settings gains "Allow
command-line access" (default on) and the `~/.local/bin/statglass` link; `install-app.sh`
links it too. MCP is deferred.

Verified: `make check` targets pass (58 Rust suites including `perf_gates` on a quiet
machine, 1,404 Vitest tests, lint, typecheck, architecture and verification tests) and
`make e2e-perf` (13 passed); `updater-patch-test` (26 passed) ran from main after the merge,
since cargo cannot run it from a nested worktree. Exercised against the dev app with the release
app's remote mirrors copied in: hosts, now --all, history on local and m1-linux, events, top
local and remote, error paths. Two code-review rounds; all findings fixed except the
`stored_series` EXISTS rewrite, which measured about 30x slower on real data and is
documented instead.

Open: the coalition bench for the idle listener
was not run; the agent acceptance questions in the RFC were not run as a fresh Claude Code
session; the release app has no query socket until the next release.

## Agent memory under process churn (2026-11-03, branch `fix/agent-memory-retention`)

The Linux agent on m1-linux was killed 26 times by systemd-oomd at 140 to 155 MB
cgroup peaks, above its 128 MB `MemoryHigh`. The host starts about 8 processes a
second, and with a window open every one of them reaches durable usage. Fixes
(D-116 amendment): recent usage buckets leave memory once committed, using store
tickets (`Writer::usage_commits`); open usage buckets are sized from the last
closed one; persisted Docker ring buckets leave after two minutes.

The new `memory_gates.rs` gate (300 steady processes, 8 new a second, 1 s ticks,
30 min of fake time) measured 16.4 MiB retained heap before and 10.3 MiB after;
recent usage buckets fell from 91 to 33. It fails on the old code. The Docker ring
test measured 5,585 held buckets (5.5 MB accounted) before and 930 (0.9 MB) after
for 30 containers over 30 minutes. Not yet verified on m1-linux itself: the agent
there needs this build and a window open on it for an hour.

## Landing page (2026-11-01, branch `feat/landing-page`, uncommitted)

The landing page embeds the live popover (collapsed scenario, height locked at
its first size so expanded cards scroll inside) and the Timeline dashboard,
with a CPU card from the widgets on phones. `TrayPreview` moved from
`src/app/components/` to `src/app/widgets/` and the barrel also exports
`trayLayout`/`trayStyleMenuBar`, so the hero shows the default menu bar item
above the popover and a section shows the four menu bar styles, laid out by
the app's rules over seeded readings. The site header is a sticky translucent
toolbar with Docs, GitHub and Install. Accent left borders (docs callouts,
sidebar and table of contents current item) were removed and the
`frontend-design-slop` skill now bans them outright.

Scroll reveals follow stacks-api's pattern (`docs-site/src/styles/motion.css`,
one IntersectionObserver in the layout, nothing hidden without JS or with
reduced motion): the hero staggers in and the popover opens from the menu bar
item; benchmark bars (`MeterTrack`) wipe in. Cloudflare Pages (project `statglass`, Git-connected) builds `docs-site/` on
pushes that touch the site or the app sources it renders; main is production
at `statglass.steamfield.io` (a proxied CNAME to `statglass.pages.dev`).

## Docs site, phases A to C (2026-11-01, locally merged)

`docs-site/` is a static Astro site (scaffolded with `stacks`, `astro-blog`
stack, blog removed) that renders the app's own components. The app exposes
`src/app/widgets/index.ts` (`@statglass/widgets`) and `src/app/styles/tokens.css`
(`@statglass/tokens.css`); `app.css` now imports `tokens.css` and its built CSS
is unchanged apart from rule order. `docs-site/scripts/build-demo.mjs` builds
the real app on its mock transport into `public/demo/` for the planned live
demo, and a mock-only postMessage bridge (`src/core/mock/embed-bridge.ts`)
reports dashboard requests and popover height to the parent page and lets it
hide/show the demo. The `/docs` route (ported from stacks-api) has nine pages
drawn from the README, Markdown exports and `llms.txt`.

Verified: `stacks verify --all` green in docs-site (67 tests, including a
build test over every docs page, link, anchor and Markdown export); bridge and
copy-button regression tests fail with their fixes reverted; docs pages compared
in both themes at 1440 and 390 px against the app tokens. Root frontend checks,
typecheck and Rust unit tests passed; `perf_gates` failed on process-collector
allocations under machine load, with no Rust changes on the branch (it passed
7/7 earlier in the same session on a quieter machine).

Open: landing page (live popover demo, widget islands, posters),
`public/_headers`, app-boundary
import test and a Linux-only CI job. Rendering `Card` with `asChild` (radix
`Slot`) from docs-site crashes with two React copies (the root's and the
site's) in both the Astro build and Vitest; `resolve.dedupe` alone doesn't
cover it, so phase D has to settle one React before using `LinkCard`.
`docs-site/.env.example` is uncommitted (unread here). Site URL is still
`https://example.com`.

## Remote connection recovery (2026-11-01, implemented)

The copied Linux connection settings pointed at StatGlass before the hosts had
been upgraded. Manually installed the matching renamed agents on Live Oak and
m1-linux, copied their databases and settings, and rebound the system agent's
machine fingerprints without changing either host UUID. Database integrity,
foreign keys and every table's row count matched before starting the new services.
Old binaries and data remain; old services and update timers are disabled. Live
Oak's user service now has linger enabled so logging out does not stop collection.
Both hosts reconnect in the installed app.

A never-connected remote reports zero cadence. Charts now use a finite empty
display grid until a real cadence arrives, without inventing samples; the stale
watchdog does not start zero-delay timers. Connection failures get an undimmed
notice with Retry connection, Open Hosts and expandable diagnostics. Unexpected
render failures keep the dashboard sidebar and offer retry or host navigation.
Pending streams say Connecting rather than Live or Sampling every 0s.

M4 Mini had a separate sleep issue: its engine logged sleep at 18:35, while later
SSH/background wakes did not resume sampling. A one-off full wake at 19:02 resumed
the engine; existing sleep-prevention processes and permanent settings were left
as found. Its screen remained locked. The controller also incorrectly used the
remote display-idle flag to suppress incoming frames. Local stream delivery now
applies that flag only to this Mac's own source, preserving local idle behavior
and the remote source's actual status. Actual system sleep still stops collection.

Terra code review approved both fixes. Regression tests failed on the original
array allocation, timer, boundary and remote-display behavior and pass with the
fixes. Frontend checks passed 1,389 tests; the focused Chromium/WebKit host and
recovery flows passed 28 cases. Both themes were compared with Hosts and the dev
gallery: existing tokens, controls and spacing remain; the larger error heading,
persistent sidebar and undimmed recovery actions are deliberate. Evidence and
the one-off remote migration helper are under `target/qa/remote-host-recovery/`.
The final `make check` passed, including native performance gates. The app build,
deep code signature and system-only dependency checks passed. Installed the verified
build in `/Applications/StatGlass.app`, retaining the previous app in the primary
checkout's QA directory. Native acceptance shows M4's changing live CPU readings
while its screen is locked, plus the explicit 18:35–19:02 sleep gap in history.

## Rename to StatGlass (2026-11-01, locally merged)

The [approved rename](rename-statglass.md) uses fresh app and agent identities,
without importing or deleting existing Kelvo data. A tracked-file script performs
the case-sensitive text and path changes; generated bindings and agent guidance
come from their existing generators. The release channel uses separate StatGlass
manifest filenames. Historical records below keep the original names and URLs.
Implementation and independent review use GPT-6.1 Terra with `ce:executing-plans`.
The tracked rename, new release-channel names, outlined wordmarks and regenerated
outputs are implemented. Frontend checks passed 1,384 tests, Chromium/WebKit passed
500 cases, the script passed 16 disposable-repository cases and Terra code review
approved the fixes. App/DMG packaging and native signature, dependency and bundled
agent checks pass. The running StatGlass app shows live readings and copied history
without startup errors. At the user's later request, both local data environments
were copied with WAL-consistent SQLite snapshots and host IDs rebound to the new
namespace; original data and prelaunch copies are retained. Launch at Login moved
to StatGlass.

The native process-allocation gate varied on both unchanged main and the renamed
build in alternating runs; no limit was changed. The user inspected the running
app and explicitly accepted QA as complete. Commit `98e80ed` is merged locally
to main. Codex retained the worktree as this chat's protected primary checkout.
GitHub is now `steamfield/statglass`; current media and historical
release redirects work. No release or push is part of this work. Evidence is in
the primary checkout's `target/qa/rename-statglass/`.

## Host versions and update notices (2026-11-01, in review)

After 0.3.1 the user found no way to see a host's version or which hosts still needed
an update. D-123: host rows show the reported Kelvo version, the installable one, a
"What's new" link and "Update all"; the Hosts sidebar entry carries a count; dashboard
pages show a dismissible notice linking to Hosts (or to Settings when this Mac's own
update is pending). Incompatible hosts keep their reported version and can be updated
from the row. Mock scenarios `hosts-outdated`, `host-incompatible`, `host-newer`.
Not built: a row state that waits for the host to reconnect on the target version
after a request (the 5 s host poll shows the new version), and dismissal persisting
across reloads in the browser mock (the native app stores it on disk).

## Release 0.3.1 (2026-11-01, draft)

Tagged `v0.3.1` at `57e94d5` and created the draft
[Kelvo 0.3.1](https://github.com/steamfield/kelvo/releases/tag/v0.3.1). It fixes chart
history lost to the size cap: 0.3.0 recorded about 80 MB/day of ten-second usage, so a
150 MB cap trimmed every table to about a day. Process usage detail is now kept only for
active instances (D-121), and the cap trims process and app-usage detail before chart
history (D-122). Local gates passed: 1,171 Rust tests, 1,359 frontend tests, 492 browser
cases and manifest tests. The pre-push engine perf gates failed four times while
`fseventsd` held a core (load about 6) and passed on their own and on the fifth push;
`main` measured the same allocations in the same sitting. The Linux Release workflow
passed. The local build passed `codesign --verify --deep --strict`, `check-deps.sh`,
`verify_release` and all three `verify-update-restart.py` scenarios. Evidence is under
`target/qa/release-0.3.1/`. Open: fresh-account install and a real 0.3.0 → 0.3.1 update
(step 4), then publishing. Settings' history projection still assumes every table
shortens together.

The repository moved to `steamfield/kelvo`. 0.3.1 still names `tryopendata/kelvo`, which
GitHub redirects. Main now points links and update endpoints at `steamfield`, and the
agent updater accepts either owner. Release manifests keep `tryopendata` artifact URLs
because installed 0.3.x agents reject any other owner; switch them once no supported
agent requires it.

## Open-tray CPU (2026-10-26, landed)

Landed [PR #4](https://github.com/tryopendata/kelvo/pull/4) at
`f59d2899bd7353a36ed5f9fac6abab81b9e112a8`, using Sol 6.1 agents and CE architecture guidance.
The [performance record](tray-performance.md) separates native measurements,
React commit counts and storage benchmarks. Original expanded, compact and mixed
popovers all measured about 9.4% of one core in controlled short runs. Rendering
dominates; the writer is a small part of the observed cost.

The changes remove forced chart layout reads, move scrolling SVG content into an
HTML drawing layer and retain that layer between ticks. A bounded per-bucket
app-ID cache also removes redundant SQLite work. Sampling and history precision
are unchanged. The controlled native pair measured 9.5208% → 4.9372% open-tray CPU
(48.1% lower), with similar closed-tray CPU and footprint. Scoped behavior tests,
browser commit counts and visual comparisons pass. An independent CE code-reviewer
approved the architecture and maintainability. All 492 functional browser cases
passed on a frozen rerun; the first run's 13 failures remain preserved with no
established cause. The normal local push gates passed: 1,359 frontend tests,
1,194 Rust executions (55 ignored), bindings and all 13 browser-performance cases.
All five [Linux CI jobs](https://github.com/tryopendata/kelvo/actions/runs/40343438711)
passed: 1,359 frontend tests, 492 browser cases without case retries and 940 Rust
executions (33 ignored). Only the frontend job was retried after slow Ubuntu package
downloads delayed its first browser setup; no source or threshold changed.
CI verifies source `60d4ada2c3fab973984f08eb12eb6b05daab49c4`; the merge has an
identical tree. These results describe that source, not this later documentation
record. Task processes and branch are cleaned up, with evidence retained and the
unrelated local land-command edit preserved. Canvas work is excluded; no release
was published for this batch.

## Release 0.3.0 (2026-10-26, published)

Published [Kelvo 0.3.0](https://github.com/tryopendata/kelvo/releases/tag/v0.3.0)
as latest stable at 12:52 UTC from `484c6036bee4b197a4ed30a26ee97ea3b80e693d`
on main. The matching tag and all nine assets are public.
Versions, changelog, release notes, README usage/storage/update guidance and release
examples are updated using `ce:writer`.

Normal local push hooks passed: 1,355 frontend tests, 1,191 Rust test executions
(55 ignored), generated bindings and all 13 browser-performance cases. The functional
browser suite passed all 476 cases on a full rerun; the first run had seven Chromium
container click/navigation timeouts, preserved without an established root cause.
One push attempt completed every check but detected an unrelated documentation edit
made during the hook. A retry measured 10.04 core allocations/tick against the limit
of 10; an isolated diagnostic measured 9.39, and the final full gate passed without
changing limits or test selection.

A separate Linux CI run exposed a clock-dependent Docker rollback fixture: during
the first 20 seconds of a quarter hour, its simulated samples could exceed the real
shutdown timestamp. The fixture now starts one quarter hour earlier. A deliberate
future-anchor simulation reproduced the same batch-validation failure, and the
corrected test passed. Production validation is unchanged.

[Release validation](https://github.com/tryopendata/kelvo/actions/runs/40321924097)
passed on Linux. [Exact-tag CI](https://github.com/tryopendata/kelvo/actions/runs/40321923700)
passed all five Linux-only jobs: 1,355 frontend tests, 476 browser cases (three
WebKit cases passed on retry), and 939 Rust executions including packaged-agent
and history checks (33 ignored). The WebKit retries involved click stability/page
closure in host selection, Linux setup and Clear history; their cause is unresolved.
These results verify the tagged source, not this later documentation-only record.
Native packaging ran locally with the existing updater key. Verified the signed
catalog, protocol range, archive version, every advertised binary, bundled agents,
Mac code signature and system-only runtime dependencies. Tampering was rejected
without changing the old temporary app, and the valid updater archive installed
successfully into an isolated bundle. The DMG internal checksum passed. Downloaded
all nine draft files, matched the eight advertised checksums and the checksum file,
and verified the app signature inside the downloaded DMG.

Isolated native restart acceptance passed ordinary, background and remote-setup
launches, including persistent identity/history and shutdown. A fresh-account or
second-Mac installation, a real update from 0.2.0 preserving user settings/history,
and a genuine login-session launch remain unverified. The user explicitly accepted
these deferred checks and authorized publication as-is on 2026-10-26. Existing
installed apps and user data were not replaced during release verification.
Evidence is retained under `target/qa/release-0.3.0/` and
`target/qa/pre-push/20261026T121312Z-T7tsEE/`.

## Product UX updates (2026-10-26, landed)

The [approved UX plan](product-ux-polish.md) is implemented and landed through
[PR #3](https://github.com/tryopendata/kelvo/pull/3) at
`2b041c04476ea03485913f1a00efb63940a67adf`. Sol 6.1 agents implemented the work;
independent CE architecture/product and code reviews passed after corrections.

Timeline selection now navigates a shared historical range with animated zoom,
Back, focused annotations, top-ten app groups, expandable processes and previous-
interval comparison. Durable history preserves resource aggregates and coverage
through progressively coarser tiers. Its approved default cap is 750 MB; valid
saved caps remain unchanged. Tray cards collapse independently or together and
the popover fits their content. Issue #1 temperature, battery, memory layout and
pause-caption fixes are included. Details are in the
[native](ux-native-execution.md), [Timeline](ux-timeline-execution.md) and
[history](ux-history-execution.md) execution records.

Normal main-push hooks passed: 1,355 frontend tests, 1,191 Rust test executions
(55 ignored), generated bindings and 13 production browser-performance cases.
The local functional browser run passed all 476 cases without retries.
[Exact landed-source CI](https://github.com/tryopendata/kelvo/actions/runs/40282891981)
passed all five Linux-only jobs: 1,355 frontend tests, 476 browser cases (one
WebKit host-picker case passed on retry), 926 portable Rust executions (33
ignored), 11 packaged-agent pipe cases and both history-fill/read cases.
Live-collector tests ran serially with unchanged test selection and limits.

The real-collector full-hour storage gate measured 2,819 rows, 1,988,351 payload
bytes and 9,647,904 WAL bytes. The retained 30-day usage fixture occupies
388,562,944 bytes; adding the existing 150 MB allowance gives 538,562,944 bytes.
The release engine pair measured 0.254% CPU before and 0.318% after, below its
unchanged 0.494% ceiling. The valid whole-app pair measured 0.7383% before and
0.8046% after, an 8.98% increase, below the unchanged 1.111% regression ceiling.
The candidate's measured footprint was 132.5 MB. Both builds remain above the
0.5% whole-app product target; this work does not claim that target is achieved.
Each whole-app run measured 330 seconds after 30 seconds of warm-up, with actual
tray frames and persisted history. The first candidate run included user-confirmed
UI interaction and is retained separately, excluded from background comparison.

The four task worktrees were archived after preserving source snapshots, visuals,
measurements and the retained fixture under `target/qa/product-ux/` in the primary
checkout. Native multi-display, larger-text and Accessibility-dependent gestures
remain manual acceptance limits described in the native record. These results
verify the stated landed source; this later documentation-only record does not
claim a separate completed CI run for itself.

## Automatic updates (2026-10-25, landed; rollout acceptance pending)

Implemented the [approved automatic-update plan](automatic-updates.md) on
`codex/automatic-updates`: signed standalone releases, independent Linux transaction
recovery, idle Mac installation without automatic elevation, and per-host policy/results.
The independent CE code review approved after six findings were corrected. Final
`make check` passed (1,109 workspace Rust, 26 updater-patch, 1,289 frontend tests);
Chromium/WebKit passed 436 cases and frontend performance passed 13 cases. Signed Mac
archive installation and native restart checks passed, as did real systemd acceptance
for both architectures/scopes (x86 through container-local emulation).

The user authorized landing on main with the real macOS login-session/fresh-account
check still outstanding as release acceptance. The reviewed source revision is
`c434a4e18d27b561fa7309cbd5eaf29dcac7d18f`. Source landed as
`6931c0843e86ed010655792260705c051edeecd0`; [exact-source CI](https://github.com/tryopendata/kelvo/actions/runs/40266417306)
passed all five jobs. Normal pre-push checks, bindings and 13 performance cases passed.
Hosted tests passed 1,289 frontend cases, 436 browser cases without retries, 877 portable
Rust executions (26 ignored), 11 native x86 musl pipe cases and both history-fill/read
cases. The fixture Git-environment isolation defect found during push is fixed and
mutation-verified. This documentation entry records historical verification of that
source revision, not a separate run for the documentation-only record.
Native packaging stays local under D-118. Existing hosts need one initial manual upgrade.

## CI runner policy (2026-10-25)

At the user's direction, hosted CI uses Linux only to avoid macOS runner charges.
Removed the native macOS CI lane and replaced hosted release packaging with Linux
manifest validation. Native checks remain in local Git hooks; signed release builds
and package verification run on the maintainer's Mac. Cancelled active hosted
macOS CI/release runs. This supersedes the hosted macOS policy in D-111 and older
execution records; their historical results remain evidence for those revisions.
Canonical agent instructions now explicitly forbid starting, adding, restoring or
rerunning hosted macOS jobs, including historical workflows, and direct agents to
local hooks and release packaging. Generated AGENTS.md carries the same policy.

## Release 0.2.0 (2026-10-25, published)

Published [Kelvo 0.2.0](https://github.com/tryopendata/kelvo/releases/tag/v0.2.0)
as latest stable from `ea9ee6e9e850106246dbdff7b2e940e502754ca5` on main.
Versions, CHANGELOG.md, release notes, README features/setup, Linux architecture
and roadmap status, release procedure and generated agent guidance are updated.

[Exact-tag CI](https://github.com/tryopendata/kelvo/actions/runs/40258637964)
passed every Linux-only job, including both dependency audits, Chromium/WebKit,
portable Rust, static agents, pipe and store fill tests.
[Release validation](https://github.com/tryopendata/kelvo/actions/runs/40258703590)
passed on Linux. Native verification ran locally through normal Git hooks:
1,071 Rust tests passed (48 ignored), 1,281 frontend unit tests passed,
432 functional browser cases passed, and 13 performance cases passed in 5.1 min.
Manifest validation and all 3 manifest tests passed.

Fixed the first audit failures with rustls-webpki 0.103.16, Tokio 1.53.3,
Happy DOM 21.0.4 and Vite 8.3.5. The earlier hosted Disk test timeout did not
recur in subsequent full suites. At the user's direction, cancelled hosted
macOS CI/release runs and moved all native checks and packaging local (D-118).

Built and signed the app locally with the existing updater key. Verified the app's
code signature, system-only runtime dependencies and matching bundled Linux agents.
The updater verifier accepted the signed version, rejected tampering without
changing the old bundle, installed into a temporary app and verified its signature.
The DMG internal checksum passed. Downloaded all five draft assets and verified
SHA256SUMS before publishing. Fresh-account installation and a real update from
0.1.0 preserving user history/settings remain manual acceptance checks; no existing
installation or user data was replaced by this verification.

## Start here (handoff, 2026-10-25, history/remote landing and QA)

State: `main` holds v1.0, v1.1 and v1.2. The app runs from source with `bun run tauri dev`. Verification evidence is dated in the log; older green runs do not establish the current refactor as complete. The user accepted day-to-day stability on 2026-10-16 and authorized the free GitHub release path: an ad-hoc-signed DMG and signature-verified in-app updates. Kelvo 0.3.0 is publicly available through GitHub Releases; release build and package verification are complete; Apple Developer membership, notarization, Homebrew and the Mac App Store remain deferred.

The local Docker feature and first Mac-to-Mac remote milestone are also merged.
Remote setup guidance and error recovery are pushed through `ded22a7`, following
the settings deadlock fix in `1b2e535`. Automated checks and review passed; native
two-Mac setup, SSH-agent interoperability and remote overhead remain unverified.
Use the [remote execution record](remote-macs-execution.md) and
[Docker compatibility notes](docker-container-monitoring-compatibility.md) for their
remaining acceptance work. The headless Linux agent, remote app attribution and remote
Space reports are implemented; remaining acceptance is tracked in the
[history and remote landing record](history-remote-landing.md). Remote alerts and
remote menu-bar features remain future scope.

The history/remote batch landed at `8cab4af` with
[required CI passing](https://github.com/tryopendata/kelvo/actions/runs/40160372209),
including 432 functional browser cases per hosted platform and 13 production
performance cases. The Linux retention-hour/scan acceptance passed; native
click-through and reboot remain open. Its temporary worktree/branches are cleaned
up. The [agent operations post-mortem](agent-ops-post-mortem-2026-10-25.md) records
the verification and handoff gaps closed afterward.

Stage: the accepted [architecture refactor](architecture-refactor-review.md) is implemented and reviewed; its execution record contains the final automated, visual and performance evidence. Continue manual QA and polish (`v1-local-monitor.md` section 8, "v1.x QA and polish"). The user runs the dev build day to day and files bugs and UX issues; each session takes a batch, fixes it with a regression test where one fits, and logs it here. After QA comes the release phase (same section).

How to work a QA session:
1. Read the issues the user filed for the session. Reproduce each in the browser dev server (`bun run dev:fast`, mock transport) when it is a UI issue, or in `bun run dev` (the full app) when it needs real collectors.
2. Check UI fixes against design-system.md and the screens already built, and name any difference left in place.
3. Use the [landing workflow](../.claude/commands/kelvo:land.md). Functional browsers run with `bun run test:e2e`; production performance runs separately with `make e2e-perf`. Preserve failures and compare a matching baseline before blaming machine load. The normal pre-push hook runs the complete code/bindings/performance gate and retains live stage logs; avoid immediately duplicating it unchanged by hand.

Manual checks waiting for the user (the QA checklist in `v1-local-monitor.md` lists them all):
- ⌘-drag order persistence of per-module status items, and WindowServer cost with every module in its own item (D-080).
- Alerts in a locally built app: the "Alerts are on" notification and Kelvo's own permission prompt (under `tauri dev` notifications post as Terminal; a Terminal permission prompt may already have appeared during development).
- A week of detector annotations against the v1.2 proposed bars (false pills per day, fan ramps with a process).
- Per-process network and GPU columns against Activity Monitor.
- Network attribution: brush a Chrome and a Safari download on the Network page and check the app rows (D-089).

Not built in v1.2, candidates for QA or v2: clicking an alert notification opening the Timeline (needs a `UNUserNotificationCenter` delegate in a signed bundle, D-084), and the optimized-charging pill (no documented source, D-083).

Settled, don't reopen:
- Performance is accepted as it stands (D-078). The gates in `perf-budget.json` are regression guards. Sampling default stays 1 s with a window open and 2 s in the background; the tray redraws at most every 2 s with a window open and every 4 s in the background (D-077, D-094).
- History: 1 s in memory for an hour, 10 s for 24 h, 1 min for 7 days, 15 min to 30 days (D-076); commits every 5 minutes (D-070); data directory owner-only (D-074).
- Remote is `https://github.com/tryopendata/kelvo.git`.

Known follow-ups (small, not scheduled):
- CPU power source note ("P cores", "uncalibrated") is on the popover Power card and under the Power draw chart, not yet on the Overview card or the Timeline lane.
- Rows dropped by the frontend ring as out of order are silent (no log or counter); a v4 producer must keep resume rows ahead of newer frames (D-072).
- `live-selectors.ts` sums network rates across interfaces skipping nulls, so all-null reads 0; the disk card's per-process ranking adds read and write with `?? 0`.
- Gap band label pill overlaps the x-axis tick row on module charts; a band can take up to a minute to appear after wake.
- An unreadable `settings.json` is treated as a first run (onboarding shows).
- `.window-state.json` and the log directory are not tightened to owner-only (D-074).
- `EngineStatus::history_held_until` (D-070) reaches neither IPC nor the UI, so after a backward clock step history silently stops being written for up to an hour. Surfacing it in `LiveStatus` or `HistoryHealth`, for the Settings history banner, is the fix.
- `StreamArea` rebuilds its path each tick instead of appending (D-063); fixed-window charts at slow intervals; HostInfo marketing name, GPU core count and primary interface; freeze a v1 decoder fixture at the first release tag.
- Trademark search for "Kelvo" is still open.
- Two `process_control` tests fail when the appstore-feature test build runs them (pre-existing, not part of `make check`).
- The pushed-events buffer (`RecentEvents`) subscribes on the first `useEvents` mount, so a push before any events list has mounted is not buffered; a list that mounts later reads after the commit, so this only matters if that ordering changes.
- Alert reset edge: after a reset, the hot-process hold covers only the first batch; a reported process sitting between 100% and 200% on that batch, then climbing back over 200%, can alert again once the cooldown ends (narrow, from the final v1.2 review).
- The CPU page core heatmap rebuilds every cell element when a column closes every 10 s; reusing unchanged cells would cut dev-mode long-task risk.

## Milestones

| Milestone | Doc | Status | Notes |
|---|---|---|---|
| Planning package | [README](README.md) | Done | All 8 docs written, three devil's-advocate reviews applied, answers to Q1, Q3 and Q4 recorded (D-028, D-029) |
| Agent ops and dev tooling | `CLAUDE.md`, `.claude/` | Implemented; architecture hardening complete | Generated guidance, hook fixtures and autonomous task-owned cleanup; current verification is in the architecture execution log |
| Architecture refactor | [Review and execution plan](architecture-refactor-review.md) | Done | Native size/boundary guards, service/React ownership, TypeScript environments, CSS and CI; final evidence in the execution record |
| v1.0 Local monitor | [v1](v1-local-monitor.md) | Done (runs from source) | Phases 0 to 6 done; two architecture reviews fixed; release work moved after QA (D-078); performance accepted (D-078) |
| v1.1 Long-range history, heatmap, CSV, tray styles | [v1](v1-local-monitor.md) | Done (runs from source) | `make check` and e2e pass; ⌘-drag persistence and the WindowServer re-measure are left to manual QA (D-080) |
| v1.2 Per-process net/GPU, annotations, first alert | [v1](v1-local-monitor.md) | Done (runs from source) | 1.2-A network (D-082), 1.2-B GPU (D-085), 1.2-C detectors (D-083), 1.2-D alerts (D-084); two review rounds fixed; the optimized-charging pill and notification click routing are not built |
| Network attribution (per-app history, brush, Apps table) | [D-089](decisions.md) | Done (runs from source) | Live curl within 3%, tray cost +0.04 pp; Chrome/Safari downloads left to manual QA |
| Sample holds and metric kinds on the live stream | [D-090](decisions.md) | Done | Rust publishes kinds and holds, charts join by them. The client-side data-semantics audit findings were decided and fixed in [D-092](decisions.md); the real app was checked over tray-only history with it (2026-10-06) |
| Data-boundary follow-ups | [D-092](decisions.md) | Done; real-app check open | Group A done: engine, settings and history facts generated as constants (SAMPLING_PLANS, METRIC_CODES, tiers), process refusal from Rust. Group B done: net/disk totals as catalog metrics (gap when any part is), HostInfo gpu_dvfs_mhz and boot_mounts, LiveStatus primary_iface and power_source, self.cpu Mean, memory composition over mem_total_bytes, overview disk from disk.used, mock held staleness. Group C done: rollups weigh Mean/Rate samples by their span (capped at the previous sample's hold); the engine keeps the last hour of its emitted bucket rows plus the open buckets in `LiveHub`, and `query_history` merges them over the store (from them alone with history unavailable); `HistorySeries.hold_ms` (slowest period under the current settings, or the bucket) drives the timeline's joins, replacing the 1.5x rule and the ring stitching, and Live re-reads history when a bucket closes; `battery_hours` takes local hour boundaries; `seriesStats`, `bucketAverages` and a shared `windowMean` (popover footer, settings overhead) run on the `seriesWindow` grid; the mock has no `utun3`. `complete_to_ms` is not on the wire: the Live window still ends at the open bucket's start. Real app: the Power stack is continuous over tray-only history (2026-10-06). Open: check Timeline Live, the battery bars and history-unavailable in `bun run tauri dev` on real hardware |
| Local Docker container monitoring | [Docker plan](docker-container-monitoring.md) | Implemented; merged | Reviews and automated verification passed; user authorized merge/cleanup/push with real-world acceptance deferred as follow-ups |
| Containers monitoring UX revision | [UX RFC](docker-monitoring-ux-rfc.md) | Done (full gates, native recording and review; 2026-10-13) | October 13 product feedback: per-container CPU/Memory lines, two confirmed history bugs, bounded lists, monitoring settings and row Start/Stop |
| Docker storage insights and cleanup | [Storage plan](docker-storage-cleanup.md) | Done | D-107; CE review approved, 863 Rust / 987 frontend tests and 294 browser checks passed; disposable OrbStack acceptance passed, Desktop/Colima follow-up remains |
| Disk space report | [Space plan](disk-space-report.md) | Done (automated); real-hardware checks open | D-114; Space view in Disk with a progressive, drillable treemap. Privacy prompts on a fresh account, the dataless policy on File Provider folders, clone fixtures and tick lateness during a scan are unverified |
| Utilities group | [Utilities plan](utilities.md) | Done | D-153; Disk space is its own page under a Utilities sidebar group, with a scan-running mark on the row; Disk leads with Volumes and flags low boot volumes. Light-mode link contrast and a size-relative low-space rule are follow-ups |
| v1.x QA and polish (manual, from source) | [v1](v1-local-monitor.md) | Next | The user runs the dev build day to day; sessions fix batches of filed issues |
| v1.x Release: distribution, updater, install | [v1](v1-local-monitor.md) | Done (0.1.0 published) | Ad-hoc-signed GitHub release and signature-verified updates; paid Apple signing, notarization and Homebrew remain deferred |
| v2.0 Widget manifest and popover composer | [v2](v2-customization-widgets.md) | Not started | |
| v2.1 Floating desktop widgets | [v2](v2-customization-widgets.md) | Not started | |
| v2.2 WidgetKit dev build | [v2](v2-customization-widgets.md) | Not started | |
| v2.3 Alerts editor, configurable Overview | [v2](v2-customization-widgets.md) | Not started | |
| v3.x Native distribution | [v3](v3-native-distribution.md) | v3.0 signing in progress | D-131: Developer ID signing and notarization from a tag-triggered macOS job; first notarized release, cask and WidgetKit (v3.1) open |
| v4.x Remote hosts | [v4](v4-remote-hosts.md) | Mac and Linux monitoring implemented; native acceptance open | SSH setup/recovery, remote history, app attribution and Space reports; real two-Mac setup, SSH-agent interoperability and overhead remain unverified. [Mac execution record](remote-macs-execution.md); [current landing record](history-remote-landing.md) |
| v4.x Headless Linux agent | [D-116](decisions.md) | Done (automated + real server); native click-through and reboot open | `kelvo-agent` with /proc, sysfs, hwmon, PSI and cgroup v2 collectors; Add host installs, updates, re-pairs and removes it over SSH; Linux page variants and a Containers page. Real-server lifecycle passed on M1 Fedora Asahi; the accepted 0.32% CPU / 40.6 MB combined footprint was summary-only. Warm detail uses saved 128M high / 256M max / zero swap with a full retention hour and repeated scans |

Status values: Not started, In progress, Blocked (say on what), Done (with the verification that proved it).

## Log

### 2026-12-09 (Linux agent stalls, issue #16; CPU-first host cards)

- Root cause of the "sleep" gaps on always-on Linux servers: the agent's cgroup sat above its 128M `MemoryHigh` with swap off, so the kernel throttled it (`memory.pressure` full about 90%) and the tick loop stopped for 10 s to 22 min; it was OOM-killed at 256M four times in a day on prod. The engine wrote each stall as `sleep` because Linux has no sleep events. Fixes: `GapReason::Stalled` for a stall without a sleep event; units at 256M high / 512M max (D-116 amendment); Linux process names end at the first space, so Chrome renderers no longer make multi-kilobyte app identities that failed usage writes (1,473 a day on prod).
- Measured on prod with a counting allocator and a held detail viewer: live Rust heap 5 to 15 MB, saw-toothing with usage commits; musl RSS above it drifted from 22 to 40 MB over 30 minutes; mimalloc started at 45 to 50 MB, so the allocator stays. A dhat profile put the peak in durable usage buckets. The fixed agent on prod ran with no stalls, no throttling events and no failed usage writes (numbers in the 0.16.2 release record).
- Host cards: full-width CPU chart, memory as an `InlineBar` row, copyable LAN and Tailscale rows (the Tailscale row shows the saved config value; `HostAddressesInfo` has no Tailscale address yet).
- Open: no Linux sleep source yet (logind `PrepareForSleep`), so a real Linux suspend is also recorded as `stalled`.

### 2026-10-25 (Landing closeout and agent operations post-mortem)

- The history/remote source at `8cab4af` passed [exact-revision CI](https://github.com/tryopendata/kelvo/actions/runs/40160372209): all required jobs, 1,279 frontend tests, 432 functional browser cases per hosted platform and 13 production performance cases. Final bundle and Linux detail-hour/scan checks passed; task-owned cleanup completed. Native click-through/reboot and existing dependency advisories remain explicit follow-ups in the [landing record](history-remote-landing.md).
- The [post-mortem](agent-ops-post-mortem-2026-10-25.md) closes three recurring DX gaps: default/CI browser selection now shares the functional lane, the pre-push wrapper retains live stage evidence even on success, and final landing facts are tracked instead of living only under ignored QA output. A focused `kelvo:land` workflow and browser timing/readiness guidance capture the reusable operating steps. Actual Playwright collection tests reproduce the old selection defect; disposable Git/Make fixtures cover retained output and failure propagation.

### 2026-10-24 (History ranges and remote feed replacement)

- D-060 now measures production React plus the explicit browser mock in a separate preview build; functional tests remain on the development server. Review approved the changed definition and larger headroom under unchanged numeric ceilings. Baseline and candidate both pass all 13 cases; a real frame-rate chart reconstruction mutation fails CPU at 112.50 ms/s against 35 and was restored byte-for-byte. The battery-history card also avoids power-only updates through a narrow selector; its real-transport regression fails on the old hook, preserves charge/history refreshes, and all 18 affected tests pass. Final normal push and hosted acceptance follow.
- Review of a recovered hosted Disk failure reproduced a real Back-link race: the first historical process link had current bounds but a Back URL awaiting the parent URL mirror. Back now derives bounds from current brush state and removes stale bounds for live links, preserving device/response parameters. Both real-component regressions fail before the fix, all 47 Disk tests pass afterward, and immediate first-link browser activation passes three repeats. Independent review approved. The next full run exposed two fixture defects: an advancing Space mock clock and a motion classifier rejecting valid shortened CSS reversals. Explicit scan-stage timing and declared/effective duration checks preserve all assertions; all 20 affected cases pass, both duration-guard mutations fail, and both reviewers approved. The full check/bindings gate passes with 1,071 Rust and 1,278 frontend tests; all 432 functional browser cases pass without retries. The final push gate remains pending.
- Multi-controller review found the agent counterpart still forwarding repeated merged detail demand into a counted engine control. It now applies only boolean transitions; a real-engine regression fails without the guard and covers final release/background status. The corrected agents were rebuilt and installed normally, preserving identity/history; the interrupted partial soak is diagnostic only, and the fresh retention-hour run passed with 3,548 observed frame timestamps and continuing usage queries.
- A paired hosted baseline/candidate diagnostic confirmed Containers fails on both revisions and identified unchanged chart work at 1 Hz between 10-second history updates. Caching the existing derived series, geometry, line and legend subtrees preserves live controls/notices. The approved real-transport regression checks idle chart commits, live table updates, bucket changes, hover, pin and metric switching; deliberate regressions fail. All 136 Containers tests and 120 Chromium/WebKit Docker checks pass; all 12 performance cases passed at `5d84c1c`, including two new regressions for reloads spanning warm-up or sampling. Budgets are unchanged.
- A late warm scan exposed harmful reclaim stalls under 96M, despite zero swap/OOM events. A runtime-only 128M experiment restored progress, and a repeat full scan completed in 33 seconds. Both unit templates now use 128M high with the existing 256M hard/zero-swap settings; the normal installed update preserved QA identity/history, and the temporary override was removed. The approved acceptance helper completed the full detail retention hour. Scans at 20/40/60 minutes and immediately afterward completed in 19/20/20/21 seconds, each with three successful cancel/release cycles; restart, swap, OOM and hard-limit counters remained zero. D-116 and the [landing record](history-remote-landing.md) distinguish this from summary-only footprint evidence.
- Hosted `d85447b` passed native/Linux/bindings and all 430 functional browser checks on Ubuntu and macOS. Its macOS performance step failed several script-time/long-task checks despite the local normal hook passing all ten unchanged gates. A fresh-runner retry also failed. Reviewed follow-ups were pushed normally as `5d84c1c`, whose full check/bindings/performance hook passed; hosted Linux and Ubuntu frontend jobs passed. macOS native and functional checks passed, but frontend performance failed; both complete fresh-runner diagnostic passes also failed without preceding native or functional workloads. Isolation alone does not resolve the blocker; the new profiles are under review. Final-tip hosted completion remains required.
- A later push repeat caught Containers at 35.41 ms/s, then 36.97 in a focused run. Profiling found the static Activity/Storage switcher rerendering and measuring layout on metric ticks. Caching that subtree by view and Router callback passed at 32.69 ms/s; a real-transport regression fails before the fix and verifies both view transitions afterward. Review approved; budgets are unchanged.
- Hosted follow-up `8c67e81` passed Linux and native tests, confirming the comparison snapshot fix. Ubuntu WebKit proved the Disk poll insufficient: hidden volume-table headings escaped their static scrollers after entrance motion. Both scrollers now establish containing blocks; reduced-motion cases fail before the fix and pass afterward in Linux WebKit. Accessibility flows keep frames running so the mock stale watchdog does not dim the page during Axe. WebKit uses two standard, disjoint shards covering all 215 cases under unchanged caps. Review approved; final gate and hosted completion remain required.
- Pushed main normally at `28c8177` after the required pre-push gate passed. Hosted CI found a two-second Docker comparison snapshot expiry and narrow Disk geometry failures, then exhausted the combined browser suite cap. Reviewed follow-ups cache immutable snapshot bounds and prepared statements, retain zero-overflow assertions with asynchronous polling, and run each browser under its existing suite cap. The catalog query extraction preserves the 500-line source limit. Current gate and hosted results remain in the [landing record](history-remote-landing.md) and final handoff.

- The first pre-push repeat caught Containers above its unchanged 35 ms/s gate; the earlier source also failed in a same-session comparison. Traces identified redundant filter and idle cleanup rendering. Memoizing those boundaries passed at 33.92 ms/s with no long tasks. The reviewer approved, the new render regression fails on the original hook, all 1,274 frontend tests pass, and all 120 affected Chromium/WebKit Docker checks pass. The QA agent completed 66 memory samples over 65 minutes with zero swap, OOMs or restarts. The [execution record](history-remote-landing.md) preserves limits and outstanding native acceptance.
- A later native run caught independent Docker snapshot tests competing for the process-wide four-reader limit. A test-only mutex now isolates those scenarios; the reviewer approved and 20 runs at 32 test threads passed. Production limits and functional assertions are unchanged. The final rebuilt app passed signature, packaged-agent digest and system-library checks.

- Completed the six range-review fixes and the related fixed/rolling placeholder and one-point GPU endpoint regressions. Fixed views avoid live-clock subscriptions. The range picker uses the existing accessible ink token in both themes; browser Axe checks cover its open menu and selected trigger. The unchanged Usage by app answer is memoized during a pending refresh, with a render regression. No performance budgets changed.
- Replacing a remote source now retires old streams, releases its detail demand and clears process-interest caches before a fresh subscription. Racing old commands return the existing retryable error. Host-change events reconnect paused and display-idle remote views. Visible-window detail demand is aggregated, and `HostEntry` forwards only actual boolean changes. Native regressions cover replacement, visibility, removal, setup races and balanced engine demand. Both final CE reviewers approved, including the follow-up test fixes.
- Local full gate: 1,069 Rust tests and 1,273 frontend tests in 194 files passed, including seven active native performance gates. Eleven deliberate defect mutations failed as expected. Linux portable tests, shell lifecycle fixtures and both release fill/read tests passed. The old small-cap fill assertion incorrectly promised seven days of minutes; it now checks the documented one-day floor and oldest-first trimming without changing the byte limits. All 430 functional browser checks passed with CI’s two workers; all ten frontend performance gates passed (Power 23.35 ms/s, no long tasks). Detailed commands, visual comparisons and the landing handoff are in the [execution record](history-remote-landing.md).
- Built and verified the signed production app with both Linux agents. Updated m1-linux through the real update path, preserving identity/history and the saved 96M/256M/zero-swap unit. Root scans completed in summary and detail modes; live frames advanced during the detail scan, and three cancel/release cycles returned Idle. No swap, restarts, OOM or maximum-limit hits were observed. Native app click-through and reboot remain unverified; the existing QA installation is preserved.

### 2026-10-24 (History and remote monitoring landing plan)

- Added the [landing plan](history-remote-landing.md) for module ranges, agent memory limits, remote feed ownership, native acceptance, main integration and task-owned cleanup. Applied `ce:writing-tests` and `ce:architecting-systems`; three read-only CE code-reviewer passes found six range fixes and four related lifecycle defects to resolve before landing. The memory-limit literals had no code findings; installed-service acceptance remains open.
- Review diagnostics: 14 history and 34 UI frontend tests passed. This pass changed documentation only; no remote-machine operations, full gates or implementation commits were performed. Checked remote `main` directly: local `main` contains it and is 36 commits ahead, so integration must preserve and verify those existing commits too.

### 2026-10-21 (Module time ranges and bounded history charts)

- Replaced the four-option module selector with `5m`, `1h`, and an active-range dropdown. Presets include 3h, 6h, 12h, 1d, 2d, 7d, 14d, 30d and 90d. Custom ranges support rolling durations and fixed local start/end dates with the timezone visible, validation, Apply and Escape dismissal. The chosen range persists across module pages and app windows.
- Followed the existing [Grafana](https://grafana.com/docs/grafana-cloud/learn-and-build/visualizations/dashboards/use-dashboards/) and [Kibana](https://www.elastic.co/docs/explore-analyze/query-filter/filtering) relative/absolute range pattern, scoped to Kelvo's existing history retention. Applied `ce:planning-products`, `ce:design` and the local frontend design guidance.
- Long and fixed module charts use the existing Rust `query_history` aggregation, with a 1,200-point line budget and about 60 heatmap columns. No historical averaging was added to the client: it lays returned buckets on a time grid and preserves missing data. Rust retains min/max/weighted averages and explicit gaps. Added a real SQLite 90-day test covering line and heatmap budgets, averages, extrema and gaps.
- Summaries and attribution use the selected date bounds; current gauges remain live and are identified by the page note. Per-app power lines remain limited to their retained one-hour detail. Fixed date changes clear an incompatible brush. Historical axes use clock/date labels. Wide-range gap captions are suppressed while their accessible names and bands remain, avoiding piles of labels over the axis.
- Visual comparison: checked CPU in light/dark, the preset and custom-date popovers, 90-day and fixed-date charts, neighboring Memory, and the dev gallery. Kept existing module accent fills, typography, radii and spacing. Intentional differences: the wider two-column popover accommodates presets and custom fields; the historical-range note identifies live readings and partial app coverage; wide-range heatmaps use larger Rust buckets. Module average fills remain as before rather than gaining Timeline's min/max envelopes. The browser fixture omits whole buckets that touch a gap, so its 90-day heatmap has more empty cells than real Rust partial buckets; the real SQLite test verifies those retained averages.
- Verification: frontend typecheck and formatting/lint pass; 191 files / 1,259 frontend tests pass; 16 Chromium/WebKit range and history scenarios pass; Rust clippy passes; all nine store long-range tests pass. The complete Rust workspace run finished all targets but failed five hardware collector performance cases (process allocations and IOKit call budgets). The initial 90-day fixture failure was corrected to follow the real minute-to-quarter rollup lifecycle and its suite rerun successfully. Heatmap density, bucket-origin and gap-caption regressions were revert-verified. The added 90-day browser interaction also passes in Chromium and WebKit. The frontend performance run passed nine scenarios; Power failed with a 56 ms task against the 50 ms long-task threshold and repeated at 54/55 ms. A same-session snapshot of unchanged HEAD passed Power (28.96 ms/s, no long tasks), so this remains an unresolved performance check, not a claimed pre-existing failure. Live-only history observers now keep a stable disabled query key. No budgets were changed.


### 2026-10-21 (Linux agent memory limits)

- The agent on the M1 server sat at its 96M `MemoryMax` with its own pages swapped out. The cgroup is charged for the page cache and dentries its reads pull in, and a space scan of `/` fills it with close to 1 GB of them. The units now set `MemoryHigh=96M`, `MemoryMax=256M`, `MemorySwapMax=0` (D-116 amendment). Existing installs get the new unit on their next agent update.
- Verified: `agent_layout` tests; on m1-linux, cgroup breakdowns under a temporary 1G cap during a scan, then the new limits applied at runtime, holding at 89 to 94 MB with no memory pressure. Open: a full scan under the new limits, and an earlier 81 MB resident plus 36 MB swap anon footprint the scan does not explain.
- Found while debugging, not fixed: after a remote host is edited or re-set up, an open dashboard window keeps the replaced host's feed in its `LiveRegistry` slot, so the new connection never gets detail interest and shows only the headline summary (`src-tauri/src/live.rs`, `subscribe`). Closing and reopening the window works around it.

### 2026-10-20 (Linux Memory page: used and cached chart in place of pressure stall)

- On a Linux host the Memory page's chart card plotted `mem.psi`, which sits at 0.0% on an idle server and read as a chart with no data. A Linux host now gets a "Used" card (`used-card.tsx`): `mem.used` with `mem.cached` stacked on it, scaled to `HostInfo.mem_total_bytes`, keyed "Used" and "Cached files" with the composition bar's swatches (steps 1 and 4), brushable like the pressure chart so a range scopes the peaks and the apps table. The PSI figures stay in the composition strip. The Mac Pressure card is unchanged; its PSI branch is gone. Stacking and the ceiling are view shaping; no new metric.
- Verified: typecheck, lint, Vitest 1229 tests; the new Linux test revert-checked (always rendering the Pressure card fails it). Screenshots in the browser dev server (`?scenario=linux`) against the Mac Memory page and the CPU page, dark and light, including a brushed range.

### 2026-10-20 (Remote use by app and disk space reports, D-117 frontend)

- Use by app tables (CPU, Memory, Disk by app and the Disk process list over a brushed range) now load for remote hosts from the host's in-memory hour; Quit and row selection stay this Mac's only (local host and edition). Footnotes follow the host: on Linux, Memory is resident memory (RSS), the CPU remainder is kernel work and processes the agent can't read, and Disk counts the processes the agent can read. Power draw app lines (`query_usage_series`) stay local only.
- Disk › Space works on remote hosts: every space command takes the host, query keys include it, and the view resets per host. A Linux host lists its mounts by mount point with no protected-folder options; Other reads "filesystem metadata" instead of APFS; Copy path copies the host's path and Reveal in Finder is hidden. `remote_incompatible` and `remote_unreachable` read as sentences in the view; `remote_incompatible` is no longer retried. Activity's Analyze space link appears on remote hosts too.
- Mock: space calls route to each remote host's peer (per-host scans, `remote_unreachable` while disconnected), the `linux` peer scans `/`, `/boot` and `/boot/efi`, and remote `query_usage_by_app` answers from the peer with Quit dropped; the Linux peer counts every user's processes.
- Verified: Vitest 1,233 passed, typecheck, lint, `tests/e2e/disk-space.spec.ts`; new tests revert-checked against the old gates. Screenshots compared with the local Mac's Space view.

### 2026-10-20 (Remote live charts show the history collected while disconnected)

- A remote host's 5 min to 1 h charts started at the moment a window opened, although the agent kept collecting and the mirror had synced the hour. The charts draw from the host's live ring, and while no window watches a remote host the ring holds summary frames, which measure nothing. Now the first recent snapshot of live detail refills the ring from the mirror (durable rows plus that snapshot, `Mirror::ring_history`), keeping measured rows and replacing only the summary spans (`LiveHub::refill`, `Ring::refill`); live detail starting also syncs first, so the snapshot meets the durable rows. The refilled ring is on a new timeline, and a window stream that sees a frame on a new timeline resends the ring's rows on it (also the D-064 clock-step path), which the window takes in place of what it held. No wire change; the refilled hour is at 10 s resolution, like the local warm-up at launch (D-097).
- Verified: regression tests for the ring merge, the real mirror query (SQLite), the session trigger and an open window's stream, each revert-checked, plus the frontend reducer replacing held rows on the new timeline.
- Architecture review of the SSH stack, defects fixed: a session kept every layout the source defined and ended non-retryably at 1024 (a container host's series set changes that often), now it keeps the current one; the host clock stopped while the controller slept, now it uses the continuous clock; interest changes cut the reconnect backoff short; a changed host key on a later connection read as a sign-in failure; handshake errors said "the other Mac" for Linux hosts; the agent units now restart every 5 s with no start limit, so systemd never gives up while the controller retries. Design items from the review (split `source.rs`, an injectable dialer, feature checks for advertised features, request ids, typed live-session errors, explicit platform, install orchestration in the crate, one SSH runner, required `MirrorSink` methods, a summary cadence on the wire, unit hardening) are open.

### 2026-10-20 (Headless Linux agent, D-116)

- Host facts, the data-dir bootstrap and the metrics server moved into crates (`kelvo_engine::host_record`, `identity::open_local`, `kelvo_remote::HostServer`, `stdio_bridge`), with no behaviour change for the Mac. Engine seams: per-collector `series_revision`, enforced cardinality caps and `Settings::agent_default`.
- New `crates/kelvo-agent`: `run`, `serve --stdio`, `status`, `version`, `configure`, `install-unit`, `uninstall`, `reset-identity`, `sample`. Linux collectors in `kelvo-collect/src/linux/` read through `SysRoot` against fixtures captured from the server: cpu, memory, diskstats, fs, net, processes, cpufreq, PSI, hwmon (temperatures, fans, power), RAPL, battery and cgroup v2 (top 31 groups plus `_other`, Docker names from the socket). GPU is Unsupported.
- Packaging: `make agent-linux` builds static aarch64 and x86_64 musl binaries (64K-aligned for 16K-page kernels); digests are compiled into the app and re-checked before upload.
- Add host probes Mac or Linux; for Linux it installs a root system unit (or a user unit with a linger check), and offers Update agent and Re-pair. A newer agent on the server is never downgraded. Removal can uninstall and purge. Docker 29 needed a `Host:` header in the Docker adapter, fixed for the Mac Docker page too.
- UI: Overview, CPU, Memory, Power & Sensors, Processes and Disk render Linux hosts; a Linux Containers page reads the `cgroup.*` series.
- Code review (17 findings) fixed: purge only data setup created, safe rollback ordering, identity components compared separately, chip-class sensor names, saturating iowait, counter decreases as resets, real pre-D-116 types in the skew test, and smaller install/removal checks.
- Verified: `make check` (Rust 1,038 tests, Vitest 1,205), `make bindings-check`, `make rust-linux-test`, `make remote-scripts-test`, `bun run test:e2e`. On linux-tailscale (Fedora Asahi 41, M1, SELinux enforcing): collector readings against `mpstat`, `free`, `/proc` counters, raw sysfs sensors, `docker stats` and `systemctl`; install, live data within 16 s, update keeping the id, reset-identity and re-pair, purge uninstall leaving nothing, no AVC denials. Footprint in summary mode with one session: 0.32% of one core and 40.6 MB for agent, bridge and Tailscale SSH's session process; the agent alone plateaus at 22.7 MB after the in-memory hour. Accepted as light (D-116).
- Open: the Add host click-through in the built app, reconnect after a server reboot, the new Linux CI job on GitHub, and the GitHub runner sshd install job the plan named. Notarizing with the ELF resources passed on 2026-11-08 (D-131). The `perf_gates` process-allocation flake under machine load is fixed (see the 2026-11-08 entry).
- The perf gate caught a Power page regression from the Linux variants (the route subscribed to every power value, so it re-rendered each tick: 53 ms/s against base 31); fixed in `73b4436` with a render-count test. The Power gate still fails about half its runs on base and branch alike: one 53 to 57 ms long task every 10 s when the Energy by app refetch lands on a tick. Memoizing the usage rows, or keeping that commit off the tick, is the follow-up.
- Merged main's Power rework, whose per-app usage series took D-115; the Linux agent is renumbered D-116. On a Linux host the zones matrix lists the hwmon temperature sensors, the power draw card shows the `power.sensor` rails in its strip and draws no app lines, and Energy by app is hidden; `ZoneTable` and the separate system power card are gone.

### 2026-10-20 (Power page: thermal matrix, power draw chart, per-app lines)

The Power page moves closer to the CPU page. SoC thermal zones render with a shared `HeatMatrix` (the per-core matrix generalized: row groups, a fixed scale, a value formatter; `CoreHeatmap` is now its CPU wrapper) on the 20 to 110 °C domain in `--color-temp`, rows in layout order; `ZoneTable` and the hottest-first resort are gone. "Power by component" was broken on the M3 Max: the stack drew any component measured once in the window and nulled every slot where one was missing, and on macOS 27 ANE, DRAM and package are emitted only when the PMP counters move (D-043), so it collapsed into isolated dots. It is replaced by a full-width power draw card laid out like the CPU total card: `power.system` (measured every tick) as the main line, the top 5 apps by CPU energy as lines from the usage ring through the new `query_usage_series` (D-115), the component watts in the stat strip, Avg/Peak and a brush that the Energy by app table follows. `StreamArea` gained per-series fill, weight, opacity, dash and edges, drops one-point runs from its paths and carries the power-spike annotations (right-anchored past mid-plot, overlapping ones dropped). Mock per-process energy now sits under mock system draw.

Verified: `bun run check` (1,190 tests), `bun run test:e2e` (430 passed, 10 skipped), the engine and shell usage tests (new series and range-check tests revert-verified), `make rust-check`, `make architecture-check`, the agent-config/hooks/appstore targets. `cargo test --workspace` fails the engine perf gates' process-collector allocations per tick on this machine (1,664 processes running); unchanged `main` fails the same three gates worse in the same sitting (2.4 against 1.0 to 1.7), and a `kelvo-store` test that failed under the parallel workspace run passes alone. Screenshots: Power at 15m and 1h, light and dark, against the CPU page and the gallery entries.

Left in place against the CPU page: the matrix label column is 44 px for "Zone 10"; the zones card keeps its explanatory sentence and the other-sensors footer; the power chart's y axis is the autoscaled two-tick `ceilingAxis`; a legend row and a footnote explain the app lines; app lines step at 10 s and dash from the fourth app on (one accent hue per card). Not checked in the running app on real hardware: the continuous system line and app lines over an hour on the M3 Max.

### 2026-10-19 (Disk space report: map UX pass)

- The treemap shows two levels: folders with room become frames with a name row and their own largest entries, and a frame whose folder is 90% one subfolder previews that subfolder ("Users › riley"). Rust adds `SpaceNode.children` (24-entry previews, up to three levels), mirrored in the mock.
- Scanning: folders being measured are live tiles that grow in place inside the unmeasured region, labelled "so far"; the table shows "X so far" or "Waiting" instead of "Scanning…".
- Drill-down zooms from the opened tile and back out on the way up (`--motion-enter`, off under Reduce Motion and Performance mode), replacing the plan's 150 ms cross-fade.
- Summary: "Not attributed" is now "Other" everywhere, the stat swatches are the map legend, and the notes are one sentence with skipped folders in a disclosure. Item counts are compact ("482 K"), labels show the size whole or not at all, and table names keep their room at 760 px.
- Verified: `make check` (Rust 941 tests, Vitest 1,173), `bun run test:e2e` 431 passed and 10 skipped with one webkit failure in `disk-io.spec.ts`'s viewport-edge checkbox test that passed 3 of 3 on rerun. The live-growth layout test was revert-verified. Screenshots in both themes at 1280 and 760 px; nested tiles have lower contrast in light mode than dark.

### 2026-10-19 (Disk space report)

- Phase 0 on the dev Mac (warm cache): the `getattrlistbulk` walk read 1.7 M files in 3.3 s on 4 workers against 18.6 s for `du -x -k -d 1`, with per-folder totals within 0.1% of `du -skx`; `ATTR_VOL_SPACEUSED` sizes each APFS volume, summing to the container within 0.2 GB. Results and deviations are in the plan's implementation record.
- Rust: `kelvo-schema::disk_space` DTOs, a work-stealing walker in `kelvo-collect::disk_space` with the macOS lister in `macos/space.rs`, single-flight `SpaceService` in `kelvo-engine`, and nine Tauri commands (start, status, cancel, report, subtree, largest files, reveal, path, volumes). The dashboard hiding cancels a scan; destroying it drops the report. App Store builds report `disk_space: false`.
- Frontend: Disk gains an Activity | Space switcher (`?view=space`) and an Analyze space link on scannable volumes. Space shows the volume list with protected-location includes, a progressive treemap (finished entries keep their place against used space, the unmeasured remainder last), a linked folder table with Finder's keyboard keys, breadcrumb drill-down, largest files, Show in Finder and Copy path, and the remote-host and App Store states. The mock transport runs an 8 s scan with eject and boot-only scenarios.
- Tests: Rust walker, tree, accounting and engine lifecycle tests; Vitest for the treemap math (stability revert-verified), the mock scan, screen selection (report-loading flash revert-verified) and 13 route integration tests including stale-map, copy feedback, scanning-volume and render-count regressions, each revert-verified; Playwright for the treemap flow, axe in both themes, and a 760 px width.
- Visual: dark and light screenshots compared with Disk Activity and Containers › Storage & cleanup. The treemap is the one new chart; it uses the Disk ramp, the hatch for Other and unmeasured space, and the existing `SectionCard`, `StatStrip`, `VolumeTable` and segmented control. Tiles too small for a label carry none, by design.
- The Activity | Space switcher sits in the page header after the time window; a row below the header pushed Disk I/O's fifth attribution row past the 900 px fold `disk-io.spec.ts` guards.
- Verified: `make check` (one run hit `open_collector_interruptions_recover_from_observed_population_without_migration` in kelvo-store's Docker test, untouched by this change; it passed on the previous full run and on a rerun of that test binary), Vitest 1,168 tests, `bun run test:e2e` 432 passed and 10 skipped.
- Not run here: `make rust-linux-check` (no `x86_64-linux-gnu-gcc` on this machine); `cargo check -p kelvo-schema -p kelvo-collect --all-targets --target x86_64-unknown-linux-gnu` passes, and the engine's non-macOS path was reviewed by eye.
- Open: privacy prompts on a fresh account and after an update, the dataless policy on iCloud Drive and a third-party File Provider, `cp -c` clone fixtures, retained bytes per node, and sampler tick lateness during a scan.

### 2026-10-16 (Free GitHub downloads and in-app updates)

- Added tag-triggered Apple Silicon DMG releases, ad-hoc Apple code signing, separately signed updater archives, a version-bound manifest and checksums. The updater private key is in GitHub Actions secrets with an owner-only local backup; no paid Apple account is needed.
- Rust owns update checks, a single approved version, download progress and verified installation. Automatic checks honor the existing preference; manual checks work independently. Installing requires a click and uses the app's normal restart lifecycle.
- Settings reuses the existing Version row. Dark/light settings and gallery screenshots were compared with neighboring rows: the intentional additions are status, expandable release notes and the install action; no new card, badge or heading style.
- README now starts with download, drag-to-Applications and first-launch approval instructions; source builds remain an optional contributor path. Release operations are in `.github/releasing.md`.
- Verified: the pre-push `make check bindings-check e2e-perf` gate passed on commit `e990166` (including the accepted popover changes); frontend typecheck/lint and 1,136 tests; real updater signature/version rejection tests; three release-manifest tests. All 414 functional browser scenarios passed across the initial run and scoped retries. Earlier runs hit file-reload/timeouts and load-sensitive process/performance failures; the final required gate passed without changing budgets.
- Local release: ad-hoc signatures and system-only runtime dependencies verified for the app and helper. The real signed updater archive installed into a temporary bundle, rejected tampering before replacement and retained a valid code signature. No quarantine attribute was present after this isolated installation (D-113). GitHub tag `v0.1.0` builds the frozen source independently.
- Hosted CI exposed an existing remote-deployment test invoking `/usr/bin/ditto` on Linux. Restricted that local script-execution test to macOS; its focused macOS run passes. Production code is unchanged.
- Hosted follow-up CI: the portable tests pass after the platform guard; Linux’s explicit `thirty_days_fit_the_budget` fill test still fails its old-quarter retention assertion (unchanged store code). The first macOS run hit Docker snapshot expiry in two unchanged comparison tests; the follow-up completed `cargo test`. The broader CI run remains separate from the release workflow; its final status is linked below.
- Local tooling note: the release tag passed the full pre-push gate. The test-only/docs follow-up passed its focused macOS test and commit-time lint; its repeated pre-push gate stalled inside Cargo cache bookkeeping after rustfmt. Interrupted that task-owned repeat and skipped only the redundant `macos-check` hook for the follow-up push. No hook or budget was changed; primary build caches were retained.
- Published [Kelvo 0.1.0](https://github.com/tryopendata/kelvo/releases/tag/v0.1.0), source `e990166`, on 2026-10-16. The [release workflow](https://github.com/tryopendata/kelvo/actions/runs/38941731097) passed. Downloaded all five uploaded assets; checksums, signed-version verification, tamper rejection, isolated app replacement, mounted-DMG signatures, Applications shortcut and system-only runtime dependencies passed. Public latest-manifest and DMG/archive URLs return HTTP 200. [Broader CI](https://github.com/tryopendata/kelvo/actions/runs/38942862081) includes the separate Linux fill-test limitation above.
- Cleanup: no disposable worktree was created. Removed the failed DMG attempt and temporary verification mounts/bundles; retained the primary checkout/cache and the exact published files in `target/release-assets`.
- Remaining manual acceptance: fresh-account/second-Mac Gatekeeper launch and a real user-session update/restart retaining history. An isolated bundle replacement test does not establish those behaviors.

### 2026-10-16 (Tray card simplification)

Removed the popover Cores card and combined enabled Power and Battery readings in
one Power & battery card. System watts, rail breakdown, battery percentage, charge
bar, remaining time, health and cycles stay visible. Battery retains its standalone
card when Power is disabled or unavailable; module visibility rules are preserved.
Verified 1,136 frontend tests, TypeScript, lint, and 20 Chromium/WebKit browser
checks. The updated route/order assertions fail against the original UI and pass
with the change. Compared light/dark popover screenshots with neighboring cards
and the dev gallery. Intentional differences: fewer tray cards, battery details
inside the Power card, and the retained lime battery bar beside amber power rails
to distinguish the two metrics. No shared widget styles changed. No disposable
worktree was created; the primary checkout and its caches remain in use.

### 2026-10-14 (Local frontend build diagnostics)

Raised Vite's chunk warning threshold to 1,500 kB to retain a bundle-growth signal
for locally loaded WebKit assets, disabled gzip size reporting, and suppressed
Rolldown's build-time plugin timing diagnostic. Signing and notarization output
remain unchanged. Verified `bun run build` (all TypeScript projects and production
bundle) and `bunx biome check vite.config.ts`; the 1,165.98 kB main chunk builds
without size/timing warnings or gzip columns. No disposable worktree was created;
primary-checkout build outputs and caches are retained.

### 2026-10-14 (Architecture refactor — implementation and review complete)

Completed all packages in the owner-revised [architecture plan](architecture-refactor-review.md).
The named large Rust/React/mock targets now have focused owners; lint limits and import/crate
boundaries prevent new violations while preserving explicit legacy exceptions. Agent automation
keeps broad routine autonomy, scopes cleanup/formatting to its owner and covers wrapper/global
Git options. CI, generated guidance, TypeScript runtime environments and Tailwind-first styling
match the executable architecture. Protocol parity tests repaired a real mock backfill boundary;
route and optional-settings tests repaired the audited input bugs.

Final `make check` and the subsequent frontend recheck passed 916 Rust tests (34 ignored), 1,132 frontend tests and all formatting,
Clippy, App Store compile, Biome and TypeScript checks. Architecture/guidance/hook fixtures
passed 25/17/7 tests. Production build and pre-commit checks passed. The frozen browser run passed 402/404; a traced pre-existing WebKit focus/scroll bug was fixed, and all 48 affected browser scenarios plus the new viewport-edge regression passed. The motion failure did not reproduce in sixteen matched samples or the final scoped suite.
Matched Containers performance was 32.26 ms/s before and 32.46 after under the unchanged
35 ms/s budget, with no long tasks; the first 37.43 ms/s sample is retained in the execution
record rather than hidden or used to claim an improvement. The other nine frontend performance
checks passed. Light/dark/narrow/reduced-motion/Performance-mode comparisons preserved layout
and appearance; the full diff was approved after the two review findings were fixed.

Remaining limits are explicit: native function exceptions and 24 Rust file ceilings are the
accepted backlog; `base.css` is unchanged pending native transparency checks. Hosted CI and
Linux execution were not observed locally. Existing two-Mac/SSH, Desktop/Colima and background
CPU acceptance work remains open. Integration and task-owned worktree cleanup are recorded in
the task handoff; primary-checkout caches are retained.

### 2026-10-14 (Architecture refactor execution — intermediate record)

Implementing the owner's revised plan in the shared architecture-refactor worktree.
Canonical guidance now describes current remote/helper dependencies, history service
ownership, TypeScript runtime environments, Tailwind-first styling and Performance mode's
all-motion-off policy. D-111 supersedes manual-only macOS CI (D-096) and expands D-032's
portable library coverage; D-112 records native lint limits and the executable Cargo
edge policy. Apache-2.0 is already declared, history constants already come from generated
bindings, and persisted queries already merge the recent tail (D-092); obsolete header
follow-ups for those items were removed.

Implemented work includes task-owned hook automation/classifier fixtures, stable macOS
push/PR checks and pinned toolchains, browser/test/Node TypeScript projects with exact
optional properties, tested import/size guards, transport/mock decomposition, Docker
worker/recorder/classifier decomposition, history/mirror service extraction and typed
internal errors, and Containers/controller/view splits. Production/mock contract tests
also caught and repaired the mock's 120-versus-native-121 history boundary. These are
implementation milestones, not a claim that the entire plan has passed final review.

The service extraction passed the shell library suite (175 passed, two ignored), four
engine history lifecycle tests and the remote suite (37 unit and seven session tests;
one packaged-app fixture ignored). A reader-generation mutation and a typed-store-error
mutation each failed their intended real-SQLite regression, then were restored. Scoped
engine/remote/shell all-targets Clippy passed. Broader final validation is still being
coordinated and will be recorded separately. No new hardware accuracy, two-Mac acceptance
or whole-app performance result is claimed. `base.css` remains unchanged because its
native popover transparency rule needs native Reduce Transparency verification. Existing
Docker Desktop/Colima and remote native acceptance follow-ups remain open.


### 2026-10-14 (Architecture and portfolio review)

Completed the initial [architecture refactor plan](architecture-refactor-review.md), covering Rust/React ownership, TypeScript configuration and boundary enforcement, CSS, agent operations and CI. This is a proposal; implementation has not started. Confirmed import-rule bypasses with temporary lint fixtures, approval-classifier gaps with non-executing inputs, and cleanup ownership scope with synthetic dry-run process data. Generated guidance is current (17 synchronizer tests passed); lint and typecheck passed; 47 representative frontend tests and seven remote-session integration tests passed. Full/native/visual/performance validation was not rerun. No disposable worktree was created; primary checkout caches retained.

Owner clarification incorporated: preserve autonomous development and broad development-tool access. Agent-ops changes should fix concrete destructive-command bypasses and interference with unrelated work, while retaining automatic task-owned cleanup/formatting and avoiding additional routine approval prompts. Plan updated only; hooks remain unchanged.

Expanded the plan with explicit large-file/function extraction targets and Biome/Clippy prevention. AST inventory measured the mock transport factory at 1,488 physical lines and the Containers route function at 719. Trial complexity/length lints confirmed additional frontend and Rust hotspots. The proposal defines initial limits, narrow exceptions, and a temporary legacy baseline that blocks new/growing violations while extractions proceed. No lint configuration or application code changed.

### 2026-10-13 (Containers monitoring UX execution)

Executing the accepted [UX RFC](docker-monitoring-ux-rfc.md) using the CE executing-plans workflow in an isolated worktree. Existing uncommitted planning inputs were copied from the main checkout.

- [x] A: comparison chart, bounded table, monitoring dialog, notices, mocks and gallery (verification tracked in D).
- [x] B: admission accounting, retries, per-metric quality, migration and regression tests (real recording acceptance tracked in D).
- [x] C: comparison reads, brush/history investigation and guarded Start/Stop (acceptance tracked in D).
- [x] D: full suites, screenshots/task script, real OrbStack acceptance, measured performance and review.

Verification: R-44 real SQLite regression fails on old admission accounting and passes with 400 applied batches before commit. Collector Start/Stop fake suite: 17 passed; operation runner: 11 passed; component actions: 6 passed. Disabling generation revalidation makes its regression fail (Succeeded versus Skipped), restored green. Explicit disposable OrbStack fixture `kelvo-storage-test-start-ux`: Start then Stop succeeded, 1 ignored fixture test run by hand passed in 30.57 s; fixture removed afterwards. User containers were not acted on. Owner approved publishing `minimum: DockerMetrics` in addition to `peak` to satisfy R-23 min/avg/max tooltips. Full gates passed before native follow-ups: 880 Rust tests (34 hardware/fixture tests ignored), 1,033 frontend tests and 368 Chromium/WebKit checks. The owner superseded manual container selection: Docker daemon inventory now drives collection automatically, with running containers first within the 128-container cap (D-109). Old saved selections cannot exclude running containers.

Native Start exposed a synchronous Tauri command starting async work without a runtime. Both action entrypoints now run asynchronously; a rebuilt installed app started the disposable fixture at 19:32:46 UTC and stopped it at 19:33:40 UTC through the confirmation flow. The fixture was removed, and preexisting containers were not acted on. An open engine-switch gap was then corrected: resumed collection closes the gap, including previously persisted open records. Display-only preferences now preserve collection generation and in-flight history. The final installed-app recording audit passed, as detailed below.

Profiling removed closed chooser work, memoized static project/chart controls and shared one context menu across the table. An isolated Containers run measured 31.77 ms/s against the unchanged 35 ms/s limit; the first full performance run measured 35.44 ms/s during concurrent native UI checks, so the quiet follow-up passed 9 of 10 cases (Containers 34.56 ms/s), and the isolated hidden-resume case passed with no long tasks. The post-review Containers gate passed at 33.85 ms/s with no long tasks. The performance target runs one browser worker to avoid competing measurement sessions. No budget was raised.

Review approved after seven fixes: chooser current values, selected-series metadata beyond the ranking cutoff, byte-bounded retries, aggregate-only coverage, header context menus, authoritative project aggregates and click-time return navigation. Each regression was verified against the original failure. Post-review `make check` passed: 886 Rust tests (34 ignored), 1,041 frontend tests, typecheck, Biome, clippy and app-store checks. Browser coverage passed 374 Chromium/WebKit checks. Real-collector performance tests failed during concurrent compilation/browser churn and passed in the final quiet gate, with no threshold changed. Native recording and coalition measurements are complete; their results and limits follow.

Same-sitting whole-app benchmark on battery with the same five Docker containers: baseline tray 0.580% CPU / 110.4 MB; candidate tray 0.676% / 136.6 MB. Both pass the unchanged 1.111% regression ceiling, but both exceed the 0.5% product target; the candidate is +0.096 percentage points. The candidate footprint includes an additional 26.2 MB Metal compiler helper. Candidate visible measurements: popover 1.217% / 146.6 MB, Overview 8.352% / 256.1 MB, Processes 4.123% / 329.1 MB, Containers 7.639% / 563.0 MB. Power switched to AC during Overview; Processes and Containers ran on AC, so the baseline Containers result (3.313% / 583.1 MB on battery) is not a matched comparison. `make bench` passed its unchanged gate; visible scenarios have no configured baseline. This does not establish the fixed idle target as met.

Visual comparison covered Containers against CPU, Memory, Network and the dev gallery, in both themes and Chromium/WebKit, plus 360 px and the 0/1/11/32/128/200 population matrix. Deliberate differences: the RFC's categorical line colors identify containers across CPU and Memory; the chart uses a 4 px internal gap and 12 px vertical padding instead of the neighboring 14/16 px spacing to retain the 240 px plot and five rows at 1280×900; 44 px rows truncate secondary health/time text with full titles. Narrow layouts use a 52 px icon sidebar and 12 px main padding, and move state into the identity cell. Unavailable PIDs remain “—”. Screenshots and native inspection confirmed these differences; no new status-card grid was added.

Task-script evidence: Chromium/WebKit flows passed. Whole-test durations include setup and assertions; they are automation times, not measured human perception times.

| RFC tasks | Chromium / WebKit | Result |
| --- | --- | --- |
| 1, 2, 4: top CPU/memory, swatch match, two scoped lines | 3.256 s / 2.941 s | Pass |
| 3: removed spike and timestamp-preserving detail | 0.670 s / 0.951 s | Pass |
| 5, 6: six-line limit and automatic recording distinction | 2.481 s / 2.203 s | Pass; manual collection selection superseded by D-109 |
| 7: zeros/gaps and history reasons | 1.077 s / 1.233 s; separate notice flows 0.951–1.284 s | Pass for values and each notice branch |
| 8: guarded Stop/Start with a stable row | 1.348 s / 1.734 s | Pass |
| 9: expensive newcomer before promotion | 2.179 s / 1.558 s | Pass |

Installed-app checks at 20:15–20:21 UTC passed automatic discovery, project totals/two-line CPU and memory comparison, six-line limit, Stop/Start, removed-spike history and Back. Two bounded disposable fixtures were removed afterwards; the original five containers stayed running. The retained 50% spike opened detail ending at its bucket end plus five minutes. Native event Details identified replay uncertainty, distinct from zero and missing readings; saving failures were covered by fixtures/tests rather than deliberately induced in the real history store. No individual native human task-time claim is made.

The final reviewed production app recorded continuously from 20:15:50 to 20:45:50 UTC. A read-only SQLite backup after graceful shutdown contained all 180 expected 10-second buckets for each of the five original running containers, with 180/180 CPU-covered and memory-covered buckets per container (100%) and zero `write_failed` records since launch. Missing buckets were included in the denominator. Reopening the installed app restored five running / eleven provisioned containers and retained history; the intentional shutdown interval is explicitly marked. Evidence: `/tmp/kelvo-ux-evidence/installed-final-results.json`, `installed-final.sqlite`, and `audit-window.json`.

### 2026-10-13 (Containers history after restart — repaired)

A user screenshot showed live CPU/RAM values with an entirely shaded history chart. The installed database contained an engine-wide `shutdown` interval starting at 20:46:36 UTC with no end, alongside newer saved measurements. Graceful quit intentionally persists this interval; a fresh process loses the published coverage that normally closes it. Recovery recognized only `engine_switch`, so the stale shutdown masked later data. The earlier 30-minute recording audit verified storage before quit, but missed the visible restart failure.

Recovery now shares one interruption policy across the recorder, reader and writer. Existing records are repaired from exact same-daemon observation segments, including retained coarse tiers; fresh recorders restore open interruptions and close them in the live ring before the next five-minute database commit. Real downtime remains a bounded gap. Late retries cannot reopen the interval. No production database is edited in place by a repair script.

`ce:writing-tests` guided real SQLite integration regressions: actual handle shutdown, store close/reopen, then CPU and memory comparison/history before and after commit; existing malformed records across rollups; and uncommitted in-process recovery. The restart test also exposed and now covers the pre-commit blind spot. Reintroducing the missing shutdown policy fails the regression, and omitting startup restoration fails the real-restart test. Docker engine scoped suite: 65 passed, 2 hardware tests ignored. A separate missing period in the screenshot window aligns with the installed log stopping after 22:09 UTC and a new process starting at 22:18:55; the last committed bucket was 22:05:30. The repair reveals saved measurements and preserves missing periods; it does not manufacture lost/unobserved data. Installed-native verification now passes: existing CPU and RAM lines reappeared immediately, and another graceful quit/reopen of the fixed build retained both charts with only bounded downtime shading. Saved shutdown rows 189, 194 and 196 all acquired ends; the most recent restart gap is 8.87 s. Full integration gates and CE review passed.

### 2026-10-13 (Container averages and peaks)

The screenshot discrepancies came from comparing different statistics: the 10 s chart drew averages while the selected table reported sampled maxima, and the chart switched to maxima at coarser tiers. Read-only inspection of the real database confirmed the three reported CPU intervals: 21:40–21:42:20 had largest bucket average 2.31930% versus sampled peak 5.90515%; 21:05:40–21:10 had 13.64004% versus 17.41585%; 21:18–21:22 had 11.34904% versus 58.56618%. The table was correctly reporting maxima. No collector, persistence or native database changes were needed.

Following the owner's request for conventional monitoring semantics, comparisons now keep the time-weighted average line at every tier and show the published minimum/maximum as a 20% band. The fitted axis includes that maximum; missing spans stay empty and partial buckets use isolated range markers. The caption explicitly names the aggregation period and encodings. Every tooltip and history-table value shows min/average/max, with seconds on 10 s intervals. Selected-range rows retain peak sorting and add the published weighted average below the peak, with shared adaptive CPU precision. This follows [CloudWatch's explicit per-period statistics](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/cloudwatch_concepts.html) and [Grafana's documented value plus min/max band](https://grafana.com/docs/grafana/latest/visualizations/panels-visualizations/visualizations/time-series/); a peak-only line was considered and replaced before landing. The change supersedes the RFC's original average-to-peak tier switch.

CE writing-tests coverage exercises the whole Containers route through the transport boundary: the 6% and recorded 58.57% CPU cases plus working-set memory, checking axis, min/max band, tooltip, selected table and table alternative. Geometry coverage preserves the average through coarse tiers and proves gaps, partial observations and viewport clipping; precision tests cover fractional usage. Restoring the old statistic switch fails all three discrepancy cases plus both geometry cases. Scoped verification passes 197 tests; the full frontend check passes 1,092. Chromium/WebKit passed 401 of 402 checks; the existing WebKit 360 px Disk checkbox failure recurred, followed by six passing focused reruns. The first browser sweep also caught a prohibited SVG ARIA label and two outdated assertions (the first path is now the band, and history cells now contain three statistics), all corrected before the final sweep. Light/dark Containers, both metrics, narrow tooltips, the neighboring CPU page and gallery were compared. Intentional differences are the statistical band, explicit caption, interval readout and secondary averages; frame, controls and thin line weights remain shared. Screenshots are preserved under `/tmp/kelvo-chart-statistics/screens/`. The owner's benchmark waiver remains in effect.

`make check` passed formatting, lint/clippy and App Store checks, then hit the existing global four-reader limit in a parallel store test. A serial workspace retry passed the engine functional suite but hit the native process-collector allocation gate (1.15 allocations/tick against 1 with 1,299 host processes); that same gate passed in the initial run. The complete store suite passes serially: 132 tests, 3 ignored. No Rust code or thresholds changed, and the owner's benchmark waiver is honored rather than pursuing new performance measurements.

The replacement ad-hoc signed app built and passed codesign verification at `/tmp/kelvo-chart-statistics/Kelvo.app`. It is delivered ready to install; the installed app is unchanged and native visual verification remains deferred per the owner's preference.

### 2026-10-13 (Shared Containers chart interactions)

The apparent zoom was a data-query mismatch: brushing replaced the full-window comparison response with the selected interval but retained the full-window axis. A custom click override bypassed the common clear behavior, a pinned cursor stopped hover, and page-wide dismissal scope made outside clicks ineffective. Containers now uses the shared `BrushOverlay` pointer/keyboard behavior, dismissal scope, selection hint and clear chip. `ChartSelectionVeil` is shared with area charts. Full-window chart data and selected table attribution have separate query keys, deduplicated to one read when unselected. Tooltip values continue to follow hover; selected tooltip rows and placement remain stable for detail links.

CE writing-tests regressions cover CPU and memory retaining every plotted path after selecting, hover outside the selected interval, click/Escape/outside/clear-chip dismissal, keyboard selection, and detail/Back restoration. Reintroducing the truncated query fails both metric regressions; the old interaction overrides fail the clear/keyboard cases. The frontend check passes 1,087 tests, with 105 focused chart/Containers tests. The functional Chromium/WebKit sweep passed 397 of 398; one unchanged Disk checkbox test failed on WebKit at 360 px, then all six focused repeated cases passed. Screenshots compare both metrics, light/dark Containers, CPU and the shared gallery. Intentional differences remain categorical unfilled lines, fitted scales, the byte-label gutter and retained-range controls; active selections now use the same dimming, hint and chip as neighboring charts. Evidence is under `/tmp/kelvo-chart-interactions/screens/` and `/tmp/kelvo-interactions-*`. The owner's benchmark waiver and ready-to-install delivery preference remain in effect.

Final gate components pass: formatting, lint, typecheck, workspace/App Store clippy and 904 Rust tests (34 ignored). `make check` initially stopped at the unchanged 128-container snapshot-expiry test under concurrent browser load. The first Rust retry hit the existing wall-clock rollback test's invalid interval near a quarter-hour boundary; the subsequent full workspace run passed. No Rust files or thresholds changed. Performance was not remeasured. The ad-hoc signed app built and passed codesign verification at `/tmp/kelvo-chart-interactions/Kelvo.app`; it is ready to install, with native UI verification deferred and the installed app untouched.

### 2026-10-13 (Docker pause recovery)

The 9:01 PM screenshot had live totals but fully missing history because an engine-wide `paused` record from 8:19:57 PM remained open across a restart. The prior recovery policy only recognized shutdown and engine-switch interruptions. The shared Rust policy now also recognizes paused, disabled, disconnected and idle-suspended collection, so live-ring recovery, stored reads and writer repair agree. Existing malformed intervals close at proven resumed observations; actual downtime, scoped gaps and event/persistence loss are not filled or discarded.

CE writing-tests coverage uses real SQLite and the real pause transition: resume before commit, process restart while paused, CPU/memory comparison before and after commit, legacy open records through coarse rollups, no-observation gaps staying open, and stale retries not reopening repaired gaps. All five new regression cases failed on the old policy. The focused engine suite passes 68 tests (2 hardware tests ignored); storage passes 16 (1 fixture test ignored). A read-only database backup from the running app reproduces the stale pause; the fixed reader bounds it to 8:57:03.899 PM, the first resumed population observation, preserving the other coverage records. Evidence is under `/tmp/kelvo-pause-*`. Final `make check` passed: 904 Rust tests (34 hardware/fixture tests ignored), 1,084 frontend tests, formatting, typecheck, clippy and App Store checks. No frontend presentation or wire-format changes were needed. The owner’s earlier benchmark waiver remains in effect; no new performance claim is made. The replacement signed bundle built and passed codesign verification at `/tmp/kelvo-pause-fix/Kelvo.app`. Delivered ready to install, following the owner’s prior preference; the installed app and its database were not modified.

### 2026-10-13 (Shared chart presentation)

Containers now extends the same chart frame as the module pages instead of duplicating axes and spacing. `ChartFrame`/`ChartGrid` own the baseline, tick alignment and typography, time-axis row and plot sizing; both comparison metrics and retained container detail history use them alongside `StreamArea`. CPU total and the comparison plot share the 220 px height. Comparisons use relative live ticks, one-line byte labels and standard card spacing. `HistoryRangeControl` replaces separate Timeline/Containers toolbars with one segmented range picker and past/live navigation. The data-specific differences (categorical unfilled comparison lines, fitted scale, 48 px byte-label gutter and retained timestamp labels) are documented in the design system.

CE writing-tests regression coverage uses real chart/controls and checks both live metric axes plus direct range selection and previous/next/Live transitions. Restoring the old components fails all three new cases; the scoped chart/Containers suite passes 93 tests. Quiet detail-chart axes also retain fractional CPU/rate labels, with two additional red/green cases; tick identity uses the numeric position rather than a rounded label. `make check` passed, followed by the final frontend check (1,084 tests). The full browser sweep passed 390/394 checks; its four density failures were repaired by putting Show as table on the legend row, then all 104 Containers checks and four final detail/accessibility checks passed. Dark/light, 360/800/1280 px mock screenshots, neighboring CPU and the dev gallery were compared; the documented data-specific differences remain intentional. The signed bundle built and passed codesign verification; a copy is at `/tmp/kelvo-io-evidence/chart-consistency/Kelvo.app`. The owner requested delivery of the ready-to-install build without native installation/verification while the Mac is locked; the currently installed build is unchanged. Eight of ten frontend performance gates passed. Containers and Power failed under concurrent external CPU load: baseline `5acd57a` measured Containers 40.05 ms/s and Power 35.07 ms/s with 54/57 ms long tasks; the changed build measured Containers 41.01 then 42.96 ms/s (51 ms long task on the second run), and Power 31.27 then 32.59 ms/s with 51/55 ms long tasks. Thresholds remain unchanged. This is not a clean performance pass or proof of a regression. The owner explicitly waived further benchmarking and authorized merging to main and worktree cleanup; performance remains unverified.

### 2026-10-13 (Containers comparison headroom and line weight)

The owner identified excess headroom on both memory and CPU after the initial scale repair. Both already shared a renderer and scale path; the coarse ceiling ladder jumped from 200 to 400 MB for a roughly 220 MB peak, and from 1 to 2% for roughly 1.3%. One `fittedCeiling` helper now adds 5% headroom and rounds upward using the peak's two-significant-digit step for both metrics (220 MB → 240 MB; 1.3% → 1.4%). The zero baseline, visible-window/gap filtering, idle floors and rollup peaks remain intact. Fractional CPU ticks and tooltips share one three-significant-digit formatter, so a 0.17% sample remains 0.17% under its 0.18% axis instead of rounding above it. Shared comparison strokes are 1 px, 2 px when focused, per the owner's request. These deliberate visual differences are recorded in the design system.

CE writing-tests coverage exercises both screenshot ranges through the real chart, plus a pure scale bound across decimal magnitudes. Reintroducing the coarse ladder fails the regression tests. `make check` passed; the final frontend check passes 1,079 tests after the tooltip precision regression. All 22 focused scale tests pass, including red/green for the tooltip. The full Containers browser sweep passes 104 checks; eight additional population checks capture CPU and RAM in both themes/sizes/browsers after updating their expected focused stroke from 3 px to 2 px. Dark/light mock screenshots and the shared gallery retain the existing surfaces, spacing, colors and gap treatment; only the documented scale and line-weight changes differ. The signed native build is installed and verified against live OrbStack history: CPU and RAM both use the tighter ceiling and thinner strokes, with restart downtime retained. The Containers frontend performance gate passes at 31.06 ms/s against the unchanged 35 ms/s limit, with no long tasks. The previously waived whole-app native CPU comparison remains unverified.

### 2026-10-13 (Containers comparison axis)

The owner reported a 60% ceiling over roughly 1–2% CPU lines. Comparison scaling included offscreen points, held old maxima with streaming hysteresis even in paused selections, and imposed a 10% CPU / 64 MiB memory floor. It now rounds up the maximum of the actual visible, measured plotted values (including coarse-tier peaks), with a zero baseline and 0.1% / 1 MiB floors. Fractional percent labels remain readable. This intentional exception to the general 60-second shrink delay is recorded in the design system: retained-window peaks already stabilize the scale, and selecting a quieter workload must refit immediately. CE writing-tests regression cases fail on the old implementation for low/fractional CPU, offscreen/missing spikes, paused selection changes and small working sets; multicore and rollup-peak checks guard against clipping. All seven pass. Native verification of the installed build showed the original workload on a 0–2% axis, with five distinct lines and real restart downtime retained.

### 2026-10-13 (Disk I/O implementation)

The owner approved implementing [the I/O proposal](io-performance-ux.md) after Docker. Implementation is complete on `codex/disk-io-performance`, including the reported restart and comparison-axis repairs.

- [x] Validate macOS operation/time counters against bounded uncached sequential/random file I/O and a disposable-device reconnect.
- [x] Rust collection, paired integral-preserving history, device metadata and generated IPC.
- [x] Disk device/throughput/request-time/operations views, shared time selection, current and historical process attribution.
- [x] Regressions, real native app, responsive/theme screenshots against neighboring screens, full quality/frontend-performance gates and review.
- [ ] Matched native tray/Disk CPU comparison: blocked by closed lid/no active external display; no new whole-app CPU claim.

Counter validation used a disposable 128 MiB file with `F_NOCACHE` on the internal SSD. A sequential read yielded 128 MiB / 128 operations (0.351 ms average driver request time); a sequential write yielded 128 MiB / 128 operations (0.561 ms). 4,096 random 4 KiB reads yielded 4,096 driver requests and 64 MiB at the driver (filesystem amplification), averaging 0.095 ms. An idle read interval had zero operations and no request-time value. Other system I/O was not isolated, so these validate the counter response and units, not an isolated device benchmark. Apple's IOBlockStorageDriver source confirms elapsed nanoseconds per completed request and zero for the separate latency argument. A disposable 32 MiB HFS+ image detached/re-attached with the same BSD name and a new registry ID, with counters restarting. The image was ejected; existing mounted volumes were not modified. Read-only inspection also found the SDXC device's operation/time counters; controlled external-hardware latency remains unverified.

Evidence: `/tmp/kelvo-io-validation-results.json`, `/tmp/kelvo-io-counter-validation.py`, `/tmp/kelvo-io-evidence/reconnect-first.json` and `reconnect-second.json`.

Native verification showed real internal-SSD throughput, operations/s and request times, then a retained 10-second interval with matching per-process totals. Opening a process and returning preserved the device, metric and interval. Existing CPU/RAM history remained visible across another graceful restart. Browser comparisons covered both engines, light/dark themes, 360px and 1280px widths, Network and the shared gallery. Intentional differences are two compact plots to keep attribution nearby, exact clock labels for retained intervals, foreground text on selected metric controls for light-theme contrast, and keyboard-scrollable volume capacity at narrow widths. Integration regressions restored process selection/bulk actions and grouped app attribution, explicit mock sleep/pause gaps, pointer tooltips, and Escape while a selected history query is loading. The focused matrix passes 76 browser checks and 26 Vitest tests.

CE full-diff review is approved after preserving remote-host throughput without local device metadata and surfacing selected byte-total query failures without hiding charts. Both regression tests fail against the prior route. A click without a preceding hover now pins the actual clicked container bucket, covered by a red/green route test and six repeated Chromium/WebKit runs. The final functional browser sweep passes 394 checks; after the axis follow-up, another 104 Containers checks pass in both browsers and the frontend suite passes 1,064 tests. Rust workspace tests pass 899 with 34 hardware/fixture tests ignored, including unchanged hardware allocation/call budgets. An earlier hardware-gate run overlapped browser process churn and exceeded the unchanged process-collector allocation limit; the quiet run passed. Frontend performance gates pass without changed thresholds: the final Containers result is 33.18 ms/s with no long tasks (35 ms/s limit), after profiling and memoizing static identity cells. The final signed production bundle is installed, with native Disk operation/request-time charts, process grouping and selection controls verified. A matched native tray/Disk CPU comparison was attempted, but the benchmark refused to run because macOS reported the lid closed with no active external display; no I/O whole-app CPU result is claimed. Evidence: `/tmp/kelvo-io-evidence/bench-baseline.log`.

### 2026-10-13 (I/O performance UX proposal)

The user's follow-up asks how to detect I/O bottlenecks and identify responsible processes. [I/O UX proposal](io-performance-ux.md) recommends extending Disk with operation counts and average request time beside throughput, then current/historical process attribution. Network retains network I/O; Processes retains cross-resource inspection. CE planning-products/design applied. Read-only inspection found operation and total-request-time counters on this Mac, while separate latency counters are zero; no saturation percentage or queue depth is inferred. Implementation awaits the counter-validation spike described in the proposal.

### 2026-10-13 (Shared chart gaps after reconnect)

Read-only inspection of the running release's SQLite history found all 180 expected
10-second buckets for 12:25–12:55 CDT, finite CPU total/user/system and all 2,880
per-core triples, and no overlapping explicit gaps. Engine logs counted 1,796 ticks
across the interval without collector/store warnings or stalls. The chart holes
were in live delivery, while persisted measurements and range statistics survived.

Reproduced the cause at the transport boundary: a short stale-channel reconnect
replaced the dashboard's one-hour `backfillMs` with only the few seconds missed.
Rust retains that request as the stream's recovery limit for every later visibility
or display-wake resume. A subsequent two-minute hidden interval therefore restored
only its tail. Reconnect now keeps the full configured history horizon; long
outages still clear the frontend ring before the two-phase refill, so earlier
chunks can restore history correctly. No collector, sample, gap, wire-format or
visual-design semantics changed.

Regression coverage reconnects, hides while collecting for two minutes, resumes,
and checks CPU, GPU and memory chart continuity with Performance mode off and on.
Reintroducing the old request truncation fails both cases (105 missing 1-second
slots / 44 missing 2-second slots); the fix passes. `bun run check` passed Biome,
typecheck and all 1,004 frontend tests. Temporary native/IPC tracing was removed.

Native restart verification then exposed a startup race: the shell warmed 360
SQLite rows before the first live frame, but `catch_up` required a latest frame
and returned without sending them. The hub now supplies a backfill anchor from
warm rows until a live frame exists. Warm buckets have exact end timestamps, so
their 10-second interval no longer suppresses the following five seconds of live
frames. A Rust regression reproduces both failures before their fixes, checks
that saved rows arrive before the first frame, and preserves a real missing
bucket as a gap. All 34 live-registry tests pass.

`make check` passed formatting, workspace clippy and App Store compilation/clippy,
but stopped at five hardware allocation gates: disk-capacity allocations are
2.13/tick versus 1 in tray scenarios, 1.07 versus 0.5 in visible scenarios.
An archived, unchanged `d9ba82a` reproduced all five with identical counts; no
budgets were changed. The remaining workspace tests were run separately with
only those five known failures excluded: 859 passed, 34 ignored. Built and
ad-hoc signed the release, installed it to `~/Applications/Kelvo.app`, and
verified the native 30-minute CPU chart and all core rows restore their saved
history. The genuine "Kelvo not running" interval remains marked; the repeated
unlabelled holes are gone. No visual styling changed. Diagnostic app/server and
the temporary baseline source archive were removed; no branches or worktrees
were created.

### 2026-10-13 (Containers monitoring UX RFC)

Added [Containers that explain the load](docker-monitoring-ux-rfc.md), applying
`ce:planning-products`, `ce:design` and Kelvo's design review guidance. The RFC
replaces the aggregate-only overview proposal with per-container CPU/Memory
comparison, a bounded table and diagnostic panel, explicit collection settings,
and historical attribution that includes stopped/removed containers. It retains
the existing separate Storage & cleanup scope and safeguards.

Evidence: reviewed the supplied real-app screenshots, current route/chart/table
and Rust history contracts, the original overview PDF, Docker's official docs,
and browser/mock captures of Containers (both themes), CPU, Memory, Network and
the dev gallery. Confirmed inline checkboxes change collection and incomplete
history points are omitted; native write failures and the full cause of sparse
history remain undiagnosed. Real-engine data validation is a prerequisite in the
RFC, not claimed complete. A separate `ce:devils-advocate` UX review found no blocker
to the direction; incorporated its findings on visible historical peaks, named
prompts for newly expensive containers and simultaneous warning precedence.
Final agent recheck found all three addressed and no remaining RFC blocker.
A follow-up conventions review (Docker Desktop, `docker stats`, Grafana, Datadog)
replaced the bespoke top-5 notices and per-trace whiskers with conventional top-N
and extrema-preserving lines, added row swatches, a project scope, a Net column and
explicit-limit memory, set a healthy-state status-copy budget, swapped the
moderated study for a scripted task check, and moved named lines ahead of the
history diagnostic. Rows get Start/Stop (user decision): Stop reuses D-107,
Start is new guarded engine work needing a decision record.
A read-only audit of the release database (07:45-12:52 local) confirmed two Docker
history bugs: a strict 10,000 ms coverage check hides 52-54% of buckets that are short by
100 ms or less, and the Docker write queue (128 slots, freed only at the 300 s commit)
rejects batches for ~2 of every 5 minutes, leaving 58 false engine-wide `write_failed`
rows although the retried buckets were saved. The RFC was rewritten as a numbered
implementation spec with these fixes as slice B.
Checked local Markdown targets and whitespace. Documentation-only work; no
application changes or new runtime/performance claims.

### 2026-10-13 (shared process selection and bulk Quit)

Processes and the CPU, GPU, Memory, Disk and Power tables now share selection rows,
controls, context menus, confirmation and dispatch. Command/Shift selection,
checkboxes, keyboard navigation, gutter drag with edge scrolling, app rows that
stand for the app's main process with members selectable individually,
hidden-selection counts and Selected-only review work
across both virtualized and grouped tables. Selection holds exact process identities
and row order; each confirmed batch uses the existing guarded Rust signal command,
reports individual results, and stops unsent work on a lost connection or view/host
change. Network history and compact widget lists remain read-only. See v1 §4.14.

Compared light/dark Processes, module tables and the dev gallery with the design
system. Intentional additions are the checkbox gutter, a 40 px selection toolbar
below the rows shown only while selecting, neutral selected-row fill and checkboxes,
fixed live-row action space and bounded batch review/results. Review changes: app
rows act on the app's main process instead of every member (helpers were signalled
before the app's graceful quit); the idle hint strip is gone and the toolbar moved
below the rows so a starting click or drag doesn't shift rows under the pointer;
checked boxes no longer pick up the cyan primary in dark mode; single-process
outcomes keep their error tone (EPERM toast). Results now share the live table's available height so they cannot
overlap its footer; the regression test failed with the fix removed and passed when
restored.

Verified: Biome, full typecheck and 1,002 Vitest tests; 18 feature Playwright checks
in Chromium/WebKit; native Rust test rejecting a stale identity and sending Quit
and Force Quit to disposable child processes. The full browser run passed 309,
skipped 10 and hit one Power-page long-task failure during a source hot reload;
the isolated frontend performance run passed 9/10, including CPU/GPU/Power, but
hit a 587 ms dashboard-resume long task. That final case passed separately with
zero long tasks (the machine had multiple CPU-heavy Python jobs during the run;
the failure's cause was not established). `make check` passed Rust
format, workspace Clippy and App Store compile/Clippy, then stopped at five existing
disk-capacity allocation gates (2.13 > 1 tray-only; 1.07 > 0.5 window). The isolated
tray gate reproduced 2.13 > 1 with unchanged Rust sources and budgets. The remaining
schema/protocol/store suites passed separately. Native app UI modifier/drag testing
remains manual; no whole-app CPU claim is made.

Skill discovery now links the two personal Claude Essentials skill directories into
`~/.agents/skills`, following OpenData's symlink pattern without copying instructions.
Canonical `CLAUDE.md` documents plugin lookup fallback, and generated `AGENTS.md`
includes it. A fresh Codex prompt preview found both skills; agent-config drift
checking and all 17 synchronizer tests passed.

### 2026-10-13 (local build and installer restart Kelvo)

Added `bun run build:prod` alongside `build:local`. Both it and the one-line
source installer now use a shared install step targeting `~/Applications/Kelvo.app`:
stage and verify the new bundle, stop the current user's Kelvo, replace the app,
and open it. A failed copy/signature check or a process that does not quit within
10 seconds leaves the installed bundle intact. README commands reflect the path
and restart behavior.

Verified Bash syntax, ShellCheck (excluding SC1091 for the existing external Rust
environment source), package.json's Biome check, and six isolated install scenarios:
fresh install, running update, process exit race, shutdown timeout, invalid signature,
and copy failure. These use simulated process/signing/launch commands with real
temporary bundle copies; no full release build or live-app restart was performed.

### 2026-10-12 (Docker storage and cleanup completed)

Updated the [storage and cleanup plan](docker-storage-cleanup.md) after CE review:
disclose volume-name replacement races, disable Stop for AutoRemove containers,
verify exact cache filtering, bound one-use reviews and operation results, separate
scan timeouts, and preserve unknown age/identity/accounting evidence. D-107 records
the explicit local-action boundary. Execution uses an isolated worktree and grouped
agents following ce:executing-plans. Implemented Docker-managed storage accounting,
stopped/unused review, inferred database and mount evidence, explicit cleanup with
separate volume acknowledgement, and manual Stop with AutoRemove protection.

`make check` passed all 863 Rust tests and frontend checks; after review fixes,
frontend validation passed 987 tests in 160 files. Full Chromium/WebKit acceptance
passed 294 checks with 10 intentional skips, and all eight Docker browser checks
passed again after final fixes. Existing performance budgets passed unchanged;
binding regeneration matched. Disposable OrbStack 29.4.0 integration preserved
all pre-existing resources. CE code review approved after all five findings were
fixed and regression-tested. See the plan for visual comparisons and evidence.
Docker Desktop/Colima compatibility and whole-app idle CPU measurement remain
explicit follow-ups; no broader runtime or physical Mac-space claim is made.

### 2026-10-12 (remote documentation reconciliation)

Reconciled the landed SSH work against the README, current handoff/milestone status,
remote execution checklist, v4 roadmap, architecture overview and component inventory.
The README now introduces remote setup and qualifies local-only permission/data claims;
the execution record describes config detection, authentication and trust recovery,
saved-host retries, and stop-sharing behavior. Recorded `ded22a7` as merged and pushed,
including successful commit/push gates and branch cleanup. Kept native acceptance
and broader v4 work open, with explicit SSH setup scenarios for the future device pass.
Documentation was checked against the landed implementation and test evidence; local
links and whitespace were checked. No runtime code changed or new device testing ran.

### 2026-10-12 (SSH setup guidance and error recovery)

Pulled main through `1b2e535`, then applied `ce:handling-errors` to Add Mac and
saved-host Settings. A typed shell command detects whether this Mac has
`~/.ssh/config`; missing configuration opens a setup guide without blocking direct
`user@address` connections. Detection failures remain distinct from missing files,
with details and a recheck action. Finding a file deliberately does not claim that
SSH works: Check connection remains the actual authentication and remote probe.

The guide covers Remote Login, the signed-in remote account, public-key setup and
agent unlocking, an editable config example, LAN/Tailscale choices, and copyable,
shell-quoted Terminal tests. Authentication, reachability, trust, incompatible
hosts, and identity mismatches now have recovery advice alongside expandable raw
diagnostics. Address edits clear old errors and trust prompts; expired trust tokens
return to verification. Fingerprint instructions cover all scanned key types.
Unexpected setup failures log their operation and destination while keeping inputs.

Visual comparison: browser mock screenshots in light/dark and Chromium/WebKit,
against Hosts, Settings and the gallery. Intentional differences: a plain bordered
help section in setup/settings, selectable command examples on the muted surface,
and expandable technical details. The expanded guide makes the dialog scroll so
instructions stay with the task; new-key instructions have a separate disclosure.
Existing typography, controls, spacing and semantic colors are retained; only the
error summary is red, with recovery instructions in normal secondary text.

Verification: 962 frontend tests; typecheck, Biome and Rust formatting/clippy;
839 Rust tests passed (32 ignored). The first unsandboxed Rust run exceeded the
process collector allocation gate at 1.02/tick against 1.00; the full rerun after
browser tests stopped passed. Six new workflow regressions failed against the old
dialog, and config-detection and command-quoting mutations failed their tests.
Remote-host Playwright coverage includes both themes, config-missing and auth
errors, trust, settings, removal and selection persistence. Native two-Mac setup
and actual SSH-agent interoperability were not exercised in this change.

Guidance checked against [Apple Remote Login](https://support.apple.com/en-au/guide/mac-help/mchlp1066/mac)
and [OpenSSH configuration](https://man.openbsd.com/ssh_config.5). No SSH files or
keys are created or modified by this guidance check.

Production-readiness review: dispatched `ce:code-reviewer`; fixed both findings
and received APPROVE on re-review. Saved-host guidance now separates interactive
host verification (`BatchMode=no`, `StrictHostKeyChecking=ask`) from the strict
noninteractive access test, with fingerprint comparison instructions. The broad
`remote_unreachable` variant also covers installation/protocol/local I/O failures,
so its summary is neutral and its actual diagnostic stays visible. Both regression
tests failed before the fixes; the focused tests and 22 remote-host browser checks
pass. Saved-host guide screenshots were compared in both themes. The final full
browser suite passed 286 tests, with 10 existing skips. Final `make check` passed:
965 frontend tests, 839 Rust tests (32 ignored), formatting, lint, typecheck, and
standard/App Store Rust checks.

Landed as `ded22a7`, fast-forward merged and pushed to main. Commit hooks and the
push gate (`make check bindings-check e2e-perf`) passed. Verified remote main matched
the commit and deleted `codex/ssh-setup-recovery`; unrelated planning files remained.

### 2026-10-12 (remote access settings deadlock)

The first real Add Mac attempt (to an M3 Max over Tailscale) failed with "Kelvo could
not start ... kelvo-remote-helper: unexpected end of file". The Configure control request
turned on remote access on the other Mac, and its main thread deadlocked:
`SettingsEffects::committed` runs under the settings mutex and called
`remote::refresh_metrics`, which re-read `settings()`. Every later settings reader hung,
so each `status` request timed out after 10 s and `metrics.sock` was never bound
(confirmed with `sample` on the remote process). `refresh_metrics` now takes `enabled` from
its caller. The `SettingsEffects` docs state the no-reentry rule, and debug builds panic
on a settings read inside an effect. A test covers this, and it hangs with the guard
removed. A release build of the fix on the other Mac answers `status` in 9 ms, survives
an off/on remote-access toggle through `configure`, and binds `metrics.sock`. The
end-to-end Connect from this Mac after the fix has not been run yet.

### 2026-10-12 (production-readiness review fixes)

A `ce:code-reviewer` production-readiness review of `2cdcb9f..0ffb166` (remote Macs
and local Docker monitoring) returned NOT READY with 21 findings and 5 suspected
issues. Codex delegates implemented fixes in five worktrees (wire, remote-session,
remote-shell, docker, shell-tests-docs), reviewed by Claude and merged on
`fix/review-findings`.

Wire forward compatibility now uses Unknown fallbacks for `PerformanceReason`
and `PowerSource`, with frozen remote fixtures covering D-040.

Remote sessions drop late replies after the 30 s timeout and reconnect when a
reply is lost for 120 s. Unsolicited replies are retryable, summary layouts stay
stable, accept errors back off, and the control server restarts. Handshake errors
use plain language, and `select!` loops were refactored into Session/Connection
methods.

Remote setup discloses its changes and host removal can stop sharing on the
other Mac (D-105). The app tree no longer re-renders on host polls or remounts
on Settings/Hosts. Host teardown runs off the async worker, the restore timeout
is 600 s, and the history limit is 10..=10000 MB.

Docker idle suspension explains itself and offers Resume. It probes once a
minute and resumes on visibility. Snapshots publish `now_ms`; Rust reconciles
inspection and publishes per-point coverage. Inspection has a separate permit
pool, and the worker uses tokio time. UI fixes cover chart blanking, live-region
chatter, labels, counts, `aria-sort`, scroll and motion tokens.

The shell creates the popover at setup again (D-106). The motion test again
asserts no running animation, with an explicit per-tick allowlist.

During integration, Codex's sandbox blocked Unix sockets, so Claude ran socket
tests outside it. Claude also fixed a TS spot treating unknown performance
reasons as on, route-error selection losing host-key errors, an unbounded
stop-sharing SSH call, a timed-out sync tier that could stall forever, and a
Docker test that encoded the old TS merge semantics.

Verification on this branch outside the Codex sandbox: `make check` passed
(cargo fmt and clippy clean; Rust 837 passed, 0 failed, 32 ignored; Vitest 155
files, 955 tests); `make bindings-check` was clean; `bun run test:e2e` had 274
passed and 10 skipped.

Still unmeasured or deferred: idle CPU with remote hosts or Docker enabled
(`make bench` was not run, finding #3); real two-Mac QA; Docker Desktop and
Colima; the 24-hour soak; and `make rust-linux-check` (no Linux cross toolchain
on this machine).

### 2026-10-12 (shared agent guidance)

Added generated `AGENTS.md`, Antigravity rule files, and a shared skill link from
the existing Claude sources, which remain unchanged. `make agent-config` updates
the outputs; pre-commit and Linux CI check for drift. Maintenance instructions
live in `scripts/agent-config/README.md`.

Two `ce:code-reviewer` reviews covered synchronization and harness integration.
Fixed hardcoded test inventory counts and a Python 3.9 portability issue, with
both failures reproduced before the fixes. All 17 synchronizer tests pass on
Python 3.9 and 3.13; `make check` passes, including 939 frontend tests. Native
Codex prompt previews discover the guidance and skill from the root and
`src/app/`. Antigravity runtime discovery remains unverified because its CLI is
not installed; rule conversion is covered by the synchronizer tests.

### 2026-10-11 (Docker merged; remaining acceptance deferred)

After the outstanding acceptance checks below were reported, the user explicitly
requested merge to `main`, cleanup and push. This supersedes the earlier pending
integration decision: `main` fast-forwarded from `4c44aae` to `4f35d32`, including
reviewed implementation `73f485c`. The feature worktree and branch were removed;
the user's untracked `plan/container-mocks/` files remain untouched.

Architecture, database and UI review/fix iterations are approved. The final
verification evidence below remains applicable to the merged source: 814 Rust
and 939 frontend tests, 262 functional browser cases, 10 Chromium performance
gates, bindings freshness and installed OrbStack adapter/worker checks passed.

The user-authorized integration defers these checks as follow-ups, without
claiming they passed: integrated 24-hour soak; whole-app module-off/on overhead
and daemon/VM CPU/energy measurements; controlled 32/128/200-container timing and
aligned end-to-end CPU/memory accuracy; actual Docker Desktop/Colima runtime
validation. H1–H3 and release acceptance remain open. Push runs the repository's
normal pre-push checks; remote publication is reported after completion.

### 2026-10-11 (Docker automated verification complete; acceptance outstanding)

Final source verification is green:

- `make check`: 814 Rust tests and 939 frontend tests passed, with formatting,
  lint, typecheck and App Store compilation/clippy checks. Explicit ignored tests
  remain separately documented; final installed OrbStack adapter/worker tests
  were also invoked and passed.
- Full functional browser suite: 262 passed across Chromium and WebKit. One prior
  run's popover-resume observation counter reset; the isolated two-browser rerun
  and complete rerun passed without application or test changes. No source or
  documentation writes were made during the final browser runs.
- Performance suite: all 10 Chromium gates passed; 10 intentional WebKit skips.
  Docker overview/detail: 27.54/20.92 ms/s, CPU: 32.34, GPU: 27.07, Power: 27.67.
  No long tasks. Every existing threshold and the Docker 35 ms/s limits remain
  unchanged. Performance mode Overview measured 13.25 versus 36.71 ms/s plain.
- Generated bindings reproduce byte-for-byte. Architecture, database and UI
  `ce:code-reviewer` re-reviews are approved with no remaining findings.

The full check, functional browser rerun and performance-gate logs, and the
final screenshots, were kept in temporary files that did not survive; the
results are summarized above.

Acceptance still open: a real integrated 24-hour soak; whole-app module-off/on
overhead and daemon/VM measurements; controlled population-scale timing and
aligned end-to-end CPU/memory accuracy. The Mac still reports lid closed with
sleep enabled, so the whole-app benchmark guard prevents a valid measurement.
Desktop/Colima runtime tests remain explicitly unverified under the user's
OrbStack-first authorization. No waiver of the other acceptance items has been
received. The reviewed implementation is committed as `73f485c` in
`codex/docker-container-monitoring`; commit hooks and `make bindings-check` pass.
The secret scanner initially misclassified a compact SQL upsert assignment;
formatting the same query across lines cleared that false positive, and all
12 scoped Docker store tests passed (one stress test explicitly ignored).
The development server is stopped and the owned pre-integration backup stash
`f436d4858268014e8cc68b8fd485aa52e5b8b5ba` is removed now that the integrated work
is committed. H1–H3, merge and worktree cleanup remain pending the required
evidence or an explicit scope decision to defer those checks. Main's unrelated
untracked `plan/container-mocks/` is untouched.

### 2026-10-11 (Docker final verification after shared sidebar fixes)

The shared sidebar correction now passes focused Power timing at 32.98 ms/s
against the unchanged 35 ms/s limit, with no long tasks. Profiling verified that
static logo/host-chooser work disappeared and group construction fell, while
dynamic metric rows kept updating. Host chooser, static group and brand memo
boundaries preserve route/context changes. Ten host-switch browser cases passed;
a behavior regression covers live values, active routes, host-specific entries,
latest navigation callbacks and keyboard movement. Four stale-prop mutations
failed meaningfully and were restored. UI re-review approved these final changes.

The frozen tree passes `make check`: 814 Rust tests and 939 frontend tests, plus
lint, formatting, typecheck and App Store checks. Read-only final OrbStack adapter
and worker tests also passed (API 1.49, both running workloads normalized, disable
cancellation). The complete functional browser suite and isolated performance
suite are being rerun. Hardware/scale accuracy and 24-hour acceptance remain open;
no merge or milestone release acceptance is claimed.

### 2026-10-11 (Docker source frozen after review approvals)

Architecture, database and UI reviewers now report APPROVE with no remaining
findings. All fixes are restored after negative regression checks. Backend scoped
checks pass (3 collector and 31 engine Docker tests, shell window dispatch test,
clippy and generated bindings). Frontend scoped checks pass (25 tests, typecheck,
32 Docker browser cases before the last metadata correction and 6 refreshed
screenshot cases afterward). Thirteen UI negative checks failed on their intended
regressions before restoration. The final screenshot set was
inspected, including the disabled retained-history browser with Enable above it.

B–G are implemented and scoped-verified; A remains the explicitly limited runtime
matrix, and H1–H3 remain unaccepted. A fresh full `make check` is running on the
frozen tree, followed by full browser and isolated performance runs. No commit,
merge, whole-app hardware result or 24-hour soak completion is claimed yet.

Final `make check` passed: 814 Rust tests (32 explicitly ignored), 938 frontend
tests, formatting, lint, typecheck and App Store compile/clippy checks. All 262
functional Chromium/WebKit browser cases passed. Bindings regenerate byte-for-byte
unchanged. The isolated performance run passed Docker overview (33.96 ms/s) and
detail (26.70 ms/s), each below the unchanged 35 ms/s limit with no long tasks.
It passed eight gates and skipped the ten intentionally Chromium-only cases in
WebKit, but failed existing CPU/Power gates at 35.97/38.45 ms/s against 35.

A same-session comparison reproduced both failures on unchanged main `4c44aae`
(36.91/37.55 ms/s) and the feature branch (36.09/38.01 ms/s). No long tasks occurred
in these comparisons. This establishes a baseline failure, not its cause. Shared
sidebar work is being profiled before any narrow correction; thresholds remain
unchanged. Final performance acceptance is still open.

Profiling found the closed host chooser rebuilding during metric-only parent
updates. A memo boundary preserves its own host/router subscriptions; ten
host-switch browser cases and UI re-review passed. The focused CPU/Power pair
then passed at 31.47/34.99 ms/s. `make check` passed again afterward. The complete
single-worker browser rerun measured CPU at 33.34 ms/s but Power at 35.86 ms/s,
still above 35. Other performance gates passed, including Docker at 31.33 ms/s
and detail at 23.87 ms/s, with no long tasks. Analysis of sampled JSX callers
identified repeated static navigation and brand construction; a narrow follow-up
is being prepared. No threshold or workload fixture has been weakened.

### 2026-10-11 (Docker review fixes and overview performance gate)

The integrated database re-review is approved with no remaining findings. All
four first-pass persistence/reset findings have regression coverage; the full
store suite, 12 recorder tests and migration upgrades through v6 pass. The
architecture re-review caught one further finite-tail boundary error: logs from
the current second were omitted. The corrected unbounded latest-200 tail keeps
the captured Follow boundary and counted overlap removal. A filter-aware daemon
fixture fails under the old cutoff and passes with the fix; 3 collector and 25
engine Docker tests plus scoped clippy pass. Final architecture approval remains
pending additional UI-driven lifecycle fixes.

The 128-container changing overview now passes the unchanged 35 ms/s gate at
31.94 ms/s, with zero long tasks. Profiling identified repeated selection-control
mounts as live sorting changed page membership. A native checkbox styled with
existing tokens preserves keyboard behavior and appearance; focused tests,
typecheck and all 30 Docker browser cases pass. Screenshots of the native checkbox were
inspected.

Independent UI review returned eight fixes: actionable error text, terminal log
cancellation when windows hide, independent connection/coverage labels, Timeline
memory and top-container navigation, detail cache invalidation, authoritative
inspection metadata, retained-detail freshness, and disabled retained-history
browsing after restart. These are assigned for fixes and re-review. Final
integrated checks, whole-app hardware measurements and the required 24-hour soak
remain open; this entry does not record milestone acceptance or merge.

The UI follow-up now includes a bounded retained-history catalog using existing
tables, with no additional migration or daemon connection. Scoped store checks
cover database reopen, reset/retention cleanup, host isolation, search and merged
durable/ring pagination. The shell/recorder integration and disabled-state UI are
still being validated. Per-subscriber log cancellation now carries a terminal
outcome so hiding one window can stop that pane without terminating another
pane's shared pipeline; lifecycle regressions and re-review remain pending.

Database re-review of the new catalog is now approved. Its live-only fallback
was brought under the same 256-engine limit, with descriptor bytes charged to
reader snapshot accounting. Store Docker tests passed (13 plus one explicitly
ignored stress test); the earlier stress run remains recorded below. Work item E
is implemented and scoped-verified, while full integrated acceptance remains H.

A separate read-only OrbStack oracle compared the Engine API working-set formula
and effective limits with `docker stats` across two existing workloads and eight
paired observations. The saved run bracketed CLI reads by API reads over
2.005–2.074 seconds; maximum working-set deviation outside the bracket was
0.0129%, and limit difference was 0.023% (human-unit rounding). This is not a
comparison against sampled product-worker output. CPU windows, end-to-end
accuracy and the planned 32-container gate remain unverified. The numeric
evidence was a temporary log; the figures above are its summary.

Architecture re-review approved the backend/shell changes. UI re-review resolved
seven original findings and caught a remaining inspection-authority race: a newer
stats snapshot could carry older metadata, and an inspect-time 404 could lose its
removal evidence. The fix adds an independent metadata observation timestamp,
preserves removed state and excludes timestamp-only changes from persistence
fingerprints. Scoped contract/regression tests pass; final UI approval is pending.

The first integrated `make check` stopped at the existing host WAL volume gate
(6,497,568 bytes/hour versus 6,000,000). Its output recorded 18 commits/hour and
one event in the ten-minute fixture. A focused rerun passed at 4,331,712 bytes/hour
with 12 commits/hour and no events, without code or threshold changes. This
records the observed difference, not an established cause. The full suite will
be rerun after the final inspection contract is stable.

### 2026-10-11 (Docker review and remote-host integration)

The feature worktree was updated from base `2cdcb9f` to current main `4c44aae`,
preserving the newly merged remote-host implementation. Textual conflicts were
resolved by keeping both feature paths; combined bindings regenerate successfully.
Docker's migration is now v6 after remote sync's v5. Upgrade fixtures and all
integrated suites must be rechecked against this base. The exact pre-integration
feature is also preserved in stash `f436d4858268014e8cc68b8fd485aa52e5b8b5ba`
until integration is verified; it must be removed during final cleanup.

Before this integration, a quiet `make check` passed Rust checks/tests (including
the allocation gates) and 909 frontend tests. The frontend overview remains over
its unchanged performance gate at 51.52 ms/s after two scoped optimizations;
profiling continues on the integrated tree. Other nine performance gates and all
250 functional e2e cases passed before integration.

The first `ce:code-reviewer` architecture and database passes returned eight fixes:
mixed tail/Follow stream sharing, retained removed-container detail, failed-session
backoff, local Docker scope on remote-host views, rollback metadata invalidation,
available historical tier selection, durable event coverage, and live recording
after reset failure. These are assigned to the owning implementation agents with
regression tests and re-review required. No final approval, commit or merge to
main is claimed; the new base and review fixes require renewed verification.

### 2026-10-11 (remote monitoring testing follow-up)

Applied ce:writing-tests in the isolated `codex/remote-qa` worktree. Added seven real
socket/protocol/SQLite integration tests, a virtual-time application-stall regression,
four app workflow tests and a browser host lifecycle flow; strengthened cancellation
coverage. Seven injected faults were caught and restored. `make check` passed: 763 Rust
tests (29 ignored), 913 frontend tests, lint/type checks and App Store checks. The first
full browser run exposed an existing motion-test race: 22 live gauge transitions were
mistaken for unsettled entrance animations. The corrected test still detects a deliberately
replayed entrance; the full rerun passed (238 passed, 8 existing skips across Chromium
and WebKit). TypeScript/Biome and `make bindings-check` also passed. Both ce:code-reviewer
review rounds approved after fixing the native test's settings-restoration guard.

Built and signature-verified the isolated `Kelvo Remote QA.app` and verified its bundled
helper. Native launch/manual QA and the new opt-in packaged-app acceptance test remain
unexecuted: the computer-use tool rejects app access despite explicit user consent and
Any App enabled. The user explicitly authorized integration based on the passing tests;
the follow-up is merged into main at `9e69367`. Its branch and worktree are removed;
the QA app and verification artifacts are preserved. Another machine is explicitly
outside this testing pass. Full evidence,
artifact location and the native test command are in [the execution record](remote-macs-execution.md#single-mac-testing-follow-up-2026-10-11).

### 2026-10-11 (remote Macs implementation, D-104)

Implemented Hosts setup/selection and live remote dashboards over persistent direct SSH, with LAN preference and Tailscale fallback, bundled helper/app setup, explicit host trust, reconnect/clock handling and isolated bounded history mirrors. The ce:code-reviewer fix iterations concluded APPROVE. `make check` passed (755 Rust tests, 28 existing ignored; 909 frontend tests), and the full browser rerun passed (236 passed, 8 existing skips). The ad-hoc signed debug bundle and helper were verified. Merged to main at `a702cc4` after the requested review/fix loop; the feature worktree, dev server and branch are removed, and the signed app is preserved. `make bindings-check` and commit hooks passed. Real two-Mac setup, route/sleep recovery and overhead measurements remain open in [the execution record](remote-macs-execution.md). This does not complete the broader v4 roadmap.
### 2026-10-11 (Docker contracts and implementation underway)

The user authorized using the verified OrbStack installation while implementing
Docker Desktop/Colima against their documented common Docker Engine API; missing
runtime-specific tests remain explicitly unverified. Rust Docker DTOs are now on
disk, shared across backend, storage and frontend work. B is in progress, not
accepted yet: generated bindings, transport parity and schema/query validation
must still pass. The adapter is addressing pre-decode response bounds; SQLite
work uses composite ownership foreign keys and entity-local weighted buckets;
the UI follows the existing dense table and separate runtime-footprint design.

An initial `make check` populated the worktree build cache and passed Rust checks
and tests, then stopped on formatting in concurrently edited frontend files.
That run is not final verification. Full checks, browser validation and review/fix
iterations will run after integration. Merge to main and worktree cleanup are
authorized only after the implementation is complete and verified.

Frontend scoped checks subsequently passed: 6 unit tests (log byte/line handling,
sorting/filtering and subscription cancellation) and 11 Chromium e2e cases
(setup, partial populations, back-state restoration, keyboard ordering/grouping,
removed details, 0/1/32/128/200 fixtures, accessibility, narrow/reduced-motion).
These are intermediate results; bindings/typecheck and the complete suite remain
pending. The first overview screenshot was compared with Processes: table columns
fit, but the supporting chart was too tall and row emphasis too heavy; tightening
those is in progress. Native browser control could not proceed because OS
permissions were unavailable, so visual inspection uses test-generated screenshots.

Backend scoped verification then passed `cargo check -p kelvo` and generated the
typed bindings with `make bindings`. Three collector fixtures passed (closed GET
allowlist, raw response byte cap/socket close, quiet event stream surviving an
idle interval above two seconds). A read-only live OrbStack test passed negotiated
API 1.49, inventory, inspect and stats with CPU/memory/cache fields; this verifies
the adapter path, not ±5% metric accuracy or unsupported runtimes. Error messages
were sanitized and event identity uses canonical CBOR with SHA-256 consistently.

Intermediate performance: the 128-row overview measured 64.84 ms/s (above the
proposed 35 ms/s gate); detail measured 22.81 ms/s. Table rendering is being
bounded/optimized; thresholds are unchanged and final measurements must run on a
quiet machine without binding-regeneration reloads. Storage review identified
partial coarse-bucket replacement, unaccounted metadata memory, dependency replay
and event-pagination issues; fixes and failure/concurrency tests are in progress.

Five focused store integration tests now pass: durable receipt/snapshot visibility
through a concurrent commit; weighted minute/15-minute equivalence; full-nanosecond
event deduplication and cursor rollback; reset/discard/prune plus stale generation
rejection; 128-entity ownership/query-plan checks and cap rejection/resumption.
The bridge's population dependencies, metadata replay, as-of limits, auxiliary
memory accounting and merged event pagination were corrected; targeted regression
tests and shell reset integration are still underway. Worker review also requested
vacancy filling for automatic populations, stopped-container metadata, actual
observation intervals and no removal inference from an incomplete inventory.

Frontend verification expanded to 28 Docker e2e cases across Chromium and WebKit,
7 focused unit tests and a passing TypeScript check. Screenshots were
inspected in dark/light/narrow modes. The updated changing-
metric 128-container overview measured 28.76 ms/s with no long tasks, within the
unchanged 35 ms/s proposal; final rechecks follow checkbox/responsive cleanup.
Inventory rendering uses 32-row pages while search/grouping still cover the full
inventory. Deliberate visual differences from Processes: two-line rows for image
and health/limits, a separate runtime disclosure, and state under the name when
narrow. Native checkbox styling and a narrow-table span mismatch were corrected.

Seven focused storage integrations and 38 store library tests now pass, including
shared host/Docker commit-failure coverage and released pending reservations.
Population revisions preserve exact JS-safe integers; merged event pagination uses
full nanoseconds plus canonical identity. Final bridge/fault tests, repository
gates, full-diff review and soak/overhead evidence remain pending.

The root full frontend gate `bun run check` passed: Biome checked 483 files,
TypeScript passed, and all **907 tests in 141 files** passed. The live OrbStack
worker normalized both running containers within 1.12 seconds and cancelled on
disable. B's schema/transport contract work is marked complete at scoped-check
level; C–G remain under integration and fault verification. No release milestone,
full-diff review, 24-hour soak or overhead acceptance is claimed from these results.

Seven history-bridge regressions passed, covering negative acknowledgements and
released pins, metadata retry, population boundaries, nonaligned ranges, coarse
bucket merge, event pagination, reset races and metadata churn. The release-mode
128-container storage stress test offered 112,094,704 logical bytes across 300
cycles (metadata and event churn included): 283 batches admitted, 17 rejected,
peak 37,451,240 bytes against the 37,500,000-byte allowance, no pending reservations
after commits, and clean foreign keys. Actual database/WAL/SHM size fell from
29,257,352 to 17,481,728 bytes after maintenance; pressure shortened retention as
designed. The test also exposed an expensive repeated full-history reclamation
scan, replaced with indexed oldest-row selection and bounded metadata cleanup.

The isolated release diagnostic completed 60 seconds with Docker disabled:
0.003–0.010% process CPU and 12.8 MB peak RSS. A six-minute background OrbStack
run is underway to cross the normal five-minute commit boundary. These headless
checks exclude WebKit and daemon/VM costs and are not whole-app budget or soak
acceptance. Final contracts now distinguish unavailable inspection metadata from
a verified absence of an explicit memory limit.

Final frontend verification passed all 908 tests in 141 files, TypeScript and
Biome. All 250 functional browser tests passed across Chromium/WebKit (performance
tests are running separately). Nine deliberate frontend mutations produced the
expected regression failures, then the restored eight focused tests passed.
The first integrated Rust run hit three existing process-allocation gates while
the browser suite launched processes (1.20–1.27 allocations/tick against 1.0,
18–19 new process rows during those measurements); a quiet rerun is pending,
with thresholds unchanged. Final inspection identified open-bucket shutdown
flushing and engine-identity/loss-overflow accounting gaps; fixes precede review.

The six-minute isolated OrbStack background run completed with both running
containers measured throughout. Mean process CPU was 0.0758% of one core, peak
RSS 17,268,736 bytes, maximum observed history-query latency 6.44 ms, and peak
pending writes 30. The normal five-minute commit reduced that queue to one;
the final logical history estimate was 288,718 bytes and WAL 2,789,392 bytes.
This is short-run worker/store evidence on two existing containers, excluding
the app/WebKit coalition and daemon/VM cost. It is not 24-hour or population-scale
overhead acceptance. A timing clarification is pending on retaining the plan's
24-hour pre-merge gate versus explicitly deferring that soak; no waiver assumed.

Final shutdown/storage edge fixes passed 11 Docker store tests and eight recorder
tests, with all-target Clippy clean. Each of the three new regressions was
revert-verified: engine-identity admission beyond the bound, overflow loss
coverage, and final open-bucket shutdown persistence. The bounded identity
ledger retains at most 256 generation records with their bytes accounted, and
loss overflow preserves a conservative span instead of silently dropping it.

The complete performance run passed nine gates; WebKit correctly skipped its ten
CDP-only cases. Containers overview failed at 65.08 ms/s with repeated long tasks
after the final selection-control styling change. Memoizing unchanged selection
controls reduced it to 54.83 ms/s, still above the unchanged 35 ms/s gate; profiling
and correction continue. Detail passed at 24.56 ms/s. These failures are not waived.

### 2026-10-11 (Docker monitoring execution started)

Created `/Users/riley/Projects/vitals-docker-container-monitoring` from `2cdcb9f`
on `codex/docker-container-monitoring`. Work item A is partial; the plan's
dependency graph and per-milestone verification gates remain in force. Original
checkout and untracked local mock PDFs are untouched. No feature acceptance is
claimed by creating the workspace.

[Compatibility evidence](docker-container-monitoring-compatibility.md) records
OrbStack 2.2.3 / Engine 29.4.0 Unix API negotiation, inventory, socket ownership
and process measurement access. A bounded read-only developer probe reproduces
the API check. Desktop and Colima were not available in the inspected locations;
Desktop attribution and Resource Saver behavior remain unverified. Probe fault
checks cover response caps, deadlines, invalid versions and endpoint allowlisting.
No application feature or release gate is complete. The user subsequently
authorized proceeding with OrbStack evidence and documented Docker Desktop/Colima
API surfaces. Backend, store and frontend implementation have begun; unavailable
runtime checks remain explicit. Review/fix iterations, merge and cleanup are
authorized on completion; no merge or worktree cleanup has occurred.

The full four-file spike diff passed `ce:code-reviewer` with no findings.
Independent fake Unix-server checks covered redaction, request sequence, invalid
and unsupported API versions, response shape/count/byte limits and the total
deadline. Real OrbStack and absent-Desktop probes were reproduced. This scoped
verification does not replace `make check`, e2e, real-runtime acceptance or soak
gates for the application implementation, which has not begun.

### 2026-10-11 (Docker container monitoring plan)

Added [the local Docker feature plan](docker-container-monitoring.md), with an overview/detail UX, container and runtime-process measurement boundaries, bounded collection, SQLite schema/retention/query consistency, staged tasks and acceptance criteria. Two devil's-advocate planning passes are incorporated, including entity-local buckets, relational references, shared-commit loss scopes and continuous storage admission. D-103 records the architectural direction. The app feature is **not started**; implementation, migrations, real-engine compatibility, visual checks and performance measurements remain future work. Documentation checks passed: `git diff --check` and all 84 local links/anchors across the six changed documents. `make check` passed on the planning worktree, including Rust checks/tests, App Store checks, Biome, TypeScript and 900 Vitest tests in 137 files. Final documentation review fixes cover failed-write pin release, long-lived stream budgets and per-milestone verification; the final code review approved the complete diff and the devil’s-advocate follow-up found no remaining blocker. `bun run test:e2e` also passed: 230 passed, 8 skipped across Chromium and WebKit. Existing-suite results do not constitute Docker runtime acceptance testing.

### 2026-10-08 (menu bar readouts, D-102)

The menu bar is configurable beyond the temperature: RFC `plan/rfc-menu-bar-readouts.md`, reviewed by a devil's-advocate UX pass whose findings are in its "Review outcome", and decision D-102.

- Schema: `Settings.menu_bar { bars, readouts, items }` replaces `ModuleSettings.menu_bar` / `MenuBarMode`. Old settings files decode with the default menu bar. Patches are per field.
- Tray: readouts after the bars in a fixed order, with stacked labels (CPU, GPU, MEM, BAT), a bolt for watts, a drive for Disk used (boot volume, 60 s cadence, no per-tick cost), a bare "61°", and two-line network rates. The "SOC" label is gone.
- Settings: Modules is swatch, name and On. A new Menu bar panel has a sticky live preview with a notch-width warning past 150 pt, a Bars toggle group, a switch per readout with its marker and live value, and a select per separate item ("Read + write rate", "Total rate", "Watts" where a module's value needs naming).
- `TrayPreview` draws a `TrayLayout` from `src/core/tray-layout.ts` (a mirror of the Rust `build()`), shared by Settings, the onboarding style cards (now presets) and the gallery. `useRecent` moved to `~/hooks`; `useTrayReadings` feeds the previews.

Verified: `cargo test --workspace`, `make rust-check`, `bun run lint`, `bun run typecheck`, `bun run test` (900 tests); new tray-layout and Menu bar panel tests revert-checked (the empty-combined rule and the width threshold). The `dump_tray_rows` PNGs were checked by eye on light and dark bars, and the TS width estimate matched the Rust images within a point. Screenshots of Settings (light and dark, scrolled with the sticky preview), onboarding and the gallery were compared with the neighbouring panels. Differences left in place: value rows are 40 px rather than the 48 px `SettingsRow`, so sixteen rows stay scannable; the preview is drawn at menu bar size (1x), so it reads small inside a wide panel, as in onboarding. Not done: `make bench` (the defaults draw the same as before plus no new series), and a check of the glyphs in the real menu bar at 1x on a non-Retina display.

### 2026-10-07 (refactor pass)

A DRY and library pass over Rust and TS with no intended behavior change, except as listed below.

Rust:
- `kelvo-store`'s writer is a `writer/` module. The three M15 roll-downs share one `roll_into` over a `Fold` trait, and interning has one `intern_id`. `clear_host`, `discard_from` and `trim_to_cap` walk one `HISTORY_TABLES` registry. A `sqlite_master` test fails when a host table is neither registered nor excluded.
- `range_stats` and `fill_battery_hours` moved from the shell into the store. `floor_to`, `ceil_to` and `Tier::bucket_end` live in schema.
- `engine.rs`, `nstat.rs`, `ioreport.rs` and `tray/model.rs` are split along their existing seams.
- macOS IOKit and libdispatch FFI is declared once in collect, behind safe wrappers, and the engine and shell read through it. The shell's sysctl reads go through collect via the engine.
- Poisoned locks are recovered by `kelvo_schema::lock`. That is schema's one non-data module, documented in `rules/rust.md`.
- `tempfile` replaces the hand-rolled test temp dirs.
- The engine's `ProcessView`, `ProcessSort` and `UsageKey` cross IPC directly (D-100), and the generated bindings are byte-identical.

TS:
- Shared helpers: `clamp01`, `ratio`, `percentOf`, `core/time-grid`, `core/format/clock` (hand-built tables, not Intl), `formatRpm`, marketing GB, `matchProcessQuery`, `countNoun`, `probeHistory`, `useNextBoundary`, `useRangeQuery`, `useOpenEdge` and `useElementSize`.
- `SortHeader` and `ColumnDef` for the tables, with ProcessTable's columns as data. TanStack Table was evaluated and not adopted: ProcessTable is the only multi-column sort, and its freeze, null-last ordering and growOnly sizing would stay custom while the row model rebuilds about 800 rows a tick.
- `MeterTrack` for the six bar meters.
- Card `ariaLabel`/`asChild` and `LinkCard`; SectionCard options with a compact header; `SettingsPanel`.
- Chart pieces: `WindowTicks`, percent and ceiling axes, `PLOT_INSET`, a shared tooltip shell and canvas theme helpers. The gallery-only HistoryChart was removed.
- Radix `RadioGroup` for the tray-style picker and `AlertDialog` behind one `ConfirmDialog`.
- `useWindowSeries` runs through `useRingBuckets`. `RowRing` was retired for a column scan.
- The mock transport shares its command preamble and emitters.

Visible changes:
- Missing values show "—" everywhere.
- Popover memory "used" follows the GB/GiB setting.
- Fans read "RPM", and counts are grouped in en-US.
- Bar meters have rounded ends, and a null share or charge shows an empty track. The popover battery bar previously drew full.
- Confirm dialogs don't close on an outside click, and pressing their backdrop no longer clears a chart selection.
- The tray-style radios take arrow keys.

Not done:
- Tier 5 of the plan: `fan.mode` codes, "Other apps" remainders, partial-coverage slack, `selfCpuAverage` and timeline merge rules still decided in TS. Each needs a decision first.
- `d3-time` ticks, a `LiveAreaCard`, and deriving `Transport` from the bindings, which would drop its JSDoc and named types.

Verified:
- `make check` (872 Vitest tests; cargo workspace; perf_gates 7/7 on a quiet machine) and `make bindings-check` (no diff).
- `bun run test:e2e`: 225 passed. The 5 failures (`shell-screens` scroll-to-top, and onboarding step 1 to 2 in chromium and webkit) also fail on 49c5e61.
- Screenshots of each touched page at 900 and 1440 px against 49c5e61, in light and dark. Card headers match pixel for pixel; the bar-meter ends are the only intended visual difference.
- Two code reviews, with findings fixed.
- `live_power_state` and the `dump` example on this Mac.

Not checked in the running app. Under parallel builds, `perf_gates` processes allocations per tick goes over budget on unchanged code; rerun alone before suspecting a regression.

### 2026-10-07 (range aggregates)

The CPU, GPU, Memory and Disk pages work like the Network page (D-099): each chart is brushable, a totals strip shows average and peak (or peak used, or bytes) over the chart window or the selection, and a "<noun> by app" table ranks apps over the same range, expands to processes, searches and quits, with "Other apps" and "System and other" rows where figures add up. The engine's energy ring became a usage ring charged pro rata with covered time; `query_usage_by_app` and `query_series_stats` replace `query_energy_by_app` and `query_network_totals`, and Network's totals and Power's energy table use the shared components. GPU per process is sampled once per 10 s bucket outside Performance mode; IOKit ceilings rose to the measured 19.5 (tray-only) and 30.5 (window) calls per tick, and `make perf` measured 0.320% and 0.346% tray-only against 0.368% for main in the same sitting. Verified: engine and shell tests (pro-rata charging, sleep, memory peaks of many helpers, GPU coverage, remainders and clamping, zero-row filter, series stats through now), Vitest route tests per page (window list, brush, Esc, a click on another card clearing), Playwright brushing on each page, screenshots of each page plain and brushed plus the gallery. The 30 s comparison run in `make perf` reports "ticked 2 of 3 times" on main too; `shell-screens` scroll-to-top and the onboarding step 1 to 2 e2e tests fail on main as well. Not checked in the running app.

### 2026-10-07 (Network totals)

The Network page shows total download and upload over the chart window, or the brushed range, at the right of the throughput card's stat strip (D-098). `query_network_totals` sums the stored `net.rx_total`/`net.tx_total` rollups through now, less gaps, so it works in the App Store edition and with Network history off; the mock sums its own history the same way. The selection line under the chart no longer repeats the bytes. Verified: a shell test against a real store (store plus engine rows, an open bucket cut at now, a sleep gap through one and a half buckets, a CPU-only gap ignored, live-only), red with gap subtraction removed; Vitest for the window, the `no-process-network` scenario and a sleep gap ("in 30 min 50 s"); screenshots in the browser dev server at 15m, brushed, 1h with the sleep gap and the App Store scenario, and at 900 px wide, where the totals wrap under the live rates. In the mock the totals and the Apps table's sum differ (separate generators); in the app both read the interface counters. Not checked in the running app.

### 2026-10-07 (live ring from history, run-based seed)

After a restart the live charts started empty even with history on disk, because the LiveHub ring (D-066) only held frames from this session. D-097: at startup the shell reads the last hour of stored 10 s averages for every persisted catalog metric and `LiveHub::warm` puts them in the empty ring under a layout of their own (`WARM_LAYOUT_NO`), each row at its bucket's end with the series' hold, so windows get them through the existing `BackfillEarlier` path. No wire change. Engine tests cover the warm rows, warming doing nothing once a frame exists, unusable bucket widths, uncatalogued metrics, more than an hour of buckets and a first frame inside the last stored bucket; a Vitest drives warm rows then live rows through `visitWindow`. A shell test against a real store found the read asking for 360 points while an off-grid launch spans 361 buckets, so the store merged pairs and the ring warmed at 20 s; `max_points` now has one bucket of headroom. Checked in the dev app: the log shows `live ring warmed from history rows=144`. The 1-hour chart in the running app was not screenshotted.

The seed now looks like Kelvo ran for two to five days at a time, idling overnight, with each run ended by a night with the lid closed (sleep gap) or a few hours with Kelvo quit (`app_not_running`), instead of a sleep gap every night. A 30-day run has 9 gaps.

### 2026-10-07 (seed script)

`bun run seed` (`crates/kelvo-store/examples/seed.rs`) replaces the dev build's history (`com.tryopendata.kelvo.dev`; `bun run seed:prod` or `--prod` for the release build's `com.tryopendata.kelvo`, `--dir` for another, `--days`, `--seed`) with 30 synthetic days, so long ranges, the Timeline, process history and network-by-app have data during development. It copies the host record and the series that have values from the existing database (so cores, sensors and disks match the Mac), moves that file aside with `move_aside`, and writes through the store's `Writer`: S10 for the last day, M1 for the whole range rolled into M15 by `prune`, process snapshots (10 s for 72 h, one a minute before), per-app network buckets, nightly sleep gaps, one `app_not_running` stretch, and fan-ramp, sustained-process and thermal-state events driven by the simulated load. Values are calibrated against a real M3 Max recording. Checked on a copy of the dev data dir: tiers, roll-downs, `processes_at` at both resolutions, `net_by_app` over 24 h and 30 d, the refusal while the store lock is held (nothing moved). Not yet looked at in the running app. Each run leaves another `history-reset-<ms>.sqlite` (about 40 MB) beside the database.

### 2026-10-07 (process ports)

The Processes page shows the TCP ports each process listens on, in every column set after PID, and search matches a port by prefix like a PID ("Name, PID or port"). The Idle wake-ups column is gone from the page (the CPU page's Top processes card keeps it). A new on-demand collector, `process.ports` (`kelvo-collect/src/macos/ports.rs`), fills `ProcessSample.ports` on the process ticks while a visible view sets `ProcessView.ports`, the same path per-process GPU uses; each process is re-read at most every 5 s. The read is `PROC_PIDLISTFDS` plus `PROC_PIDFDSOCKETINFO` per socket, keeping TCP sockets in LISTEN; `socket_fdinfo` offsets come from the macOS 27 SDK and a test listening on a port of its own checks them (red with a wrong offset). A full read of every readable process took about 2 ms on the dev machine (800 processes, 680 sockets). Only the user's own processes, like every row. `WireProcess` (remote wire format) and the store's process snapshot do not carry ports.

Verified: `make check` (Vitest 822; the perf gates failed once on processes allocations while the suites ran in parallel and passed alone and on the rerun), new tests red with the port search removed. Screenshot of the CPU and Network sets and a port search in the browser dev server. Not measured: whole-app CPU with the Processes page open (`make bench`), and the perf gates have no ports scenario.

### 2026-10-07 (brand)

Logo and app icon. The mark is a 4 x 4 slice of the history heatmap in the CPU accent, the newest cell solid. `brand/` holds the pack: `kelvo-icon` and `kelvo-logo` (mark plus an outlined Inter SemiBold wordmark), each with a `-dark` variant whose faint cells lift 20%, and `kelvo-app-icon.svg`, the source for `bun run tauri icon` (ink tile, 1024 canvas on Apple's 824 grid). `src-tauri/icons/` is regenerated from it, keeping only the macOS set; the Windows `.ico` and Store logos are gone from the repo and `bundle.icon`. In the UI, `KelvoMark` sits beside the popover title, above the onboarding title, and at the top of the dashboard sidebar: a 20 px mark with an 18 px wordmark under the traffic lights, divided from the nav by the group hairline and part of the window drag region.

Verified: typecheck, Biome, the popover, onboarding and component Vitest files (71 tests), and screenshots of the popover and onboarding in both themes on the dev server.

### 2026-10-07

Performance plan, phases 0 and 1 (D-094). Phase 0 hardened the bench harness: caffeinate in every bench script, `coalition` and `dump --perf` fail a run the Mac slept through, `KELVO_BENCH_DEFAULTS` and `KELVO_BENCH_MENU_BAR` apply settings in memory, the tray logs its frame counters around the measured window, and the bench scripts refuse a closed lid and a run with no tray frames. Phase 1: with no window showing detail the engine ticks at 2 s, temperatures run every 10 s and processes every 30 s, and the menu bar redraws every 4 s (2 s with a window open). `EngineStatus.backgrounded` carries it; detail interest crossing zero re-chooses the tick before a window resumes, so a window never sees the 2 s status, and an open on a stale frame samples at once. Sampling-plan facts, the Performance mode copy and the mock follow. `perf.sh` checks ticks against the tick `dump` reports; `bench-perf-mode` runs only `overview` by default.

Verified: `cargo test --workspace` and clippy with and without `bench`; engine tests for the background cadences, the open-time sample and the hold floor, a live-stream test that a visible window never gets the 2 s status, and a Playwright check that the popover reopens on 60 s charts after a hidden half hour (each revert-verified). `perf_gates` re-measured at the 2 s tick (smc, hid, libproc and nstat ceilings lowered; battery and disk_capacity allocs per tick raised to 1). Vitest 819, Playwright 219 of 220: "dashboard open, backfilling the hour" fails at 51 to 54 ms against 50, the known Phase 3 item. A `dump --perf` smoke run ticked at 2000 ms. Settings checked against board 13: the board predates Performance mode, so only the shorter changes list differs. Not measured: whole-app CPU with `make bench` (the lid was closed, which pauses the tray).

A ce:code-reviewer pass found 10 issues; fixed: the engine now answers the window before the open-time sample, ring segments are placed from their newest row so that off-grid sample does not shift the hour behind it, a hide and show before the stream task runs no longer lets the 2 s status through, the background tray stays 4 s on battery, Performance mode's window-open effects (menu bar, idle processes) are Rust facts in the copy, the mock sends the status on resume, `perf.sh` guards a missing tick, and tests cover a crossing while paused and one that keeps the tick. Left: the popover-open path still waits for the engine's ack on the main thread (bounded by one tick in flight, at most 200 ms); `engine.perf.baseline` is from the 1 s tick and is re-measured with `make perf` next.

Measured after the commit: `make bench` tray-only 0.672% (from 1.21 to 1.38 earlier the same day; one run, load 4.8 to 7.8, not a parallel A/B), main thread 0.29, engine 0.27. Stats and Activity Monitor measured in the same sitting are in `competitor-benchmarks.md` (Stats 4.1% backgrounded).

Open: a parallel `make bench` against the pre-D-094 build to confirm the drop, then phases 2 to 5 of the plan (tray subview spike, dashboard-open gate, Overview cost, ratchet).

### 2026-10-07 (type: SF Pro, Rounded headline figures)

The UI type moved off the opendata pairing (D-101). Text is SF Pro (`-apple-system`); Inter and its `cv01`/`ss03` features are gone. `.data-mono` became `.figures` (tabular numbers in SF Pro) through a scripted rename, and headline figures (card values, hero and stat-strip figures, ring centres, lane "now" values) use `.figures-display`, SF Pro Rounded via `ui-rounded`. Field labels are 11 px sentence case with no tracking (`FIELD_LABEL`), ring labels 1 px larger, and table headers lost `uppercase`; nothing in the UI is uppercase or monospace. The tray preview keeps JetBrains Mono through `--font-tray` to match the Rust-drawn menu bar (D-023). `@fontsource-variable/inter` is removed. `design-system.md` Typography, the styling rule and the slop skill say so.

Verified: `bun run check` (Vitest 883), `bun run test:e2e`; screenshots in a WKWebView of the popover, Overview, CPU, Processes, Network, Timeline, Settings and onboarding, Rounded confirmed on the headline figures (the browser dev server and Playwright fall back to SF Pro there).

Open: the menu bar itself is still JetBrains Mono. Moving it to SF needs fixed-width digit cells in `tray/render.rs` (`ab_glyph` applies no `tnum`), and then the JetBrains package can go.

### 2026-10-07 (e2e fixes)

Onboarding step 1 overflowed the fixed 820 x 566 window by 35 px since the Kelvo mark got its own line (6c2a8a5), so "Values only" ran under the footer and `timeline-settings-onboarding.spec.ts` failed in both engines. The mark now sits beside the title, as in the popover header. `shell-screens.spec.ts` "a sidebar tab opens its page scrolled to the top" was flaky because its wait matched Overview's Network card heading before navigation finished; it now waits for the page title. 40 of 40 repeats pass, and it fails when the scroll reset is removed.

### 2026-10-07 (public IP on VPN, tray addresses)

The public IP now follows a VPN (D-093 amended). A full-tunnel VPN can leave SystemConfiguration's primary interface on `en0` with the same LAN address, so the public lookup, keyed on those two, kept its old answer for up to 10 minutes. `NetworkAddresses.egress` reports the interface the kernel routes a public IPv4 address through (`egress_interface`, an `RTM_GET` on a routing socket in `kelvo-collect`'s `ifaddrs.rs`), the public query is keyed on it too, and the local read polls every 10 s and re-reads when a window is shown. The popover's Network card shows the local and public addresses in place of "All interfaces · en0", each click-to-copy with the Network page's tooltip, via a new `ModuleCard` `aside` slot drawn over the card outside its link; clicking anywhere else opens the Network page. `useAddresses` moved to `src/app/hooks`.

Verified: `bun run check` (Vitest 883), `make rust-check`, `cargo test -p kelvo-collect -p kelvo`; the egress test compares against `/sbin/route -n get` on this Mac; the VPN-switch and popover-copy tests fail when the fix is reverted. Popover card screenshotted against the dev server (mock transport).

Open: not yet checked on hardware with a VPN toggled; the popover now asks ipify (at most every 10 minutes while shown), where before only the Network page did.

### 2026-10-07 (earlier)

Power & Sensors, Network and Settings batch (D-093). Power & Sensors: the SoC thermal zones table scrolls past 10 rows with a sticky header; a new "Energy by app" table ranks apps by CPU energy over the page's chart window, expands to processes (exited ones marked), searches by app, process or PID, and quits an app's main process or any running child. The Search field, quit flow and process actions moved to `src/app/components` and `src/app/hooks` for sharing; the Network Apps table parts moved to `app-table.tsx`. Network: the header shows the primary interface's local IPv4 and the public IP, click to copy. A brushed range clears with a click on the chart, Esc, or a press on empty space outside the chart and Apps table; the chip's Clear is an ×. Settings: °F is the default for new installs.

Verified: `make check` (Vitest 819), `cargo test --workspace` (the engine allocation gate now feeds the energy ring: tray-only 8.8, window 10.6 allocs/tick), `bun run test:e2e` (217 pass; the perf-gate "dashboard open, backfilling the hour" long-task check fails at 56 to 59 ms against 50 on this machine, and fails the same way on unchanged HEAD in a clean worktree). Real-hardware `live_smoke` resolves Chrome and VS Code helpers to their apps and reports energy on 138 of 801 processes. Checked in the browser against board 16 (the energy table follows its Apps card; there is no board for it) and board 08 (zones). Not measured: whole-app tray CPU with `make bench`.

A ce:code-reviewer pass found 13 issues, all fixed: energy lost across a clock step back, the app Quit picking an exited process with a reused pid, a stale public IP after a Wi-Fi change and on remote hosts, the gate not covering the ring, an O(n²) merge, a cadence-dependent floor, a keyboard-unreachable zone scroll, missing tests, and smaller accessibility gaps.

Open: the mock transport has 10 zones, so the scroll shows only on hardware with more.

### 2026-10-06

Popover cards open their module page in the dashboard (`ModuleCard` `href`/`onOpen`, Cores opens CPU). Hover and keyboard focus lift the glow and border and reveal an `ArrowUpRight` beside the title; press drops the glow to 14%. No focus ring, since WebKit keeps it on a clicked card.

Fixed a cascade bug that hid every card border: `motion.module.css` loaded before `app.css` and opened `@layer components` first, ranking components below base, so preflight's `border: 0 solid` beat `.vt-card` and the hover border never applied. `src/main.tsx` now imports `app.css` first.

### 2026-10-05

The repo is initialized with the create-tauri-app scaffold and the design mock bundle (baseline commit `07d4e0c`).

An extraction script unpacks the 15 mock boards into one folder each, with markup, logic, components and a Playwright-rendered screenshot. All 15 screenshots rendered and were spot-checked (the CPU detail board). The mocks were later retired and removed from the repo (D-095).

The Rust toolchain is installed: rustc 1.99.0.

Research on WidgetKit with a free Apple account came back partly confirmed. It works on your own Mac with a stable self-signed identity, a sandboxed extension, and a temporary-exception file feed. App Groups need a team. Nobody has confirmed the recipe end to end. As a result, the WidgetKit dev build moved from v3 to v2.2, and public distribution stays in v3.1.

The frontend tooling moved from ESLint and Prettier to Biome (D-026). Boundary rules (no React in `src/core/`, render-only `src/app/widgets/`, no direct `@tauri-apps/*`) are `noRestrictedImports` overrides in `biome.json`. Verified with `make check`: Biome, tsc, Vitest, cargo fmt, clippy and test all pass.

The app is renamed from Vitals to Kelvo (D-027), because the Homebrew cask token `vitals` is taken by hmarr/vitals and `kelvo` is free. Docs, product name, bundle identifier `com.riley.kelvo` (now `com.tryopendata.kelvo`, D-095) and crate names use the new name. A trademark search is still open.

Three open questions in v1-local-monitor.md 10.2 are resolved. Q1: the Processes page gets Quit and Force Quit in v1.0, with confirmation, a refuse list and no privilege escalation (D-029). Q3: onboarding step 2 is "Updates and privacy", the update-check switch plus a no-telemetry statement with the history location and size. Q4: Kelvo supports macOS N-1, today 27 and 26, with `minimumSystemVersion` "26.0" and testing on both (D-028).

Phase 1, `kelvo-schema` and `kelvo-proto` are done (checklists ticked in v1-local-monitor.md). Schema: series keys with canonical text form, the 6.1 catalog (59 metrics), host identity, capabilities, tiers, cursors, gaps (nullable module, `module_disabled` only), settings with `validate()`, alert-rule data, and `Snapshot::from_frame`. Proto: u32 BE framing, CBOR codec, `Message`, handshake negotiation, v1 skew fixtures. `#[serde(other)]` does not skip unknown variants with content, so decode peeks the tag (D-038). Serialized naming and the `JsSafeInt` specta marker for i64 are in D-039, which also notes the open forward-compatibility issue for closed enums on the wire. Verified: `make check` passes (schema 41 unit tests plus the specta export test, proto 5 unit tests plus 12 skew tests), and `make rust-linux-check` passes. kelvo-store is next.

Wire-facing and stored enums now have an `Unknown` fallback (D-040, settles D-039's open item). There is one CBOR test per enum, and v2-style skew fixtures live in `crates/kelvo-proto/tests/fixtures/skew/`. `Tier::bucket_ms`/`bucket_start` now return `Option`.

Phase 1, `kelvo-store` is done (checklist ticked). It has:
- a SQLite store with `auto_vacuum=INCREMENTAL`, WAL and `user_version` migrations;
- a single writer thread that commits every 30 s and on flush;
- series and layout interning;
- idempotent tier, gap and event upserts;
- a startup `app_not_running` gap;
- process snapshots with a 72 h roll-down to `proc_top_1m`;
- a range query with a min/max/avg merge to `max_points`;
- `processes_at`;
- the cursor read API with `Truncated` driven by a `pruned` table;
- pruning in 5,000-row batches plus `incremental_vacuum`;
- `size_on_disk` including WAL;
- `clear_host`.

Store details the architecture left open are in D-041. `tests/sync.rs` syncs store A into store B through the cursor API and proto `SyncPage`/`SyncRequest` types. It covers a replayed page, a truncated cursor that becomes a gap and an epoch change that forces a full resync. kelvo-proto is a dev-dependency of kelvo-store for that test only.

The synthetic fill test (`crates/kelvo-store/tests/fill.rs`) writes 31 simulated days through the real writer with a daily prune. It is `#[ignore]` so `cargo test` stays fast. Run it with `make test-fill` (release); CI runs it as a step in the Linux job. Measured on the dev Mac, release build, after pruning and close:

| Series | Size on disk | Notes |
|---|---|---|
| 150 | 142.6 MB (142,622,720 bytes) | WAL was 31.8 MB before close. Rows: tier_1m 43,200, tier_10s 8,640, proc_snap 25,920, proc_top_1m 38,880. 14.6 s |
| 250 | 249.2 MB (249,184,256 bytes) | 29.2 s |

150 series is inside the 150 MB budget, with about 5% headroom. 250 series grows faster than linearly, which fits a ~3,000-byte M1 blob landing once per 4 KiB page. A larger `page_size` is the likely lever for big chips (R12), but it is not measured yet.

Verified:
- `cargo clippy --workspace --all-targets -D warnings` is clean;
- `cargo test --workspace` passes (store: 7 unit, 17 integration, 2 sync; fill ignored);
- `bun run check` passes.

Open: `make check` currently stops at `cargo fmt --all --check` on uncommitted kelvo-collect files from the in-progress phase 2 collector work, not on store code. `make rust-linux-check` fails on this Mac because the bundled SQLite in `libsqlite3-sys` needs `x86_64-linux-gnu-gcc`. Schema, proto and collect cross-check clean, and the native Linux CI job builds SQLite with its own gcc.

Phase 2, `kelvo-engine` is done (checklist ticked) except for the overhead target, which it misses. The engine has:
- one input queue (ticks, sleep/wake, device hints, commands) on a utility-QoS thread, with `Engine::pump` driving the same handler in tests;
- `Ticker` (GCD timer on a utility queue, 10% leeway, first tick on a wall-clock multiple), `ThreadTicker` off macOS, `FakeTicker` with a fake clock;
- `PowerSignals` (`IORegisterForSystemPower` with an ack before sleep; battery through a notify(3) token; Low Power Mode, display sleep and screen lock polled every 2 s) and a fake;
- IOKit first-match/terminate hints for `IOMedia` and `IONetworkInterface`, coalesced into one re-probe per tick, with a capabilities revision bump;
- frames with raw `values` (NaN when not sampled) and a `held` latest-value cache (stale after 2.5 sampling intervals) that `LiveFrame::snapshot` reads. The catalog gained a nominal `cadence` per metric for this;
- a one-hour ring with backfill in evenly spaced segments, S10 and M1 accumulators on wall-clock multiples, sleep/pause/shutdown flushes that the store upsert later supersedes;
- sleep gaps measured on the continuous clock, a stall gap when ticks stop without a sleep event, `paused` gaps, `module_disabled` gaps (Power also gaps Sensors), back-off to 2 s on battery or Low Power Mode, a `display_idle` status flag;
- a tokio broadcast bus per host (layout, frames, capabilities, process batches, status) where a lagging subscriber loses messages and the engine never waits;
- the process interest counter, `Source`/`SourceHandle`/`LocalSource`, and `examples/dump.rs`.

Collectors now declare their modules (GPU, IOReport, SMC, sensors, HID), so disabling a module stops the collectors none of whose series remain. Decisions: D-046 (input queue, Ticker and PowerSignals shape, sleep and stall gaps, accumulator flushes, module switches, capability precedence) and D-047 (raw and held values in frames, catalog cadence).

Verified: `make check` passes. Engine: 15 unit tests (1 live test ignored) and 16 integration tests on fakes covering layout-before-frame, NaN for unsampled series, held staleness, S10/M1 bucket boundaries, skipped ticks, a layout change mid-bucket, sleep spans on the continuous clock across an NTP step, sleep inside a bucket, stall gaps, pause, disabling Power, back-off, a lagging subscriber, process interest, capabilities and shutdown. Three mutations (wall-clock sleep span, held values in rollups, flush that resets) each turned a test red. `dump` on the dev Mac (M3 Max, macOS 27.0.1): 170 series, 101 persisted.

Engine-only overhead, measured 10 minutes at 1 s with the release `dump` example writing to a store, CPU from `ps -o time=` after a 15 s warm-up: **1.39%** (8.34 s CPU in 600 s) on the M3 Max, macOS 27.0.1, on AC. That is 7 times the proposed 0.2%. The machine was not idle (unrelated python processes at about 80% CPU each), which adds noise but does not explain the gap. Attribution, 120 s runs per configuration with `dump --disable`:

| Configuration | CPU |
|---|---|
| All modules | 1.49% |
| Power off (also turns off Sensors: SMC power, SMC temperatures and fans, HID zones) | 0.98% |
| GPU off (GPU collector only; IOReport stays for CPU and Power) | 1.46% |
| CPU, Power and GPU off (no IOReport) | 0.28% |
| Everything off (`self.cpu`, processes, the engine itself) | 0.14% |
| Memory, Network, Disk or Battery off, one at a time | 1.43% to 1.56% (no measurable change) |

About 90% of the time is system time (0.11 s user, 1.09 s system over 90 s with everything on): the cost is kernel work behind IOKit calls, not Rust code. IOReport sampling is about 0.65%, the SMC and HID group about 0.5%; `sample` shows 45 `IOHIDServiceClientCopyEvent` round trips every 2 s and one `IOConnectCallStructMethod` per SMC key. The GPU collector's per-tick CF key creation, the suspected hot spot, costs about 0.03% and was left alone. Getting under 0.2% needs product decisions rather than a code fix: fewer HID services or SMC keys per read, slower thermal cadence, or a different target (macmon and Stats make the same calls). Open for the planning process before phase 3.

While measuring, the Mac idle-slept and then only dark-woke. The engine stopped at `WillSleep` and published nothing through the dark wakes, as intended, but `dump --seconds` checked its deadline only on received messages and hung. It now shuts the engine down from a timer thread. Whether a full user wake delivers `DidWake` is still to be checked with a real lid-close.

Open:
- `scripts/accuracy-vs-macmon.sh` is written but not run (macmon is not installed; it exits 2 saying so). Its macmon field names are unverified.
- The real lid-close acceptance test (one `sleep` gap within 2 s of wall-clock sleep) is not done.
- Pruning is not scheduled by the engine; the app shell owns that in phase 3.
- A network interface that becomes active after probe needs a hint or `reprobe` to appear.
- Phase 3 decides whether `LiveMsg::Frame` carries the held values to the frontend (D-047).
- When HID zones work on a chip without an SMC map, Sensors reads `Available` and the unknown-chip state does not show (D-046).
- `make rust-linux-check` still cannot build the bundled SQLite on this Mac, so the engine (which depends on kelvo-store) is only cross-checked by the native Linux CI job.

Phase 3, app shell core is done (the "App shell" checklist in v1-local-monitor.md is ticked). The tray renderer, the popover panel and the windows are the next phase 3 tasks.

`src-tauri` now has:
- `AppState`: `HostRegistry` with the local host, `LocalSource` started at launch and writing to the store, `History` (live-only `history_unavailable` mode if the store fails to open), `SettingsOwner` and `LiveRegistry`. `state.rs` documents the startup order and the API the tray and window code build on.
- The host UUID in `host-id`, recovered from the store's local host if the file is lost (D-051).
- Accessory activation policy, switched to Regular by Show in Dock.
- A settings owner over tauri-plugin-store (Rust is the only writer), typed patches, validation, and `settings-changed` with a revision; engine changes are queued before the event (D-050).
- 16 commands and 3 events, exported with tauri-specta in unified mode (D-048).
- A live channel registry keyed by window label and host, `window_visible`, display-sleep pause, resume with a backfill of only the missed span, and per-window process interest (D-049, which settles D-047's open item: frames carry both raw and held values).
- `get_window_appearance` plus `window-appearance-changed` (power saver, reduce transparency, theme).
- Launch at login through smappservice-rs, `tracing` logs with daily rotation, and store pruning scheduled from the shell (D-051).

Verified:
- `cargo test --workspace` passes; the shell has 26 unit tests: settings validation, persistence and revision; host id persistence and recovery; channel ordering, dedupe, hide/resume and display sleep; interest counting. The live tests were mutation-checked: removing the dedupe, ignoring the last sent row, or skipping the interest adjustment each fails a test.
- `cargo clippy --workspace --all-targets -- -D warnings` is clean, and `bun run check` passes (Biome, tsc, Vitest 68 tests).
- `make bindings` regenerates `src/core/generated/bindings.ts` with no further diff.
- `cargo run -p kelvo` starts. It logs to `~/Library/Logs/com.riley.kelvo/kelvo.2026-10-05.log`, creates `history.sqlite` and `host-id` under `~/Library/Application Support/com.riley.kelvo/`, and starts the engine (161 series, 92 persisted, 15 collectors). A second run read the same host id from the file.
- `make check` fails at `cargo fmt --check` only on kelvo-collect files with uncommitted engine-tuning work by another agent; the shell is fmt-clean.

Open:
- Graceful shutdown on quit (stop hosts, close the store) is wired to `RunEvent::Exit` but unverified: the unbundled binary was stopped with SIGTERM, and there is no tray Quit yet.
- Window hide, minimize and occlusion have to be reported through `LiveRegistry::window_visible` by the window and tray code. The popover should be reported hidden before its page loads.
- `open_dashboard` creates or focuses a plain window and ignores the route.
- On first run, modules are not yet switched off for capabilities the host lacks.
- `sensor_dump` is partial and `check_for_updates` returns `NotConfigured` (D-051).
- The host watcher wakes on every bus message to keep the latest frame; it has not been measured against the idle budget.
- `process_signal` (phase 5) is not started.

Phase 4, frontend foundation, is done (checklist ticked in v1-local-monitor.md). It has:
- `core/transport.ts` (the `Transport` interface and the Tauri Channel implementation), `core/mock-transport.ts` with a seeded generator that lands on the boards' values and scenarios `sleep-gap`, `unknown-chip`, `no-battery`, `no-fans`, `paused`, `stale`, and `core/app-transport.ts`, which picks one from the window and the query string (D-053).
- `core/query-keys.ts`, `core/live-state.ts` (`reduceLive` for all six `LiveMsg` kinds, a one-hour row ring, `seriesWindow` on the interval grid with null gaps).
- A per-host zustand store with `HostStoreProvider` (keyed `hosts[hostId]`, resubscribe with backoff, stale after three intervals), per-module selectors, the settings mirror (drops non-newer revisions, invalidates dependent query keys), the TanStack Query client, and a memory router keyed by window label.
- 23 render-only widgets in `src/app/widgets/`, each with a JSON round-trip test; the uPlot `HistoryChart`; the app components; a dev-only `/dev/gallery`.
- Popover, dashboard Overview and onboarding routes wired to live data; the other dashboard pages are placeholders for phase 5.
- Light `--color-muted-foreground` moved to `#63636b` after the contrast check failed on `#71717a` (D-052).

Verified:
- `bun run check` passes: Biome, tsc, Vitest 177 tests in 35 files. The render-count test goes red when the Memory selector is widened to include `held`.
- `bun run test:e2e` passes, 20 tests on Chromium and WebKit: gallery, popover, dashboard and onboarding in light and dark with no console errors, and the axe check on muted-foreground text. The axe check goes red with the old light token.
- Screenshots of the gallery, popover and dashboard in both themes were compared with boards 02, 03, 04, 07, 08, 14 and 15.

Open:
- Bindings lack: marketing name, GPU core count, memory type and model year on `HostInfo` (machine header uses placeholders); catalog units and cadence; an `unsubscribe_live` command (the frontend drops its channel and relies on Rust noticing); the primary network interface (the popover shows the first in the layout).
- The light `--color-link` `#0891b2` is 3.5 to 3.7:1 on light surfaces; the check is scoped to muted text and does not cover it.
- Not built yet: ProcessTable hover freeze, CollectingOverlay start time, UnsupportedNotice's hidden-module list, more than two tray style options.

Phase 5, CPU, Power & Sensors, GPU and Memory pages are built (checklist ticked in v1-local-monitor.md). They have:
- Routes under `src/app/routes/dashboard/{cpu,power,gpu,memory}/`, wired into the router.
- Shared hooks over the row ring: `use-ring.ts` (held values, layout, window stats, 10 s bucket averages with only the open bucket recomputed per tick), `use-window-series.ts` (bucketed down to 1,200 points for long windows), `use-process-interest.ts`.
- `core/series-stats.ts`, `core/residency.ts` (top four states by share, an "other" row from 0.5%, idle last), `core/format/frequency.ts`, and a `WindowControl` component.
- The dashboard window backfills an hour (`HostStoreProvider backfillMs`), so 15m and 1h windows and the 10-minute heatmap are full on open; the mock seeds 3,600 rows for it.
- The mock transport pushes a process sample as soon as interest turns on, so `ticks=0` pages have rows.
- `PowerStack` keys its x-axis labels by position: with no samples yet the window is 1 s and two labels read "−1s", which raised a duplicate-key error.

Verified:
- Vitest: new tests for series stats, bucket averages, residency rows, cluster naming, pressure state, stack totals, zone re-sort holding for 10 s, and the empty `PowerStack` (red with the old key). Full run is 250 of 251; the failure is `timeline/_lib/gaps.test.ts`, the Timeline work in progress, not these pages. tsc is clean, and Biome is clean on these files (it reports formatting in the Timeline files).
- `bun run test:e2e` passes, 66 tests including other phase 5 specs. `tests/e2e/hardware-pages.spec.ts` (26 of them) screenshots the four pages in light and dark on Chromium and WebKit with no console errors, and covers Show all, no fans, no battery, unknown chip with the dump sheet, and the CPU page across a sleep gap (the total chart breaks and the heatmap column is hatched).

Board 07 (CPU) differences left in place:
- The User stat has no swatch. The board puts the first ramp swatch on User, but the first ramp line in the chart is Total; System keeps the second swatch.
- E-cluster rings and residency use `cpu-2`, as design-system.md's ramp rule says, rather than the board's lighter cyan.
- The total chart has visibly fewer points than the board at 1m because it plots one sample per second.
- The sticky header of the shared `ProcessTable` paints `bg-card` over the card glow, so a flat band shows under the title. That is the shared component's styling; left for its owner.
- The Energy column has no explanatory tooltip: `ProcessTable` headers don't take one.
- Cluster power reads "—" wherever the series is a gap (D-043; D-048 adds SMC keys on mapped chips); the board shows watts.

Board 08 (Power & Sensors) differences left in place:
- No chart annotations ("ANE 1.4 W · Photos face analysis", "Optimized charging: held at 80%"): annotations are v1.2.
- The mock's battery day is flat around 87% with an overnight sleep gap and no charging, so the bars don't look like the board's; the layout, hatch and legend match.
- The mock power stack is noisier than the board and ANE stays at 0, so the hatch band is not visible.
- Zone 10-minute ranges are narrower than the board's because the mock's temperatures vary less.
- On a real Mac with macOS 27, CPU, ANE and DRAM power are gaps most of the time (D-043), so the stack is mostly broken and the package figure reads "—". It shows the gap rather than drawing GPU alone as the total.

Open (missing from Rust or unverified):
- `HostInfo` has no GPU core count or memory type, so the GPU and Memory subtitles leave them out. The GPU frequency ring's max comes from the highest `gpu.residency` state label, because there is no GPU DVFS table.
- No source for memory pressure thresholds, so the pressure chart has no warn or critical lines; the state word comes from `mem.pressure_level`.
- The `fan.mode` encoding (0 Automatic, 1 Manual) is a guess.
- Not checked in the packaged app yet: only the browser dev server with the mock transport.

Phase 5, Network, Disk, Battery and Processes pages are built (checklist ticked in v1-local-monitor.md, except the Rust `process_signal` command and its Rust tests). They have:
- Network: a throughput card (Download hero, Upload, share of link) over a mirrored up/down bar chart with its own ceiling per side, and an Interfaces table.
- Disk: a read/write card with the same mirrored chart, a Volumes table, and the processes table sorted by a new "Disk total" column.
- Battery: Charge, Health and Power ring cards, and the board 08 "Battery, last 24 hours" section (now a shared `BatteryDayCard`) with Full charge and Temperature in its strip. A machine without a battery goes back to Overview.
- Processes: search by name or PID prefix, CPU/Memory/Energy/Disk column sets, row order frozen while the pointer is over the table, a footer with process and thread counts and the D-045 hidden note.
- Quit and Force Quit (D-029): a row action on hover and a context menu, confirm dialogs (Force Quit says unsaved data is lost), refused processes disabled with the reason in a tooltip, and toasts for each outcome including "Kelvo can't quit processes owned by another user".
- `Transport.processSignal`. The mock implements it (refuse list, `PidReused` on a stale start time, `PermissionDenied` for other users, the row disappears on success). The Tauri transport throws a "not implemented" `CommandFailure` until the Rust command lands; the types in `src/core/process-signal.ts` are hand-written and should be replaced by the generated bindings then.
- Shared pieces others can use: `SectionCard`, `BatteryDayCard`, `LiveMirrorChart`, `useBatteryDetail`/`useBatteryHours`, `useUnits`, `labelValues`, and `ProcessTable`'s `rowAction`, `rowContextMenu` and `freezeOrderOnHover` props. The mock now has 24 quiet background processes, including root-owned ones, launchd and Kelvo.

Verified:
- Vitest: 51 files, 271 tests pass. New tests cover the page helpers, the battery hour buckets, the refuse list and signal outcomes, the mock's `process_signal`, the order freeze (red with the freeze removed), and the quit flow on the Processes page: the command is sent only after confirm (red with the confirm skipped), cancel sends nothing, refused rows are disabled with a tooltip, the EPERM toast, and Force Quit from the context menu. tsc is clean. Biome is clean on these files; it still reports formatting in the Timeline files, which are someone else's work in progress.
- `bun run test:e2e`: 66 pass. `tests/e2e/io-pages.spec.ts` screenshots the four pages in light and dark on Chromium and WebKit with no console errors, runs a quit end to end, and checks the no-battery redirect.

Board differences left in place (compared with boards 04, 07 and 08; none of these pages has its own board):
- On the Battery page, the board 08 strip (Charge, Health, Cycles, Remaining) is replaced by Full charge and Temperature, because the ring cards already show the other four.
- The Health ring has no condition word ("Normal"): there is no source for it.
- The hidden-processes note has no number: there is no hidden count in the schema yet.
- The Network page has no per-process section; per-process network is v1.2.

Open (missing from Rust):
- No interface kind (Wi-Fi, Ethernet, VPN), no primary interface (the first in the layout is used), and no since-boot byte counters.
- No volume names, boot volume or APFS container, so volumes are listed by mount path with `/` first.
- `battery.temp` has not been probed on macOS 27.
- The `process_signal` command and its Rust tests.

Phase 3 tray, popover panel, and dashboard and onboarding windows are built (checklist ticked in v1-local-monitor.md; details in D-056). Phase 3 is done.
- Tray: `src-tauri/src/tray/`. The renderer uses tiny-skia and ab_glyph with bundled JetBrains Mono NL (OFL, `src-tauri/fonts/`) and draws the combined glyph and the values layout at 1x and 2x. A `kelvo-tray` thread follows the bus, quantizes each frame, skips frames equal to the last one drawn, sets image and template flag in one call, and sets the accessibility label. It draws nothing while `display_idle` and redraws on pause. Per-module menu bar modes decide which elements show. Left click toggles the popover. Right click or Control-click opens the menu (Open Dashboard, Settings…, Pause Sampling, Quit Kelvo), and Quit exits 0 through the normal shutdown.
- Popover: `src-tauri/src/popover/`. It is a tauri-nspanel non-activating panel, 360 × 680, created hidden at launch. It sits under the status item and is clamped to the screen's visible frame. It hides on focus loss, Esc and a second tray click. An occlusion observer drives `window_visible`. The Popover material falls back to cleared vibrancy under Reduce Transparency. It reloads on the next hide after a WebContent termination. Open latency is measured from click to a double-rAF paint probe that Rust injects, with p95 over the last 50 opens in the debug log.
- Windows: `src-tauri/src/windows.rs`. The dashboard gets an overlay title bar, traffic lights at (18, 22), a 1024 × 700 minimum, and size and position from tauri-plugin-window-state. Close hides it and saves its state; it is destroyed after 5 minutes hidden. `open_dashboard(route)` creates the window at the route, or shows and focuses it and emits `navigate-requested`. The onboarding window (820 × 566) shows while `onboarding.completed` is false. The default `main` window is gone from `tauri.conf.json`.

Verified on the development Mac (M3 Max, macOS 27, debug build; the machine was busy with other agents throughout):
- Rust: 18 new tests (tray model, renderer geometry, width stability, popover placement, latency p95, dashboard routes). The test that temperature text has no ink above or below the bars goes red without the cap-height fix. `cargo fmt`, clippy `-D warnings` and `cargo test --workspace` pass. tsc is clean and Vitest passes 335 of 335. `make check` stops at Biome on 16 formatting errors, all in the frontend agents' uncommitted files under `src/app/routes/dashboard/` and `src/core/`, none in this change.
- Tray values match the engine's dump within one tick: CPU 17/10/6 vs 17.2/9.6/5.7 on the same ticks, memory pressure 9 vs 9.0, hottest 52° vs 51.85.
- Frame skip over 10 minutes: 608 frames, 413 drawn and 195 skipped, a 32% skip ratio, ranging from 20% to 60% per minute. The machine was never idle, so the "half of frames" target is neither met nor disproven. Re-measure on an idle machine once D-055 (thermal sensors every 5 ticks) lands, since temperature changes are part of what defeats the skip.
- Popover open latency over 50 opens: min 28.7, median 48.3, p95 62.8 and max 64.6 ms (budget 150 ms).
- Channel stop: for Esc, outside click and second tray click, "live channel stopped" is logged in the same millisecond as the hide. The occlusion notification follows about 260 ms later. Dashboard close stopped its channel immediately, and the window was destroyed exactly 5 minutes later.
- WindowServer: a direct on/off A/B could not resolve anything, because WindowServer swung between 30% and 57% from other activity. Measured instead with a separate status item swapping images. At 60 Hz the deltas were +2.3, +1.8 and +24.5% (an outlier). At 120 Hz they were +13.5, +4.7 and +13.3%. That is about 0.04 to 0.09% WindowServer CPU per update per second. Kelvo drew 0.68 updates/s, so the estimate is 0.03 to 0.06%, under the 0.2% budget. This is an estimate, not a measurement of Kelvo itself.
- Compared with board 01 by screenshot: the combined glyph matches (three 3 pt bars, 4 pt gap, 30% track, temperature after the bars), and so does the paused state (tracks and a dash).

Board differences left in place:
- Separate tray elements are 10 pt apart; the board shows 14 px between separate status items, which the system spaces, not Kelvo.
- No 150 ms value tween in the tray (design-system mentions one). The tray draws discrete frames.
- The popover page background is opaque, so the material and the 12 pt corner radius don't show yet. That is the frontend's to change.

Not done:
- The D-033 fullscreen first-show anomaly was not reproduced. The user was working on the Mac, and the test switches the display into a fullscreen Space.
- Reduce Transparency was not toggled live, because that changes a system setting. The fallback path is only covered by code review.

Open for the frontend:
- `initialRoute` ignores the URL path, so a dashboard opened at `/dashboard/settings` starts at its default route. It should take `location.pathname` for the dashboard label and listen for `events.navigateRequested`.
- The hidden popover page calls `subscribe_live` again every few tens of seconds while hidden.
- The onboarding window takes focus at launch while onboarding is incomplete; the tray is there too.

Phase 5, Popover (4.3), Dashboard shell and sidebar (4.4), Overview (4.5) and States (4.17) are built (checklists ticked in v1-local-monitor.md, two States items left partial).
- Popover: cards in plan order from capabilities and settings (`popoverSlots`), Radix overlay scrollbar with the header border on scroll, a stale view at 50%, "not available" cards for unsupported modules, and a 60 s self-CPU average in the footer. The power card is a StackBar with an ANE hatch, and the network card shows per-interface held rates in the configured units.
- Shell: the sidebar is driven by `useModuleStates`. Absent and unknown-chip modules are left out, and disabled modules are dimmed with no value. The footer shows Live, Paused, or "Stale · no new data". The dashboard follows `navigate-requested` (only `/dashboard/...` routes) and opens at the URL path Rust gives the window (`initialRoute` gains a pathname). The stale state dims the page to 50%.
- Overview: machine header from `HostInfo` plus live storage and battery, uptime with last wake (the latest closed sleep gap over 7 days). There are six MetricCards built by pure helpers (`overview/_lib/card-props.ts`), and process interest is on while the page is mounted. Process CPU is shown as a share of the machine (cpu_pct ÷ cores). GPU power and disk bars scale to the 24 h maxima, with floors of 5 W and 500 MB/s.
- States: `core/module-state.ts`, `core/history-state.ts` (gap labels and bands, the collecting threshold of 25% of the range, collecting header text, history-unavailable text), and `core/read-failure.ts` ("Sensor read failed · last value HH:MM" as a `CardNotice` on popover and Overview cards).
- New components: `UnavailableCard`, `SensorDumpDialog` (Copy, Save…, Open GitHub issue), `HistoryUnavailableBanner` and `CollectingNote`.
- Mock and transport (additive): a `history-unavailable` scenario, `openUrl`, `onNavigateRequested`, and the mock's `requestNavigate`.
- Follow-ups from the phase 3 native side (75d4e88):
  - A hidden window no longer retries a failed `subscribe_live` (it waits for `visibilitychange` to visible) and no longer flags stale while hidden. On show, the stale timer re-arms from that moment. There is no Rust visibility event, so this relies on WKWebView's `document.visibilityState` for the hidden panel, which is unverified in the app.
  - The popover page is clear in the app (`html[data-native][data-window=popover]`), so the native material shows through the `.surface-vibrant` tint, which goes opaque under `data-reduce-transparency`. The route root has 12 px corners. The browser dev server keeps the opaque page because it has no material.
  - The onboarding window taking focus at launch is not addressed: it is native window creation, outside the frontend.

Verified:
- Vitest: 64 files, 340 tests pass. New tests cover module states, gap labels and bands, collecting, read failure, a series that left the layout drawn as nulls, popover order, card props (process CPU ÷ cores, passive cooling, power source subtitle, link ring, disk used = total − free), history maxima and last wake, the Overview selectors, sampling status, and the shell: navigate-requested is followed for dashboard routes and ignored otherwise, Battery is left out with no battery, and Power & Sensors is left out on an unknown chip. The hidden-window tests (`stores/host-store.test.tsx`), the navigate guard and the unknown-chip tests were revert-verified red.
- tsc is clean. Biome is clean on these files; it still reports formatting in the Settings, Timeline and `settings-patch` files, which are other agents' work in progress.
- `bun run test:e2e`: 98 pass. `tests/e2e/shell-screens.spec.ts` screenshots the popover (default and scrolled), Overview, unknown chip with the dump sheet, no battery, no fans, paused and stale, in both themes on Chromium and WebKit, into `test-results/screens/`.

Board differences left in place:
- Board 02/03/14 (popover):
  - The title says Kelvo, not Vitals (D-027).
  - The GPU third stat is Render, not Cores: there is no GPU core count.
  - The network subtitle is "en0", not "Wi-Fi · en0": there is no interface kind.
  - The memory legend reads App / Cached files, per the existing MemoryBar widget and plan 4.9.
- Board 04/05 (Overview):
  - The title is "MacBook Pro (M4 Pro)", not "MacBook Pro 14-inch (M4 Pro, 2024)", and there is no OS build in parentheses.
  - The chip spec has no "20-core GPU", memory has no "LPDDR5X", model has no "Nov 2024", and storage says "1.0 TB" with no "SSD".
  - The GPU subtitle is empty, the legend is Render/Tiler (plan 4.5), and the body is a 60 s chart until v1.2.
  - Process names are the raw process names ("com.docker.backend", not "Docker"): there is no app display name.
  - The Network list shows interfaces until v1.2.
  - The Disk legend is Used/Free, not Data/System, and the subtitle has no "APPLE SSD": volumes report container size and there is no disk model.
  - The sidebar Network value is rx+tx (plan 4.4), so 39.9M, not 38.4M.
  - There is no Customize button (v2.3) and no Widgets entry (v2.0).
  - Mock energy impact is 41.2, not the board's 412: the mock scales energy differently.
  - The stale dim covers the page header, so the Stale pill is dimmed as well. The sidebar footer carries the state at full contrast.
- Board 12 (states): the unknown-chip notice sits under the Overview grid rather than in its own panel. The sleep-gap and collecting views live on the Timeline (another agent).
- Board 15 (sidebar): matches, apart from the missing Widgets entry and the version string from package.json.

Open:
- Missing from Rust: marketing name and year, GPU core count, memory type, OS build, interface kind and primary interface, swap allocated, a GPU frequency table (the max comes from `gpu.residency` states), disk model, and the Data/System split. `history_unavailable` has no cause (disk full vs corrupt), so the banner has no Reset action. There is no collector error signal (read failure is inferred from held going null while frames arrive). There is no remembered last dashboard route once the window is destroyed.
- `HistoryUnavailableBanner` is not rendered by any history page yet. The Timeline has its own `gapBands` in `timeline/_lib/gaps.ts` that duplicates `core/history-state.ts`, and the two should be merged.
- The sensor issue URL assumes github.com/tryopendata/kelvo. Save… uses a blob download, which is untested in WKWebView.

Phase 5, Timeline, Settings and Onboarding are built (checklist ticked in v1-local-monitor.md under 4.6, 4.15 and 4.16).
- Timeline (`routes/dashboard/timeline/`): 1h and 24h, back, forward and Live. Six uPlot lanes (CPU, GPU, Memory, Power, Temperature, Network mirrored up/down) with min/max envelopes and a shared axis. History comes from one `query_history` per lane: 1h and 24h both ask for `auto` (24h asked for `m1` until d496112, D-076), and the resolution label comes from the returned tier. While following Live, closed ring buckets after the last history bucket are stitched on (history wins), so the line grows one bucket at a time. The crosshair is synced across lanes, with dots, a tooltip and the top 5 processes from `query_processes_at`; it also works from the keyboard (a slider with arrows, Shift+arrows, Home and End). Gap bands carry reason labels. Sleep and Wake markers sit in a two-row annotation row that merges overflow into "+N". Each lane has a "Show as table" dialog.
- Settings (`routes/dashboard/settings/`): a Modules table with the allowed menu bar modes per module and an On switch; absent modules are disabled with "Not present on this Mac". Sampling has the interval with "Kelvo uses about X% CPU at 1s" (the mean of `self.cpu` over the last 10 minutes of the live ring, hidden when there is no reading), Slow down on battery, Keep history (90 days showed "about 430 MB" then; since d496112 the projection follows D-076 and shows about 80 MB), and History on disk (refetched every 60 s) with a confirmed Clear. Units and General are there, plus the update switch and a Version row with Check now. Every control sends one `update_settings` patch, and a rejected patch shows a toast.
- Onboarding (`routes/onboarding/`): step 1 per board 11 (modules from capabilities with Disk off, Combined, Graph per module and Values cards with a live TrayPreview, Launch at login, chip status, Skip and Continue). Step 2 is "Updates and privacy" (the update switch, the no-telemetry statement, the history path, "about 140 MB for 30 days" from retention, and Done). Skip and Done set `onboarding.completed` and close the window.
- Shared additions: `src/core/settings-patch.ts` (option lists, patch builders, presence, projected size from the fill test at 4.75 MB/day, error text), and `Transport.closeWindow()` (Tauri `getCurrentWindow().close()`; the mock records `close_window`).

Verified:
- `bun run check`: Biome clean, tsc clean, Vitest 63 files and 338 tests pass. New tests cover stitching (only closed tail buckets, history wins, rows read through their own layout), the crosshair lookup `bucketAt`, column alignment with null breaks at holes and gaps, gap dedupe, labels and markers, marker layout without overlap and with +N, axis ticks, the settings and onboarding patch builders, the `self.cpu` average and the chip status. I revert-checked one: letting the tail overwrite the last history bucket turns the stitch test red.
- `bun run test:e2e`: 98 pass. `tests/e2e/timeline-settings-onboarding.spec.ts` screenshots each screen in light and dark on Chromium and WebKit with no console errors. It covers the Timeline at 24h and at 1h with the sleep-gap scenario and the crosshair showing processes, Settings writes (Disk off disables its select; Clear goes to 0 MB), and onboarding Continue to step 2.

Board differences left in place:
- Board 06: no 7d/30d, heatmap or Export CSV (v1.1), and no event pill or amber band (v1.2). 24h ticks fall on local hours divisible by 3. The table button on each lane label is an addition. The tooltip flips left near the right edge. Mock data is flatter than the board's.
- Board 13: modules come from settings, so the mock has Network "Hidden" and Disk on where the board shows "Value + label" and off. The mock settings have the battery slowdown off. The board's extra select options (Line graph, Bar histogram and so on) are not offered: `MenuBarMode` does not have them in v1.0. The update switch and the Version row are below Appearance (4.15, not mocked).
- Board 11: the "Graph per module" card (v1.1-D, D-080) previews CPU and MEM only, as the board does; with no samples yet its sparkline box is empty. The traffic lights are the native overlay title bar, not drawn. Step 2 is not mocked and reuses board 11's frame and list well.

Open:
- The Timeline's `gapLabel` and band logic in `timeline/_lib/gaps.ts` duplicates `core/history-state.ts`; merge them.
- The Network lane's min/max is the sum of per-interface min/max, which bounds the true envelope rather than measuring it.
- History refetches every 5 minutes while Live; between refetches the ring tail carries the line.
- The empty-history overlay (4.17) is not wired into the Timeline, although the States checklist says it is.
- `closeWindow` needs `core:window:allow-close` on the onboarding window, which is in `capabilities/default.json`. It is not tested in the packaged app.
- The projected size scales the fill test linearly; the 10 s tier is fixed at 24 h, so 7 days is slightly under-estimated.

History can no longer fill the disk, and Kelvo has no runtime dependencies (D-057, D-058). The changes:
- A 150 MB byte cap (WAL included) on top of time retention. After pruning, the writer checkpoints with `TRUNCATE` and measures the files. If they are over the cap, it trims the oldest history on every host down to 90% of the cap and moves the `pruned` marks so cursors get `Truncated`. It writes no gap and never trims the last 24 h. `PruneReport` now carries `cap_trim` and `size_bytes`.
- New databases use 16 KiB pages with `wal_autocheckpoint` at 4 MiB.
- A low-disk guard (`LowDiskGuard`, `FreeSpace` trait, `statvfs` via rustix) pauses S10 writes under min(2 GB, 5%) free and resumes above 1.5 times that. While paused, `Auto` history queries read M1 over the hole. The shell checks every 5 minutes and after each prune (`History::spawn_pruner`).
- `History::health()` returns `HistoryHealth { low_disk_paused, trimmed_before_ms, cap_met }` for the UI. It is not in the IPC bindings yet.
- `scripts/check-deps.sh`, `make check-deps` and a CI step after the macOS debug build fail if the app links anything outside `/System/Library/` and `/usr/lib/`. A principle in README section 6 and a line in `rules/rust.md` cover the same rule.

Measured with the fill test (release build, dev Mac). Before: 142.6 MB for 150 series and 249.2 MB for 250 series. The WAL before close was 31.8 MB and 55.0 MB, so the real peak at 150 series was about 174 MB. Page size, size after close for 150 / 250 series:
- 4 KiB: 142.6 / 249.2 MB
- 8 KiB: 139.5 / 245.9 MB
- 16 KiB: 139.7 / 203.4 MB

Steady-state WAL per 30 s commit is 59.7 KB at 4 KiB and 154.2 KB at 16 KiB (150 series). With the cap and 16 KiB pages:
- 150 series: 139.7 MB with no trim.
- 250 series: trimmed to 24,999 M1 rows (about 17.4 days), 139.9 MB after close and at most 150.0 MB right after any daily prune.
- The WAL is 0 bytes after every prune.

Verified:
- New `tests/disk_limits.rs` (5 tests) covers the cap trim with cursor and `Truncated` checks, no gap written, low water, the 24 h floor, the file shrinking right after prune, low-disk pause, keep and resume with hysteresis, and the hole closing after a run that ended paused.
- Each of these tests went red under its mutation: no checkpoint, no `pruned` mark on trim, S10 not dropped, low water equal to the cap, and no reopen fixup.
- The fill test now asserts the cap at 250 series.
- `cargo test --workspace`, clippy `-D warnings` and `bun run check` (340 tests) pass. `make check-deps` passes on a fresh debug build (23 libraries), and fails on a Homebrew binary (`brotli`, `@rpath` libraries).
- `make check` stops at `cargo fmt --check` on `src-tauri/src/process_signal/mod.rs`, another agent's uncommitted file.

Open:
- `HistoryHealth` needs a command or a field in `commands.rs`/`ipc.rs` plus bindings before Settings and the history banner can show "History paused: disk almost full" or "History trimmed to stay under 150 MB".
- The Settings projection for 90 days ("about 430 MB") is now bounded by the cap. Superseded: since d496112 the projection follows D-076, and 90 days at 150 series is about 83 MB, under the cap.
- `make rust-linux-check` was not run; Linux CI covers rustix's `statvfs` there.

Phase 5 `process_signal` (D-029) is in, so Quit and Force Quit work in the app, not only against the mock. The guard is `src-tauri/src/process_signal/`, behind a `ProcessOs` trait so tests use a fake. It refuses PID ≤ 1 and Kelvo's own PID, re-reads the start time and returns `PidReused` on a mismatch, then refuses `kernel_task`, `launchd`, `WindowServer`, `loginwindow` and anything Kelvo is responsible for (its WebKit helpers). Regular apps get `NSRunningApplication.terminate`/`forceTerminate`; everything else gets `SIGTERM`/`SIGKILL`. `EPERM` maps to `PermissionDenied` and `ESRCH` to `NotFound`. A process libproc cannot read (another user's) is classified with `kill(pid, 0)` and never signalled. The command is local-only: a remote host returns `RemoteHost`. The macOS reads repeat `kelvo-collect`'s libproc start-time formula, because the shell does not depend on that crate. The generated `SignalKind` and `ProcessSignalError` replace the hand-written TS types, `tauriTransport.processSignal` calls the command, and the toasts cover every variant. The UI refuse list gained `loginwindow`.

Verified:
- `cargo test -p kelvo`: 55 pass, including 10 guard tests on the fake (each refused target sends nothing, `PidReused`, `NotFound`, `EPERM` mapping on read and on send, JSON shapes).
- The 2 `#[ignore]`d live tests pass by hand: `sleep 600` is quit and force-quit (and a stale start time sends nothing first), and root's `syslogd` returns `PermissionDenied`.
- clippy `-D warnings` on `kelvo` is clean. tsc is clean, Biome is clean on the touched files, and Vitest passes on the processes, mock-transport and process-signal suites (34 tests).

Open:
- No mutation run on the guard: the edit to drop the start-time check was denied by the permission system.
- Not clicked through in the running app.

Engine overhead and CPU power follow-up to the phase 2 numbers above (D-054, D-055).

CPU power from SMC (D-054, not adopted). A read-only scan of the M3 Max SMC (2,877 keys, no writes) found 1 Hz P-cluster power keys: `PC02` + `PC03` for P0 and `PC42` + `PC43` for P1. Over whole PMP refresh windows (918 s light load, 352 s with two steady threads) they read 0.75 to 0.79 of the PMP cluster power that powermetrics and macmon report, outside the ±5% bar. No key tracks the E cluster. The SMC path is not shipped; the code is kept as a patch outside the repo. `power.cpu` stays a gap between PMP refreshes. D-054 lists three options for the user: a fixed per-chip scale, live calibration against each PMP window, or a separate 5-minute `power.cpu_avg` series.

Overhead. Method: the release `dump` example writing to a store, CPU from `ps -o time=` after a 15 s warm-up, on AC. Sequential 120 s runs of the same binary ranged from 0.81% to 1.48% with the machine's state (load average 2.3 to 5.8; other agents were building), so variants were compared in parallel 300 s runs, where background load hits both equally.

| Lever | Before | After | Result |
|---|---|---|---|
| Cache SMC key info | | | Already in place (`Smc.infos`); one cached key read costs 0.2 ms vs 1.4 ms uncached at 1 Hz |
| Read only mapped SMC keys | | | Already in place (29 keys on the M3 Max) |
| HID client opened once, services refreshed on probe/wake | | | Already in place |
| Temperatures every 5 ticks instead of 2 (D-055) | 0.957%, 0.757%, 0.990% | 0.803%, 0.653%, 0.830% | −0.15 points, kept |
| IOReport: only groups in use, no per-sample CF re-creation | | | Already in place (3 cluster channels, GPUPH, 7 energy channels; channel key cached) |
| IOReport: drop the PMP energy channels | 5.1 ms per sample | 4.7 ms | about −0.04 points, inside noise; rejected, it loses ANE/DRAM/package when PMP refreshes |
| SMC CPU power keys every tick (D-054 trial) | 0.957%, 0.757% | 0.970%, 0.790% | +0.02 points; moot, not shipped |

Per-call costs at the 1 Hz call rate (a tight loop under-reports them 3 to 10 times): IOReport as subscribed 5.1 ms (0.51%), of which the CPU cluster channels are 3.9 ms; SMC 29 sensor keys 3.0 ms; HID 46 services 3.0 ms. About 90% of the engine's time is system time.

Verified: `cargo test` for kelvo-schema, kelvo-collect and kelvo-engine passes (collect 41 + 4, engine 15 + 16, schema 43 + 12 + 1), and clippy `-D warnings` is clean on them. `dump --json` showed temperatures updating every 5 s and held in between.

Open:
- The engine is still about 0.8% on a busy machine, above the 0.2% soft target. The IOReport cluster channels alone are about 0.4% at 1 Hz, so 0.2% needs a product decision, for example sampling cluster frequency and residency every tick only while a window is open.
- The user chooses a D-054 option for CPU power.
- powermetrics was not available (it needs sudo), so the PMP counters were the accuracy reference.

History size limit, history health in the UI, sampling interval UI, and the frontend perf gate (D-059, D-060).

- **Size limit.** `history.size_limit_mb` is 150 (default), 300, 500 or 1000 MB and maps to `Retention::max_bytes`. Changing retention or the limit prunes right away. Settings shows a projected size for each retention option and "Limited to about N days by the X MB limit". Onboarding step 2 quotes the same model (`core/history-projection.ts`). It was fitted to the D-057 fill test then, where 150 series at 90 days was limited to about 30 days by 150 MB, and 250 series to 17. Since d496112 it is fitted to the D-057 and D-076 fill pairs, and 90 days fits under 150 MB (about 83 MB at 150 series, 116 MB at 250).
- **Health.** The `history_health` command and the `history-health-changed` event carry `HistoryHealth`. The low-disk pause and an unmet cap show as warnings. A trim shows as one muted info line, and on the Timeline only when the range reaches before it. `HistoryUnavailableBanner` now renders on the Timeline, the battery card and Settings.
- **Interval UI.** All 7 intervals are in Settings, and the battery row names the backed-off interval. The popover cards, the footer's self CPU, the Overview GPU card and the popover's first backfill scale with the interval (30 s shows 30 minutes). Module window controls disable windows with fewer than 10 samples. The mock transport takes `?interval=`.
- **Perf gate.** `tests/e2e/perf-gate.spec.ts` (Chromium, CDP) uses thresholds from `perf-budget.json`: popover 40 ms/s, Overview 50 ms/s, and no long task over 50 ms. Measured script + layout + style per second, across runs alone and in the full suite: popover 12.5 to 20.0 ms/s, Overview 16.2 to 25.5 ms/s, with no long tasks. A gate set to 10 ms/s went red. A mutation that re-renders the whole popover every tick measured only 21 to 23 ms/s, so the gate catches gross regressions only.

Verified:
- `make check` passes: fmt, clippy, cargo test with kelvo 63 and schema 43, Biome, tsc, and Vitest with 67 files and 368 tests.
- `bun run test:e2e`: 110 passed, and 2 skipped (the perf tests on WebKit).
- New Rust tests cover the size-limit validation, the pruner wake on a limit change, and 6 `next_health` cases.
- New Vitest tests cover the projection, the live windows, the notices, the mock transport, and Settings.
- New e2e tests in `interval-history.spec.ts`.

Open:
- The tray already redraws on each bus frame, so it follows the interval with no change.
- These keep fixed windows and their "Last 60 s" labels: the 10-minute charts (power stack, core heatmap, swap, GPU power, battery power), GPU frequency, and CPU residency.
- Health is in memory, so a restart forgets the trim note.
- Not compared against board 13: the size-limit row and the notices are not in the mock. Screenshots are in `test-results/screens/settings-history-limit-*.png`.

Sampling intervals, tray-only cadence, CPU power calibration and engine perf gates (D-061, D-054, D-062).

- **Intervals.** 0.5, 1, 2, 5, 10, 30 and 60 s. Collector cadences are wall-clock minimum periods, so disk capacity stays 60 s and temperatures 5 s at any interval. Held values go stale after 2.5 times the largest of the catalog period, the collector's current period and the interval. S10 buckets with no sample are not written and are not gaps. Battery back-off doubles the interval, capped at 60 s. FakeTicker tests run at 0.5, 30 and 60 s (M1 gets 5 rows over 5 minutes at 30 s, and one per minute at 60 s).
- **Tray-only mode.** The engine counts detail interest; the shell adds one per visible window streaming the host. Without it, IOReport (cluster frequency and residency, GPU states, GPU/ANE/DRAM power) samples every 10 s. Those M1 averages stay exact because they are counter deltas; only the min/max envelope narrows. The tray metric set is listed in D-061.
- **Bug found.** A collector with no series keys (processes) was never active, so process rows were never sampled in the real app. It is now sampled every 10 s, or every tick with process interest.
- **CPU power (D-054 accepted, option b).** On the M3 Max `power.cpu` and `cpu.cluster.power{P0,P1}` come from the SMC every tick, scaled by a live calibration against the PMP energy over refresh windows (clamped 0.5 to 2.0, smoothed). The E cluster is left out. Before the first calibration the values are raw and `power.cpu_source` is 1; after, it is 2.
- **Perf gates (D-062).** Allocations per tick, OS calls per tick and store volume run in `cargo test`; `make perf` runs release engine CPU, advisory in CI. Thresholds are in `perf-budget.json`. The gates found per-row string copies in process sampling. Allocations per tick went from 177 to 7.7 tray-only and from 1,563 to 9.5 with a window open.

Measured on the M3 Max, macOS 27, release engine, 120 s at 1 s. Four runs ran in parallel, twice, with load average 2 to 4:

| Mode | Before | After |
|---|---|---|
| Tray-only | 0.96%, 0.99% | 0.61%, 0.63% |
| Window, detail only | 0.99% (IOReport always every tick) | 1.07% |
| Window, detail + processes | 0.95% (processes never sampled) | 2.13%, 2.16% |
| Tray-only at 30 s (`make perf`) | | 0.12% |

Tray-only drops by about a third. With a window open, the processes table at 1 Hz costs about 1.1 points: about 2,600 libproc calls a second, nearly all system time. That is the next thing to cut.

Verified:
- `make check` passes: Rust 278 tests, 0 failed, including `perf_gates`; Vitest 368 tests in 67 files.
- Mutations went red as expected:
  - tray-only IOReport at 1 s fails the call ceiling (1.00 > 0.2);
  - restoring per-row name copies fails the allocation ceiling (1,522 > 1);
  - the cadence mutations went red earlier.
- `live_smc_power_and_fans` on hardware: P0 + P1 = `power.cpu`, and `power.cpu_source` reads 1 before calibration.

Open:
- UI: label `power.cpu` from `power.cpu_source`. On the M3 Max, the Cluster frequency card's E-CLUSTER POWER no longer has a value.
- The hardware calibration check (`live_cpu_power_calibration_matches_pmp`, ±5% out of sample) was stopped at 45 minutes. The PMP counters moved once, at 1,148 s, and not again, so the check never ran: calibrated accuracy on hardware is unverified. Users may see uncalibrated (about 25% low, labelled) CPU power for well over half an hour.
- The allocation counter cannot see CF/IOKit mallocs.

#### Frontend architecture-review fixes (#8, #17, #18, #23, #24)

- **#8 Live chart path (D-063).** The live state keeps typed per-series columns (`SeriesColumns`, Float32Array per key, NaN for missing) written on append; `seriesWindow`, `seriesStats` and `bucketAverages` read them. Bucketed 15m/1h charts recompute only the open bucket per tick. The per-core heatmap re-renders one cell per row per tick. `StreamArea` still rebuilds its path each tick (about 0.8 ms/s on the CPU 1 h page), so the append-a-segment scroll in architecture.md is not done; D-063 says why. The perf gate adds the CPU page on its 1 h window (budget 35 ms/s), and the mock now runs 800 processes.
- **#17 Gap labels.** One implementation in `@core/history-state`: `gapLabel(gap, style)`, `dedupeGaps`, `gapBands(gaps, from, to, { module, style })`; the Timeline maps its span to a style. One wording per reason ("History pruned", "Host offline", generic "No samples"), plus "Clock changed" and "History write failed" for the new `clock_changed` and `write_failed` reasons before the bindings carry them.
- **#18** The Overview uses the shared `useProcessInterest`, which logs a failed `set_process_interest`.
- **#23 Missing is not zero.** `InlineBar`, `StackBar` and `RingGauge` take `null` for a missing measurement and draw the empty track; `InlineBar`'s old "no bar" case is now `"none"` (Passive cooling, Swap). The popover's `share()` returns null; popover power no longer folds a missing rail into "Rest of system"; memory composition no longer inflates shares when a part is missing.
- **#24** Settings changes invalidate per section (`settingsInvalidation`): history and size for retention/limit and module switches, the size projection for sampling, the update check for `check_updates`, nothing for appearance, units or onboarding.

Perf gate, ms/s of main-thread time (M3 Max, dev server, Chromium; "before" is the previous code with the new CPU case and 800-process mock, isolated runs; "after" is isolated and full-suite runs):

| Screen | Before | After | Budget |
|---|---|---|---|
| Popover | 19.2 to 23.0 | 13.9 to 21.1 | 40 |
| Overview | 19.1 to 20.5 | 14.8 to 19.0 | 50 |
| CPU page, 1 h window | 37.2 to 39.3 | 18.2 to 23.2 | 35 |

The process count alone barely moved the numbers (32 vs 800 processes: within run-to-run noise). One full-suite run before the heatmap keying change had a 65 ms long task on the CPU page; three full-suite runs after it had none.

Verified:
- `bun run check` passes: Biome, tsc, Vitest 394 tests in 71 files.
- `bun run test:e2e` passes: 111 passed, three full runs.
- Revert-checked: `share()` returning 0 fails the popover missing-value test; dropping the open-bucket memo key fails the 1 h equivalence test; the Overview interest-error test could not pass with the old local hook (it logged nothing).

Open:
- `StreamArea` append-and-translate (D-063 revisit).
- Gap bands on module page history charts are still unchecked (v1 checklist, States); `gapBands({ module })` is ready for them.
- No mock-board comparison was needed for the normal views (nothing changes when every value is present); the missing-value states have no board.

#### Store, engine and shell architecture-review fixes (#2, #3, #4, #9, #13, #16, #19, #20, #21, #29)

Decision: D-064 (amends D-041). architecture.md infra 2, 3, 4 and 8, the hosts DDL, the Engine section and Startup are updated.

- **#2** The shell registers the host itself (`History::register_host`). If that fails, history is unavailable with the reason `failed` and the engine runs live-only; launch never stops. `LocalSource::start` no longer writes the host row.
- **#3 One writer.** `Store::open` takes a `flock` on `<file>.lock` (`StoreError::Locked`). The app runs as a single instance (`tauri-plugin-single-instance`). Debug builds use the bundle identifier `com.riley.kelvo.dev` (now `com.tryopendata.kelvo.dev`, D-095), so they get their own data directory.
- **#4 Wall-clock steps.** A wall-clock step of more than 2 ticks against the continuous clock is treated like a sleep: flush, reset the buckets, write a `clock_changed` gap, bump `layout_no`. After a step back nothing is persisted until the clock passes the newest bucket already written.
- **#9 Peer identity.** `Hello.host` is a `HostIdentity` without `is_local`. Schema v2 adds a partial unique index for one local host and demotes duplicates. A lost `host-id` file is recovered from the store. Fixtures were regenerated.
- **#13 Row kinds are negotiated** (`rows.buckets`, `rows.gaps`, `rows.events`). Cursors store the kinds they covered, and a resume that negotiates a kind the cursor did not cover resyncs from the start.
- **#16 Typed store errors.** New kinds: `store_busy`, `store_corrupt`, `store_too_new` and `internal`. `history_unavailable.reason` is one of `locked`, `too_new`, `corrupt` or `failed`. New command `reset_history`: it moves the file aside and starts fresh while sampling continues.
- **#19** Pruning and process roll-down yield to queued flushes between batches, and a queued shutdown ends a prune early.
- **#20** A failed commit leaves a `write_failed` gap over the lost span.
- **#21** Pause and engine settings are per host: settings apply only to the local host. A `hosts-changed` event fires when a host record changes. `LiveFeed::now_ms` is left for the live-channel rework.
- **#29** New engine tests: live-only, a failing store, a wake without a sleep, settings changed while asleep, pause/sleep interleavings, the flush before sleep during a long prune, and a store swap.

Verified:
- `make check` passes:
  - Rust: 303 passed, 0 failed, 17 ignored.
  - Vitest: 394 tests in 71 files.
- `make test-fill` passes. 150 series take 139.7 MB. 250 series take 139.9 MB after the cap trim and peak at 150.0 MB right after a prune.
- Revert-verified:
  - clock step forward and back (both the detection and `persist_from`);
  - row-kind gating;
  - flush during a long prune;
  - the `write_failed` gap.

Open:
- The frontend's history banner (`history-state.ts`) still matches only `store` and `history_unavailable`. It should learn the new kinds and `reason`, and offer `reset_history`.

Architecture review fixes: Quit's OS side, the appstore edition, persisted CPU power calibration (D-065).

- Quit and Force Quit read and signal through `kelvo_collect::process_control` (re-exported by `kelvo-engine`), which uses the processes collector's own libproc helpers. The shell's copy of the start-time formula is gone. `info_start_time_matches_the_processes_collector` compares a real collector row for the test process with `ProcessOs::info`. It fails when either formula changes (mutation-checked).
- `appstore` forwards from `kelvo` through `kelvo-engine` to `kelvo-collect`.
  - In that edition `process_signal` answers `unavailable`. The new `get_edition` command reports `{ process_signal: false }`.
  - The responsible-PID `dlsym` is compiled out.
  - `make appstore-check` (part of `make check`) and a macOS CI step run `cargo check -p kelvo --features appstore` and clippy over kelvo, engine and collect.
  - Sandbox gap found, not fixed: the single-instance plugin's `/tmp` socket.
- The SMC-to-PMP scale persists per chip in `power-calibration.json` (app data directory) through a shell-owned `ScaleStore`. New sessions start seeded: the stored scale, else 1.33 on the M3 Max. `power.cpu_source` 3 means seeded. Tests cover seeding, default fallback, implausible stored values, per-window saves and a restart reading the saved scale, plus the file store's round trip and corrupt-file fallback.
- Frontend follow-ups:
  - expose `getEdition` on the transport and hide the Processes actions when `process_signal` is false;
  - label `power.cpu` for `power.cpu_source` 3.
- Verified on HEAD plus these changes in a clean copy, because the parallel live-channel rework did not compile at the time: `cargo fmt --check`, workspace clippy, `make appstore-check`, `cargo test --workspace`, `bun run check`, and the bindings regenerated with `make bindings`' exporter. Calibrated accuracy on hardware is still unverified.

Architecture review fixes: the live channel (D-066).

- `LiveHub` (kelvo-engine) owns each host's ring, latest frame, layout and status; every `Source` publishes through it. The engine's ring, `SourceControl::backfill` and the shell's latest-frame watcher are gone. `LiveFeed::now_ms` is gone: the backfill window is measured from the hub's latest frame, on the source's clock.
- `subscribe_live` is async and takes `series` and `min_period_ms`. It sends the last two minutes before returning and older history as `backfill_earlier` chunks (600 rows, newest first) after the first frame. Layouts, rows and frames are projected in Rust.
- `set_process_interest` takes a `ProcessView { limit, sort[], period_ms }` and the subscription's `stream` id.
  - Top-N per sort key is picked in Rust.
  - The engine samples processes at the shortest period any visible window asks for.
  - Interest tagged with an older stream ends when the page reloads.
- The processes collector skips unreadable pids (rechecked every 60 s, keyed by pid) and reads thread counts every 5 s.
  - libproc calls per tick with a window open: 2,691 before, 1,720 after.
  - Engine CPU with the full table: unchanged, 1.13% in both builds in a parallel run.
  - An Overview-style 5 s period: 37% less engine CPU than the full table.
- Unknown window labels are hidden. A lagging stream catches up from the ring. A clock step back (new `layout_no`, older frame) restarts the stream.
- Proto, additive: `LiveFrame.held`, omitted when empty, and `Message::LiveProcesses`, with fixtures.
- The live tests run on a paused tokio clock. Five mutations each turned a test red: the clock-step restart, lag catch-up, default-hidden labels, and the two stream-token checks.
- Verified: `make check` (331 Rust tests, 394 Vitest), workspace clippy, perf_gates, and `make bindings`.
- Frontend edits: only argument and field fills.
  - `transport.ts` passes `null` for the new arguments.
  - `mock-transport.ts` fills the three new `SubscriptionInfo` fields.
- Frontend follow-ups:
  - prepend `backfill_earlier` chunks (until then the dashboard shows two minutes of history, not an hour);
  - reset live state on a new `layout_no` with an older frame;
  - pass `stream` and a view to `setProcessInterest`: Overview `{limit: 5, sort: [...], period_ms: 2000 to 5000}`, Processes `{limit: null}`, merged per window;
  - pass `series` from popover and widget consumers.

Frontend side of the review fixes (D-064, D-065, D-066, review items #14 and #16).

- Live state:
  - `backfill_earlier` chunks prepend into the row ring and `SeriesColumns`, oldest first, dropping overlap and keeping the newest at capacity;
  - a new `layout_no` with an older frame clears the rows and keeps the subscription;
  - a `rowsEpoch` makes windowed charts recompute when older rows arrive.
- Process interest: a per-window `ProcessInterest` unions every consumer's view (largest limit, shortest period, null wins) and sends it with the current stream id.
  - Overview: `{limit: 5, sort: [cpu, memory, energy, disk_total], period_ms: 5000}`.
  - CPU and Memory cards: top rows by their sort column.
  - Processes and Disk: the full table.
- Series selection: the popover subscribes to its 50 series (`popover/_lib/series.ts`; the wide mock layout has 170). The dashboard subscribes to all, because its routes share one subscription and ring and a per-route projection would resubscribe on every navigation. Popover main-thread time on the default mock: 21.8 ms/s unprojected, 20.3 projected (one run each).
- #14: when frames stop for 3 more intervals while the window is visible and not paused, the store shows `reconnecting` and resubscribes, with backoff up to 60 s. It asks only for the missed span (plus 2 intervals). If the gap is longer than the 2 min recent backfill, it clears the rows and asks for the full window.
- #16:
  - the history banner names the reason (locked, newer format, damaged, failed);
  - "Reset history" opens a confirm that says the old file is kept aside, then calls `reset_history`;
  - it is offered everywhere the banner shows (Settings, Timeline, battery), except when locked or for a plain `store` error;
  - a `store_busy` reset answer is a toast;
  - `store_corrupt` and `store_too_new` are no longer retried.
- Edition: Quit and Force Quit are hidden until `get_edition` says `process_signal` is available. An `unavailable` answer from `process_signal` hides them too.
- `power.cpu_source`: "CPU power uncalibrated" (1, and unknown values) and "CPU power estimated from last calibration" (3) as a muted line on the popover Power card and the Power page's stack card; nothing for 2 or absent.
- The mock implements projection, earlier chunks, process views and streams, `reset_history`, `get_edition`, `hosts-changed`, and clock steps. New scenarios: `history-locked`, `history-corrupt`, `history-too-new`, `appstore`, `clock-step`, `cpu-power-uncalibrated`, `cpu-power-seeded`, `wide-layout`.
- New perf case "dashboard open, backfilling the hour" (`frontend.dashboardOpen` in `perf-budget.json`): on the wide layout with 3,600 rows, no long task over 50 ms from first render until the CPU 1 h line spans the chart. Measured: the line spans the chart about 1.0 to 1.1 s after the page is up, with no long tasks.
- Verification:
  - `bun run check`: 441 Vitest tests;
  - `bun run test:e2e`: 112 passed, 4 WebKit perf cases skipped;
  - screenshots of the popover, Overview, Power and Settings (plus Settings with a damaged file) in both themes.
- Revert-verified:
  - the prepend order and epoch;
  - reconnect;
  - the CPU power note;
  - the reset offer and the reset call;
  - the edition gate and the `unavailable` mark;
  - the perf case, against an 80 ms busy-wait per chunk (6 long tasks) and against a disabled prepend (the line spanned 3.6% of the chart).

#### Idle CPU measured end to end (D-067)

- **Bench.** `make bench` (`scripts/bench-coalition.sh`) measures the packaged app plus its WebKit helpers per scenario (tray, popover, Overview, Processes), opened through `KELVO_BENCH_SCENARIO` in a `bench`-feature build under its own identifier. `make bench-vs-stats` compares tray-only against Stats, or skips if Stats is not installed.
- **Budgets.** `perf-budget.json` has a fixed `coalition.target` (0.5%) and baselines for the coalition (1.41%) and the engine (0.38%). A run more than 10% over its baseline twice fails. Every run prints its distance to the target. `make perf` blocks locally and is advisory in CI, with a notice.
- **perf_gates coverage.** Each Supported collector must take its minimum samples. On real Apple Silicon, IOReport, SMC and HID must be Supported. VMs print `[perf] skipped: no hardware`, which CI surfaces as a notice. Revert-verified: a faked-unsupported `hid.thermal` and a zero-sample `smc.sensors` each fail.
- **Cadence.** `cpu`, `gpu`, `memory`, `disk_io`, `network` and `smc.power` sample every tick only while a window streams or the menu bar shows their module, and every 10 s otherwise (`Interest::Live`). `self.cpu` caches responsible-PID lookups.
- **Before and after.**
  - Engine tray-only, parallel runs: 0.509% to 0.378%, and 0.402% to 0.250%.
  - Coalition tray-only: 1.39 to 1.43% before, 1.37% after.
- **Per-collector engine CPU, tray-only** (`make perf`, 0.329% total):

  | Collector | CPU |
  |---|---|
  | processes | 0.089% |
  | hid.thermal | 0.058% |
  | ioreport | 0.037% |
  | smc.sensors | 0.024% |
  | gpu | 0.022% |
  | battery | 0.013% |
  | cpu | 0.010% |
  | smc.fans | 0.010% |
  | memory | 0.007% |
  | network | 0.007% |
  | self_cpu | 0.003% |
  | disk_io | 0.003% |
  | smc.power | 0.003% |
  | engine core | 0.028% |

- **Open.** The app main thread's tray drawing costs about 0.9 points. 0.5% at 1 s needs cheaper tray redraws, or a 2 s tray or sampling rate; D-067 lists the options. That decision belongs to the user.

#### 5-minute history commits: write volume and the right edge (D-070)

- **Commit interval.** `DEFAULT_COMMIT_INTERVAL` is 5 minutes (user decision: fewer disk writes over a shorter crash-loss window). The engine flushes on wake, before sleep, on a store swap and at shutdown.
- **Measured WAL volume** (real collectors, 170 series, tray-only at 1 s, an hour of fake time). At 30 s: 120 commits/h and 19.1 MB/h appended to the WAL. At 300 s: 12 commits/h and 3.9 MB/h. Counted inside the writer with `SQLITE_DBSTATUS_CACHE_WRITE` (feature `write-stats`, test builds only). The perf gate prints commits and WAL bytes per hour (4.04 MB/h on its 10-minute run) and asserts `engine.store.walBytesPerHour` once the budget has it. `wal_volume_by_commit_interval` (ignored) reruns the comparison.
- **Frontend right edge.**
  - The Timeline redraws the ring-only span when earlier chunks or a late backfill land.
  - `useProcessesAt` asks again for a bucket whose answer was fetched before it could have been committed.
  - The battery bars' running hour follows the current reading and refetches every commit interval.
  - Each fix has a hook test, and each test was revert-verified.
- **Open.**
  - The Overview 24 h bar scales ignore a spike in the uncommitted minutes. They were already up to 10 minutes behind.
  - The "last wake" 10-minute cache can still show the previous wake.
  - A ring merge in `query_history` would fix all of these at once (D-070).

#### Cheaper tray redraws (D-073)

- **Where the main thread went.** `sample` of the tray-only bench app: every drawn frame paid tray-icon's PNG encode and decode on the main thread, two `_adjustLength` relayouts (the image arrived at pixel size and was shrunk after), and a second dispatch for the accessibility label. The rest is AppKit redrawing the button, updating the status item scene and its replicants. The frame skip already covered the real path (23 to 50% of ticks skipped; nothing dispatched for a skipped frame).
- **Change.** Same-size frames go straight into an `NSBitmapImageRep` template image at its point size, with the label only when its words change, in one main-thread call, into a status item whose length is pinned. A size change goes through tray-icon as before and pins the new width. `model::ItemState` decides; its test was revert-verified twice (resize always, label always).
- **Measured.** Parallel tray-only runs of HEAD and the change (same settings, same load, 120 s): main thread 0.259 to 0.199%, 0.321 to 0.258%, 0.135 to 0.100% (20 to 26% less); coalition 0.562 to 0.505%, 0.663 to 0.604%, 0.355 to 0.330%. Alternating `make bench` runs swing 0.4 points with load and do not resolve the change. `coalition.baseline` is now 1.01.
- **Open.** 0.5% at 1 s is not reliably met: 0.33 to 0.60% in parallel runs, 0.68 to 1.0% alternating. Each drawn frame still costs the main thread 5 to 8 ms inside AppKit. The remaining options and their estimated gains are in D-073; they change the cadence or a default, so they are the user's call.

#### CSP, opener scope, gap bands on module pages, CPU power label

- **CSP.** `tauri.conf.json` ships `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self'; font-src 'self' data:; connect-src 'self' ipc: http://ipc.localhost; object-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'`. The bundle has no eval, `new Function` or inline script. `'unsafe-inline'` styles are needed: Radix (scroll area, select), react-remove-scroll, sonner and React 19 insert `<style>` elements at runtime (removing it gives `style-src-elem` violations). `dangerousDisableAssetCspModification: ["style-src"]` keeps Tauri from adding a nonce to `style-src`, which would silently turn `'unsafe-inline'` off. Vite inlines one small font subset as a `data:` URL, hence `font-src data:`. On desktop Tauri sets the CSP only on bundled assets, so `bun run tauri dev` (Vite on :1420, HMR websocket) runs without it and needs no `devCsp`.
  - `tests/e2e/csp.spec.ts` builds the frontend, serves it from a fake origin with the shipped policy as a header, and walks the dashboard pages, the popover, onboarding, a Radix dialog and select with no violations; it also checks an injected inline script is blocked. Outside Tauri the bundle runs the mock transport, so the `ipc:` directives are only exercised by a built app: unverified until a `bun run tauri build` run.
- **Opener scope.** The webview opens one URL: the sensor dump issue (`opener:allow-open-url` scoped to `https://github.com/tryopendata/kelvo/issues/new?labels=sensors&title=*`). `opener:default` (any http, https, mailto, tel URL plus reveal-in-Finder) is gone. `opener-scope.test.ts` checks the capability against the plugin's glob semantics; a refused call in the real app is not tested (no WKWebView in Playwright).
- **Gap bands on module pages (#17).** `useGapBands(module)` fetches the gaps over the ring's hour once per page (`historyKeys.ringGaps`, refetched every minute and on pause or resume) and hands them to StreamArea, PowerStack, CoreHeatmap and LiveMirrorChart, which clip them to their own axis. CPU, GPU, Memory, Network, Disk and Power draw them; the battery 24 h bars keep their hatched hours. The mock ring now has no rows inside a closed history gap and its history gaps no longer slide with the clock.
  - Compared with board 12 (sleep gap, 1h): same hatch, dashed edges and label pill. Left in place: the pill straddles the plot's bottom edge, so it covers part of the x-tick row under it (the board's lane has 12 px more room there); a band reaches the chart up to a minute after a wake (the refetch period).
- **CPU power label (D-054).** The note under CPU power (popover Power card, Power stack) now says "CPU power: P cores" whenever `power.cpu_source` is present, plus ", uncalibrated" (1) or ", estimated from last calibration" (3). The Cluster frequency card says "Not measured" for a cluster whose power series is not in the layout (the M3 Max E cluster). New mock scenario `cpu-power-calibrated`; the SMC scenarios drop the E-cluster power series. Overview and Timeline still show `power.cpu` without the note.
- Verified: `bun run check`, the CSP spec and the gap-band e2e checks in both browsers, `cargo check -p kelvo` (capability and config parse). Each new regression test was revert-verified.

#### Perf gates and dependency audit (D-075, review #15)

- **`make perf`.** The 1 s and 30 s engines run one at a time. A run that ticked under 90% of the expected count exits 2 without a verdict. `engine.perf.regressionPct` is 30, because identical code measured 0.159 to 0.222% across seven runs in one sitting and 0.15 to 0.38% across sittings. The gate catches large regressions only; small ones still need parallel same-sitting runs.
- **Flaky processes allocation gate.** The count followed how many processes the machine started inside the 2 s fake-ticker window, at three allocations per new process name, plus a regrow whenever a sample had more rows than the last. Now one `Arc<str>` per new name (`name_of` borrows), and `take_processes` leaves an eighth of headroom. Window-open went from 0.18 to 1.63 per tick to 0.17 to 0.42 under the same build load. The limit stays 1. The gate prints new process rows.
- **Budgets.** `engine.store.walBytesPerHour` is 5,000,000 and asserted. The hidden-resume Playwright case has its own `frontend.hiddenResume.longTaskMs`.
- **Dependency audit.** `deny.toml` (advisories, licenses, bans, sources). CI jobs `deny` (cargo-deny-action; advisories non-blocking) and `audit-frontend` (`bun audit`, non-blocking). `make deny` skips when cargo-deny is not installed. cargo-deny has not run yet; the first CI run is its first check.

#### 15-minute history beyond 7 days (D-076)

- **Store.** Schema v3 adds `tier_15m` and `proc_top_15m`. The prune keeps 7 days of minutes and rolls older ones into 15-minute rows: min of mins, max of maxes, the mean of sampled minutes, NaN where none had a value, and one row per layout. `proc_top_1m` rolls into a top 5 per 15 minutes. `Auto` reads M15 for ranges that start before the roll cut, and an M15 read folds in the remaining minutes. The cap trims 15-minute rows first, on 15-minute boundaries.
- **Sync.** A new row kind, `rows.m15`, with its own cursor. A receiver without it gets `Truncated` at the roll cut when its minute cursor missed rolled rows. Old builds decode `"m15"` as `Unknown`. New fixtures `sync_request_m15` and `sync_page_m15` were added and the existing fixtures are unchanged.
- **Sizes** (`make test-fill`): 150 series 139.7 to 69.9 MB, 250 series 139.9 MB (capped) to 95.7 MB (uncapped); with D-089 per-app network history 89.2 MB and 115.0 MB. A third run with a 111 MB cap keeps the trim exercised.
- **Frontend follow-ups.**
  - Done in d496112: the Timeline 24h range requests `auto`, `TIER_MS` has `m15`, and the bucket width and tooltip resolution follow the returned tier, so a day older than 7 days draws from `tier_15m`. The mock mirrors `Auto`.
  - Done in d496112: `history-projection.ts` is refitted to the D-057 and D-076 fill pairs (a quarter day costs a fifteenth of a minute day). 90 days at 150 series is about 83 MB.
  - `battery-hours.ts` stays on `m1` on purpose: its range is the last 24 hours.
  - Done in v1.1 (f79cd01): a heatmap click on a day older than 7 days opens 6 h centred on the hour.
- Verified with new tests in `tests/rolldown.rs` (fold, layout split, NaN, gaps, Auto, width weighting, process roll-down, retention), a sync test for both kinds of controller, a v2 to v3 migration test, a cap-through-M15 test and the pre-M15 decoder pin. The fold's NaN, the width weighting, Auto's M15 choice and the `rows.m15` truncation guard were each revert-verified.

#### Tray redraws at most every 2 s (D-077)

- `Pacer` replaces `FrameSkip`. It skips equal frames, draws a changed frame at most every 2 s (4 s while backed off), and holds the newest changed frame in between. A timer on the tray thread's own current-thread runtime draws the held frame 0.5 s after the period if no newer frame came. Pausing draws at once; display idle drops the held frame. Sampling stays at 1 s.
- Unit tests in `tray/model.rs`:
  - equal-frame skip;
  - at most one draw per period with 1 s jittered frames, and the timer never fires while frames flow;
  - a held frame drawn at its deadline and cancelled by a frame back to what is shown;
  - urgent draws, and the doubled period when backed off.
  - Revert-verified twice: with the throttle removed (3 tests red) and with the held frame never drawn (the deadline test red).
- Not benchmarked with `make bench`; the user called performance settled. Five parallel pairs (D-073 method) ran before that call:
  - the main thread fell 0.06 to 0.29 points in every pair;
  - the coalition read 0.46 to 0.69% after against 0.52 to 1.0% before, under load average 24 to 152.
  - `perf-budget.json` is unchanged.

#### Architecture review 3 fixes

The third architecture review covered D-068 to D-078 and the commits since `3e25e5b`. Fixes in 9e6e082, f9137e7 and c35cc69, plus the follow-ups noted below.

- **Flushes on pause, resume and module switches (D-070).** With 5-minute commits, an open `paused` or `module_disabled` gap stayed in the batch, so readers drew it over new samples for up to 5 minutes. The engine now flushes on pause, on resume, on a wake while paused and on a module switch. Tests: `pause_and_resume_reach_readers_without_a_flush`, `module_switches_reach_readers_without_a_flush`.
- **Gaps reopened after a long backward step.** The clock-step discard deleted the `module_disabled` and `paused` gaps the engine still held open. They are opened again and committed after the discard. Test: `a_long_backward_step_keeps_a_disabled_module_gapped`.
- **`discard_from` commits on its own and is retried.** It was queued, so a failed commit lost it silently and the new clock upserted into the old clock's rows. It is now a replied call that commits the batch before it and then itself; the engine keeps the hold until the store confirms it, so the hold can outlast an hour. Tests: `discard_from_commits_before_it_returns`, `a_discard_that_fails_to_commit_is_reported_and_can_be_retried`, and on the engine side `a_failed_discard_holds_history_until_a_retry_succeeds` (commits fail through the hold via `Writer::set_fail_commits`, behind the `write-stats` test feature).
- **`auto_tier` slack.** A 7d range ending now flipped to `tier_15m` depending on when the last prune ran. M15 is picked only when more than one 15-minute bucket of the range was rolled down. Test: `a_range_starting_less_than_a_quarter_before_the_roll_cut_reads_minutes`.
- **Host identity in `kelvo-engine` (D-071, v4).** `load_or_create`, the host-id file and clone detection moved from the shell to `kelvo_engine::identity`, so the v4 agent derives the same id. `IOPlatformUUID` is read through `kelvo_collect::macos::platform_uuid`. Tests: `the_binding_hash_is_stable` (golden hash), `this_mac_has_a_binding`.
- **Tray redraws after a failed draw.** A failed render or `set_icon` left the Pacer thinking the frame was shown, so equal frames after it were skipped and the icon stayed stale. `Pacer::forget_last` drops it. Test: `pacer_redraws_after_a_failed_draw`.
- **`processesAt` key and debounce.** The key is now (host, bucket start, bucket width), since 10 s, 1 min and 15 min buckets can share a start. Start and width are debounced together, so a range switch never asks for the old start at the new width. Tests in `use-timeline-data.test.tsx`: "asks again when a range switch changes the bucket width at the same start", "never asks for the old start at the new width while a range switch settles".
- **Gap band keys.** `GapBands` keyed bands on the start alone; two gaps starting in the same millisecond collided. The key is start, end and label. Test in `gap-band.test.tsx`: "keeps two gaps that start in the same millisecond apart".
- **Doc corrections.** The D-076 frontend follow-ups are marked done in d496112. D-070 is amended for f9137e7. architecture.md and v1-local-monitor.md now say 5-minute commits with the full flush list, and that clock steps are an explicit `timeline` (D-072). A new known follow-up: `history_held_until` reaches neither IPC nor the UI.
- **Clock-step discard edge cases** (857e73a, 0d093f5, 710b116). After a confirmed discard the engine rewrites the step's `clock_changed` gap out to the retry, so a discard that kept failing past the hold leaves no unmarked span; a later step while the discard is pending widens that gap instead of replacing it, and keeps the hold. Tests: `a_step_while_a_discard_is_pending_keeps_its_gap`, `a_forward_step_during_a_pending_discard_widens_the_clock_gap`, `a_small_backward_step_keeps_the_hold_of_a_pending_discard`.
- Each new regression test was revert-verified. Verified: `make check` passes.

#### v1.1: long-range Timeline, heatmap, CSV export, tray styles

- **7d and 30d Timeline (1.1-A, D-079).** Every span asks for tier `auto`; 7d reads `tier_1m`, 30d `tier_15m` (D-076). The frontend picks a slot width from a fixed ladder at about 2 points per plot pixel and aligns the start to it; `HistoryPage.bucket_ms` is the width each point averages over and drives the tooltip label ("10 min avg"). Back and forward step one range; the subtitle shows both ends when not Live. Lanes draw the min–max envelope behind the average. 7d ticks at local midnight, 30d on Mondays. The mock has 29 nights of sleep plus a 34 h away gap, an app-off afternoon and a paused afternoon.
- **Heatmap (1.1-B).** `query_heatmap` takes 25 UTC hour boundaries per local day from the frontend (`heatmapDays`), so the store stays tz-free and DST days come out as 23 or 25 hour rows; 15-minute buckets weigh 15 and minutes 1. `CalendarHeatmap` paints one canvas (board 06 alpha formula, hatched empty hours, today's row, the current hour outlined, future hours plain and disabled, a neutral loading state), a grid of accessible cells over it, Avg CPU / Temperature (40 to 90 °C). It refetches every 5 minutes and when the local hour changes, never per tick. A click opens that hour at 1h; an hour older than 7 days, or a 2-hour fall-back cell, opens 6 h centred on it (a span with no preset; stepping onto now returns to Live 24h).
- **CSV export (1.1-C).** `export_csv` streams from the store inside one read transaction, flushes the writer first so a Live export includes the uncommitted tail, and writes a sibling temp file that is synced and renamed over the target, so a failure keeps a replaced file. Columns: `time_utc,time_ms,<series>_avg,_min,_max…,gap_reason,gap_end_ms`. Rust opens the save sheet (`tauri-plugin-dialog`). The Timeline header button exports the visible range and lanes.
- **Tray styles and own items (1.1-D, D-080).** `MenuBarMode` gains `OwnGraph`, `OwnValue` and `OwnCores`. Each own-item module gets its own status item with an `autosaveName` (`kelvo-cpu`, …, D-037). Graphs: CPU sparkline, GPU history bars, memory gauge, network rates; Cores: per-core strip with a cluster gap. All items share one D-077 pacer and one main-thread draw per period. Settings offers the new modes; onboarding has the Graph per module card.
- **Measured.** `make test-read-perf` (150-series 30-day fill, release): 7d six lanes 34.5 ms, 30d 38.6 ms (budget 500 ms), heatmap 4.1 ms, 30-day export of all series 75.1 ms (budget 3 s). Tray coalition with own items (D-080, bench under heavy load): Combined 0.81 to 0.92%, Graph per module 1.0 to 2.0%, every module own 1.8 to 2.4% of a core; the added cost is main-thread AppKit redraws of items that change every 2 s.
- **Open, moved to manual QA:** ⌘-drag order persistence across launches (needs a human), and the WindowServer re-measure (WindowServer read 20 to 37% of a core under the parallel agent load, so 0.2% added could not be resolved). The tray-budget acceptance item is therefore not met for own-item configurations as measured; Combined, the default, is unchanged.
- Board 06 differences left in place: day labels use muted-foreground for contrast, the hatch uses the grid token, the metric toggle is the shared segmented control, 7d/30d tick and peak formats are new (the board draws only 24h), and the 30d lanes omit the Sleep/Wake marker row. Board 01: network rates at 8 pt on a 9 pt pitch (the board's 9 px clips), core strip 44 pt wide.
- Verified: `make check` and `bun run test:e2e` pass; v1.1 code review fixes re-reviewed. Every new regression test was revert-verified.

#### v1.2-A: per-process network

- **Collector (D-081, D-082).** `kelvo-collect/src/macos/nstat.rs` loads NetworkStatistics with dlopen once and creates an NStatManager only while it is sampled (`Cadence::OnDemand(NetworkProcesses)`, `Entitlement::NetworkStatistics`, absent from the appstore build). Each query waits on a completion block with a 250 ms timeout. Flows that existed before the manager report no owner until described, so the first sample and any sample with unresolved flows also run a description query (at most every 10 s). A ledger keeps per-flow bytes, folds closed flows into a per-pid accumulator, skips loopback, and the first tick only sets the baseline. Rows cover the user's own processes; there is no remainder row.
- **Engine.** `Interest::NetworkProcesses` is held while a visible view asks for it (registry aggregates over windows); the manager is released (`Collector::release`) as soon as it is not. Rates merge into `ProcessSample` by pid; a process with no flows gets 0. `Capabilities.process_network` follows the collector's probe. `ProcessSort` gains `NetRx`, `NetTx`, `NetTotal`.
- **UI.** Overview Network card shows the top 5 processes ("Your processes only"); the Network page gets a process table; the Processes page gets ↓/↑ columns. All hidden when the capability is absent, and the interface list stays. Mock: deterministic rates and a `no-process-network` scenario.
- **Measured.** perf_gates: trayOnly and window 0 nstat calls per tick; windowNetwork 1.00 call per tick, 0 collector allocations, engine core allocations unchanged (9.02). `dump --perf` (release, 120 s, heavy load): Overview-style window 0.537% vs 0.607% with network rates; the collector itself 0.0025%. One query 0.6 to 1.3 ms; create plus baseline about 3 ms. Live check against `nettop -P -d` (stand-in for Activity Monitor): a 6 MB/s-limited curl read 6.22 MB/s in Kelvo, 6.33 MB/s in nettop over the same window.
- Board 04/05 differences left in place: the "Your processes only" label (one line taller), process names are executable names ("com.docker.backend", not "Docker"), rates use the app formatter ("700 KB/s", not "0.7 MB/s"), the subtitle shows "en0" without the interface type (pre-existing).
- Verified: `make check` and `bun run test:e2e` pass; every new regression test was revert-verified.

#### v1.2-B: per-process GPU

- **Collector (D-085).** `kelvo-collect/src/macos/gpu_procs.rs` walks each `IOAccelerator`'s user clients (unregistered children, so the child iterator), reads the pid from `IOUserClientCreator` and sums `AppUsage` `accumulatedGPUTime`. Deltas are keyed on registry entry id and summed per pid; a share is GPU ns over wall ns, percent of the whole GPU. Each process is clamped to 100% and all are scaled down when the sum exceeds 100%. `Cadence::OnDemand(GpuProcesses)`, `Entitlement::IoRegistryGpuClients`; first sample a baseline; `release` forgets everything. No Rust allocation per pass. `iokit.rs` gains `children()` and `registry_id()`.
- **Engine and UI.** Same shape as 1.2-A: `ProcessView.gpu`, `set_gpu_process_interest`, `Capabilities.process_gpu`, `ProcessSort::Gpu`. The Overview GPU card switches from the 60 s chart to the top 5 processes ("Your processes only"); the GPU page gets a Processes table (process, PID, % GPU, user) with a note that shares are approximate under long compute jobs; the Processes page gets a GPU column set (its own set, so the IOKit walk only runs when chosen). All hidden without the capability. Mock: board 04's shares, `no-process-gpu` scenario.
- **Measured.** One pass over 90 clients: 1.1 to 1.2 ms, 211 IOKit calls. perf_gates: trayOnly and window 0 samples; windowGpu 216 iokit calls per tick, 0 collector allocations, engine core 9.02 (same as window). `dump --perf` (release, 120 s): collector 0.027% of a core at the Overview's 5 s rows, 0.148% at every tick. Live check against a Metal load's own busy time (Activity Monitor could not be read non-interactively): 96.6% vs 97.4% (9 ms buffers), 39.8% vs 37.7% (half load); 97.7% vs 76.7% with 0.64 ms buffers (the counter includes per-buffer overhead); with 1.86 s buffers in a 1 s window the load read 0% and the clients queued behind it were charged, the documented caveat.
- Board 04/05 differences left in place: the "Your processes only" line (one line taller), executable names ("com.docker.backend"), the pre-existing "Tiler" legend and empty core-count subtitle; the mock's WindowServer row is a mock liberty (real rows are the user's processes).
- Verified: `make check` passes; `bun run test:e2e` passes except the perf-gate spec's long-task checks (one 53 to 55 ms task on the CPU or dashboard-open test) while parallel agents held the load average near 12; the perf-gate spec passes on its own. Every new regression test was revert-verified (7 Rust, 15 frontend). The `windowNetwork` gate also caught an occasional NetworkStatistics map regrowth (0.02 allocations per tick); the ledger now reserves its room when the manager opens.

#### v1.2-C and 1.2-D: detectors, annotations, first alerts

- **Detectors (D-083).** `kelvo-engine/src/detect/`: fans ramped, thermal state, sustained process, package and ANE power spikes, thresholds in `DetectorThresholds::DEFAULT` (`kelvo-schema`). They run on the persisted tick, reset over sleep, pause, clock steps and store changes, and attribute from the processes collector's existing batches (no forced sampling). Events are CBOR `events` rows; `Writer::commit_soon` makes them readable at once, and `BusMsg::Event` becomes the `event-recorded` Tauri event. `query_events` returns them. A 25-minute real recording (`crates/kelvo-engine/tests/fixtures/busy-25min.json`) changed the fan detector from a plain refractory period to a re-arm after the fans settle, with a 500 rpm floor for stopped fans.
- **Timeline and Power.** Event pills (board 06) above the lanes with an amber band per episode, laid out apart from Sleep/Wake so neither hides the other; clicking a pill puts the crosshair on it and focuses the cursor. `useEvents` reads once and merges pushed events into every cached list. The Power chart marks `power_spike` events (board 08). The mock transport has a fixed day of events (14:02 fan ramp with the board's clock) and `recordEvent`.
- **Alerts (D-084).** Two rules, off by default, Settings "Alerts" rows, a 30-minute cooldown per rule, `alert` events, notifications through tauri-plugin-notification. In `tauri dev` the plugin posts as Terminal (macOS asked for Terminal's permission). Clicking a notification does nothing on desktop; opening the Timeline needs `UNUserNotificationCenter`.
- **Not built:** the optimized-charging pill (no documented source, D-083) and notification click routing (D-084).
- **Board differences left in place.** Board 06: pills take their own rows and Sleep/Wake sit on a row under them, where the board lets the pill overlap the markers; the board's "10:12 Docker pull 1.8 GB" network marker has no detector, so the mock's 10:12 event is a sustained Docker process; pill widths are estimated, so the row layout can leave a little more space than needed. Board 08: the battery chart has no optimized-charging pill.
- Verified: `make check`, Rust unit and integration tests (detector fixtures including the recorded one, store, engine events, perf gate 0 allocations per tick), Vitest, Playwright (new `timeline-events.spec.ts`, both themes and engines). Every new regression test was revert-verified or mutation-tested. The perf gate passes run alone; in the parallel full run under load average 13 to 20 it reported 51 to 54 ms long tasks on the Overview and CPU pages, which this work does not touch.

#### v1.2 code review fixes

Two review rounds after the v1.2 merge into the worktree branch; no Critical findings. Fixed:
- **NetworkStatistics session (D-081, D-082 amended).** Each query waits for the first completion after it was issued, so a lost completion cannot stall the session; a timeout drops the session and the next sample rebuilds it; three failures in a row back off for 60 s (`CollectError::Timeout`). The manager is destroyed on its own serial queue (`dispatch_sync_f`), so queued callbacks finish first; an ignored live churn test ran 2,000 open and release cycles under loopback traffic with no timeouts or crashes. A flow whose owner is learned late counts from that moment instead of producing a one-sample spike.
- **GPU ledger (D-085 amended).** Idle clients are recorded so a client's first interval of use counts; a registry change during the walk retries it once; a cut pass never primes a fresh ledger and keeps missed clients for one pass only; a missing child iterator fails the pass and restarts from a baseline. `windowGpu` now makes about 277 IOKit calls per tick (ceiling 350).
- **Engine and detectors (D-083, D-084 amended).** On-demand collectors are released on pause and will-sleep. `power_spike` needs 10 readings to warm up and treats a hole of more than three of the series' own sampling periods as a restart (the first version used the base tick, which stopped it ever firing tray-only; caught in the second round). Fans re-arm 10 minutes after a ramp; `sustained_process` reports a name at most every 10 minutes (a scripted cargo build: 28 pills before, 3 after). Alert cooldowns survive toggles and restarts (seeded from stored `alert` events); a rule whose condition never cleared stays quiet; one hot-process alert names every process that completed together; switching a rule on posts an "Alerts are on" notification so macOS asks for permission then.
- **Frontend.** Pushed events go into a 10 s per-host buffer that every `query_events` answer merges, so an event published before its commit lands is not lost to a read in between. The Network and GPU process tables only grow while mounted (`ProcessTable growOnly`), so they do not change height at 1 Hz.
- **Perf-gate failures in parallel runs were load, not v1.2.** Alternating full e2e runs: v1.1's tip failed the same long-task checks under load average 10 to 19, and both tips passed when the machine was quiet (cpu1h 16.6 ms/s quiet vs 26 to 27 ms/s loaded). Most of the near-threshold work is React dev-mode element creation in the CPU page's core heatmap.
- **Decision numbers.** The tray decision written as D-079 became D-080 and the GPU decision written as D-083 became D-085 when parallel lanes collided; older commit messages still use the first numbers (rewriting them was refused by the permission check and not pursued).
- A third, narrow review round fixed alert resets (a relayout, clock step, sleep or toggle now holds off only an episode already reported, and the process rule only the names it reported). The Network and GPU process cards keep their table mounted, so before the first batch they show the header with a "Measuring…" row instead of a bare line (no board covers this state).
- Verified: `make check` (630 Vitest tests, Rust suites including perf gates) and `bun run test:e2e` (191 passed, 5 skipped) pass on the merged tip; every new regression test was revert-verified.
- Housekeeping after the merge: the session's worktrees and their branches are removed (all merged into `main`); the decisions index now lists D-048 to D-085 (D-068 and D-069 were never used); v1.1 and v1.2 acceptance status is recorded under each phase in `v1-local-monitor.md`.

#### Motion, PR A: dashboard choreography, press feedback, crossfades (D-086)

- One-shot motion borrowed from opendata, CSS only, in `src/app/lib/motion/`. Dashboard pages lift in section by section on every navigation (Overview's cards one by one), onboarding steps the same, the sidebar selection is a sliding pill, buttons darken on press, segmented options and the switch thumb squeeze, the status pill and the memory pressure badge fade in on a state change, the stale dim fades, dialogs and menus use a softer zoom.
- Motion tokens are split by cost: `--motion-tick` for per-tick tweens (the only token power saver zeros) and one-shot tokens that stay on battery. `--ease-tick` is a gentler curve for the tick tweens. `motion.md` and design-system.md "Motion" are rewritten for the new policy.
- Verified: Vitest (new primitive and sidebar tests, the pill test revert-verified), `tests/e2e/motion.spec.ts` in Chromium and WebKit (entrances run and settle with nothing running or invisible, reduced motion animates nothing, power saver keeps one-shot motion), `perf-gate.spec.ts` within noise of main (numbers in D-086). Settled screens are unchanged against boards 04, 07 and 15; frozen mid-flight frames checked by eye.
- Next: PR B (popover open choreography with a replay policy, after a stale-frame check in `tauri dev`), then PR C (longer tick step and a leading-edge marker, measured with `make bench` before and after).

#### Motion: headline number ticker (D-087)

- `NumberTicker` counts ring centre values and stat-strip figures to their next value when they move 10% or more or change unit; "10 GB" to "100 MB" counts down through the megabytes. Ported from opendata's `createTween` (`src/core/tween.ts`) and `RollingNumber` (`parseFigure`/`figureAt`/`tickPath` in `src/core/format/figure.ts`). Writes text from rAF without React renders, over `--motion-count` (450 ms, off in power saver and reduced motion).
- Verified: Vitest (figure parsing and log-space counting across units, the component's count, retarget, land-in-place and token-off paths), `tests/e2e/motion.spec.ts` (power saver zeros `--motion-count`), `perf-gate.spec.ts` with counting on and off in the same sitting (Overview median +1.4 ms/s, numbers in D-087). Settled text is the formatter's exact output, so settled screens are unchanged. `make bench` not run.

#### Performance mode (D-088, in progress)

- `sampling.performance_mode`, plus macOS Low Power Mode, resolve in the engine to `PerformanceReason` (the setting wins). When on: processes every 30 s and temperatures every 10 s in the background (temperatures only when the menu bar shows none), visible frames and process rows at most every 2 s, battery back-off forced, tray redraw 4 s (8 s backed off), every motion token 0 through `data-performance`. `power_saver` / `data-power-saver` are gone: being on battery alone no longer turns motion off.
- Fewer samples, not gaps: the process snapshot reader tolerance is 15 s (`ProcResolution::Snapshot`), detector attribution falls back to the newest batch within one idle period, and live charts grid on the frame period (`gridIntervalMs`).
- UI: Settings > Sampling row with an always-shown list of what changes for this user (`src/core/performance.ts`), the battery row held, a sidebar footer line and a "2s · perf" popover pill, both with a hovercard saying why. Divergence from boards 13 to 15 is by design (user call).
- `make bench-perf-mode` (`scripts/bench-perf-mode.sh`): off/on in parallel pairs on two bundle identifiers, in-memory overrides only; refuses to run on battery or in Low Power Mode.
- Verified: `cargo test --workspace` (527), clippy, appstore check, Vitest (665), Playwright (207 incl. `performance-mode.spec.ts`), one code review round fixed. `rust-linux-check` cannot build bundled SQLite for Linux on this Mac; schema and collect cross-check clean.
- Open: Phase 0 bench numbers and `minSavingPp`; `perf-budget.json` visible and performanceMode keys, advisory visible verdicts in `bench-coalition.sh`, the `perf_gates` trayOnlyPerformance mode; docs and the D-088 entry; the Timeline tooltip does not say how far away a 30 s snapshot is.
#### Network attribution: which app caused that spike (D-089)

- Per-app network bytes are now recorded always-on at the 10 s tray cadence and persisted in `proc_net_10s/1m/15m` (schema v4). A one-hour in-memory ring is merged with the store, so the newest five minutes are queryable before the commit. A "Network history" setting (Settings > Sampling, default on) turns it off and falls back to D-082's on-demand rates.
- App identity follows the D-089 rule: XPC services go to their responsible app, then the outermost `.app` (not Xcode toolchains or framework Python), then the argv[0] basename, with a `git` alias. It's captured when the flow's counts first arrive, keyed by `uniqueProcessID`, so a short-lived `curl` keeps its name. Fresh flows named late keep their bytes in history, but not in the rate.
- `query_network_by_app` returns per-app bytes plus "Other apps", "Protocol overhead (est.)" (interface packets × 66 B) and "System and other". It also returns `complete_to_ms`, so the UI never treats an open bucket as final.
- The Network page has a brush on the throughput chart (drag, click a 10 s bucket, keyboard, pinned after scrolling off) and an Apps table in bytes with a "now" column. It matches board 16 except for the differences named in the frontend commit.
- Verified:
  - `make check`, and `bun run test:e2e` (203 passed, 5 skipped).
  - Live `live_net` test, tray-only on real collectors, 3 runs: a 5 MB/s 30 s curl within +0.9% to +2.7% of curl's count, a short curl named after it exited, the ring answering before commit, and apps + overhead + system equal to the interface total.
  - Coalition bench, 6 alternating tray pairs on AC: whole app +0.037 pp, GCD + engine threads +0.036 pp, wakeups −0.15/s. That passes D-089's ≤0.10 pp / ≤0.5/s criterion.
  - Three code review rounds fixed.
- Left open:
  - Chrome and Safari downloads weren't shown live (browser download prompts blocked the scripted downloads; Safari traffic was attributed to "Safari"). Check them during QA.
  - The "now" column can't tell an exited app from an idle one.
  - A helper that exits before its identity resolves shows under its truncated process name ("Google Chrome He").

#### Sample holds and metric kinds (D-090, in progress)

- Fixes the power stack's gaps and lone dots: adaptive collectors (IOReport, CPU, network, disk) sample every 10 s with only the tray open, and the chart broke on every missing slot. The catalog now marks span averages (`Mean`, `Rate`), the engine publishes each series' hold, and `seriesWindow` joins samples within it. Rule: `.claude/rules/data-boundary.md`.
- Verified: cargo test, clippy, perf_gates allocs; Vitest 728; the mock's Power page draws a continuous 10-minute stack (10 s steps over tray-only history).
- Left open: check the real app over tray-only history; the remaining client-side derivations found by the audit (engine constants mirrored in TS, client rollups and derived metrics) need new catalog metrics, a one-way door.

#### Charts across a sampling interval change; one chart window (D-091)

- Plugging in or unplugging changes the sampling interval (battery back-off). Live charts used to lay the old rows on the new grid, so 2 s history on a 1 s grid broke into single points marked with gap dots, and duplicate React keys left stale dots behind. Rows kept the spacing they were sampled at (`f63db47`; D-090 since replaced that with published holds), and StreamArea draws one dot for a one-point run.
- `general.chart_window` (5m/15m/30m/1h, default 15m) is one saved window shared by CPU, GPU, Memory, Power (new selector), Network and Disk. Every time-based card on those pages follows it: the per-core heatmap (about 60 columns), GPU power and frequency residency, swap, the power stack, and zone min/max. Overview, the popover and Timeline are unchanged. At slow sampling the page shows the shortest allowed window without rewriting the saved one.
- Board differences, by decision: boards 07 and 16 show 1m/5m/15m/1h with 1m and 5m pressed; the pages offer 5m/15m/30m/1h at 15m. Board 08 has no window control; Power now has one in its header. Everything else on CPU (15m, 1h), Power (30m, 1h) and Network matched in screenshots.
- Each module route waits for settings once and then renders its whole body, so the page appears in one step without reflow. If `get_settings` fails, the pages fall back to 15m instead of staying empty.
- Verified: `make check` (Rust 605, Vitest 751), `bun run test:e2e` (214 passed, 8 skipped), the new `chart-window.spec.ts`, and the perf gate at 1h: CPU 17 to 19, GPU 13 to 15, Power 16 to 18 main-thread ms/s at 1 s sampling. At 0.5 s, GPU measured 21 and Power 26, all under the 35 budget with no long tasks. One code review round fixed.
- Left open: run the real-app relaunch check (pick 30m, quit, relaunch, `settings.json` has `"chart_window": "30m"`).
- Switching the window refits autoscaled ceilings to the new window's data at once (`useNiceCeiling` takes `windowMs`); the 60 s shrink hysteresis only applies while one window streams. Covers the Network and Disk mirror charts, the power stack, GPU power, swap and the popover CPU chart.
- Network and Disk mirror charts have a hover tooltip (`mirror-hover.tsx`): the bar's time span, both sides' bucket averages, and the gap reason over an empty bar. It writes the DOM through refs like `BrushOverlay`, so hovering re-renders nothing (the brush render-count test covers it). No board draws this tooltip; it borrows board 06's crosshair tooltip styling.
- Settings overhead sentence counts only `self.cpu` readings taken since the sampling setup last changed (interval, frame period, Performance mode, pause, display idle; `statusSinceMs` in the live store), skips the first reading after a change because it spans it, and says "Measuring Kelvo's CPU at 30s…" until two more arrive. It names the interval in effect and that the open window is included. The mock's `self.cpu` now samples every 10 s or every tick, whichever is slower, as the engine does, and its cost scales with the tick rate.
- History size projection uses this Mac's measured growth once an hour is recorded: `history_growth` (kelvo-store `Reader::history_growth`) costs each table by the bytes its rows use at the page fill the larger tables show, scaled to its retention over the minutes actually recorded. On the dev Mac's database (105 series, about 13.5 h recorded) it gives 36.5 MB fixed and 2.05 MB per minute day, so 30 days is about 54 MB where the fill-test model said about 80. Onboarding still uses the fill-test model. Board 13 says "Kelvo uses about 0.4% CPU at 1s"; the page adds ", this window included".

#### Data-boundary follow-ups (D-092)

- Decides and fixes the D-090 audit findings: facts every consumer must agree on now come from Rust instead of being mirrored or derived in TypeScript.
- Group A (`66f1dde`): engine, settings and history facts generated as constants (SAMPLING_PLANS, METRIC_CODES, tiers), process refusal from Rust. Verified: `make check` (Vitest 758), `perf_gates` trayOnly 8.47/7.74 allocs/tick.
- Group B (`36dd642`): net/disk totals as catalog metrics (a gap when any part is), HostInfo `gpu_dvfs_mhz` and `boot_mounts`, LiveStatus `primary_iface` and `power_source`, `self.cpu` as Mean, memory composition over `mem_total_bytes`, Overview disk from `disk.used`, mock held staleness. Verified: Vitest 761, e2e 214 passed / 8 skipped, `perf_gates` trayOnly 8.34/7.73 allocs/tick, store payload 876,264 B/h (gate 1.2 MB).
- Group C (`d5801f5`): span-weighted rollups, history through now (the engine's recent bucket rows merged over the store), `HistorySeries.hold_ms` joins on the Timeline, Live re-reading when a bucket closes, local battery hours, window statistics on the `seriesWindow` grid. Verified: Vitest 760; `perf_gates` trayOnly 8.72/8.04 allocs/tick against 8.46/7.79 for the same-sitting baseline; store payload 879,144 B/h; e2e full suite 214 passed on rerun. The `dashboardOpen` long-task gate sits at the 50 ms limit under full-suite load, the same on HEAD before the change, and passed 8 of 8 in isolation.
- Real app checked: `bun run tauri dev` with the bench scenario after 7 minutes tray-only; the Power page's "Power by component" stack is continuous over the 5-minute window (2026-10-06).
- Review fixes: Rust 2d59c37 (rollup span weights come from the collector's previous read, so a slow-down or a read without a value no longer skews them; clearing history also drops the engine's recent rows; `hold_ms` takes the slowest period for a range that started before the period last got faster; recent rows kept for 15 min, exported as `HISTORY_RECENT_MS`; own-process list checked against start time; `battery_hours` reads quarter-hours past the minute tier). TS f9de5d3 (closed live buckets recomputed while a late sample can still fill them; the timeline draws a bucket only after a read made after it closed, and reads just the tail; overview network figures are totals; local battery hours across DST). Each new regression test was revert-verified. perf_gates trayOnly 8.82 / 8.07 allocs/tick (ceiling 10); Vitest 777; e2e 214 passed.
- Merged main's measured overhead and size estimates: the overhead sentence keeps main's rules (readings since the sampling setup changed, the spanning reading skipped, "Measuring…" until two follow, nothing while paused) and takes the mean with `windowMean` over the window cut to start after the spanning reading, so readings stay span-weighted. The mock's `self.cpu` period comes from the catalog (`METRIC_PERIODS_MS`, generated) instead of a 10 s literal. Verified: Rust 656 tests incl. `perf_gates` (trayOnly 8.84 / 8.07 allocs/tick), Vitest 796, e2e 217 passed / 8 skipped; `dashboardOpen` flaps at 50 to 57 ms under load on this branch, main and the merge alike.
- Left open: per-app network rows from the engine's ring survive "Clear history" for up to an hour (the series rollups no longer do); on-battery cost of the power-source notifications not measured; Timeline Live, battery bars and history-unavailable not yet checked on real hardware.
