# Changelog

## [0.18.4](https://github.com/steamfield/statglass/compare/v0.18.3...v0.18.4) - 2026-12-31

### Fixed

- CLI event lists and summaries report known gaps in recording (#19).
- Setup and the privacy documentation explain the public IP lookup (#20).
- The iPhone pairing guide points to Settings → Access on the Mac (#21).
- The GPU page explains unavailable readings on unsupported hosts (#22).
- A Mac mini with an empty battery service no longer reports a battery (#23).
- Timeline keeps per-app network coverage separate from host support (#24).
- CLI help and the installed skill describe valid container selectors and
  10-second history buckets (#25).
- CLI time ranges distinguish endpoints in the same minute and describe
  retention boundaries accurately (#26).

## [0.18.3](https://github.com/steamfield/statglass/compare/v0.18.2...v0.18.3) - 2026-12-25

### Added

- A Linux host's disk space report says which account scanned and names the folders it
  couldn't read, with their owners (D-170).
- "Scan with sudo" runs the installed agent as root over a second SSH session for one
  report, where the login has passwordless sudo.
- Folders holding a `CACHEDIR.TAG` file are marked as caches.

### Changed

- A host opened from the Hosts page is asked for its recent history within 5 s instead of
  30 s.

### Fixed

- Charts show loading on the first visit to a remote host until its history arrives
  (D-171).
- Disk charts of a host out of reach read its saved history instead of loading forever.
- The disk space report is read again after a cancelled or lost scan.

## [0.18.2](https://github.com/steamfield/statglass/compare/v0.18.1...v0.18.2) - 2026-12-24

### Added

- A Dock icon and ⌘-Tab entry while the dashboard or setup window is open (D-169).
- "Check for Updates…" in the app menu, and a sidebar version that links to updates and
  says when one is waiting.

### Changed

- The popover's settings button opens Settings; its Collapse all and Expand all menu is
  gone.
- Version and updates are the first panel of Settings → General. The About tab is now
  Feedback.
- Automatic updates treat a minimized dashboard as open.

### Fixed

- The popover opens on the display that was clicked, and takes focus back once if macOS
  moves it to that display right after opening.
- Nothing in the popover is focused when it opens.
- Opening the app again during setup returns to setup.
- The store opens with the Docker hard cap instead of a default allowance, so a restart
  no longer trims Docker history over 30 MB.
- The rename script's test no longer writes to the real repository's git config when
  pushing from a linked worktree.

## [0.18.1](https://github.com/steamfield/statglass/compare/v0.18.0...v0.18.1) - 2026-12-23

### Changed

- The network collector leaves loopback TCP out and takes flow updates without per-flow
  announcements, so NetworkStatistics no longer describes every connection. It falls
  back to the earlier queries where the kernel refuses.
- The engine tick, durable usage, history reader, usage writer and tray are split by
  responsibility. Usage resources are named by type, and catalog reads share one copy.
- Windows share one native visibility watcher, and unchanged Overview charts skip
  redrawing.
- `make perf`'s tray-only baseline is 0.20% (was 0.25%), with lower allocation ceilings.

### Fixed

- Per-app network usage counts the bytes a flow moved before its owner was known.
- A window reads its visibility only after its listener is registered, so one hidden
  while opening stops streaming. A failed registration is retried.

## [0.18.0](https://github.com/steamfield/statglass/compare/v0.17.0...v0.18.0) - 2026-12-23

### Added

- Hosts report history a mirror has not copied yet (`unsynced` spans), the share copied
  so far (`sync_percent`), and the age of the last reading while reconnecting.
- Installing or updating a user agent turns on systemd linger where the host allows it.
- An RSS gate on the shipped Linux agent (`agent.rss` in `perf-budget.json`).

### Changed

- Charts go from loading to data in one motion, from now toward the past (D-167).
- A viewer gets a host's newest hour first, in pages sized by throughput, and coarser
  complete tiers stand in while finer ones arrive.
- Process rows slow down on a link that queues. SSH sessions are compressed and have
  longer to connect.
- Module pages and Overview reserve their layout while connecting, Overview keeps a
  scroll position per host, and page entrances settle in 280 ms.
- Browser tests run against a production build with no retries, and `make test-layout`
  gives every test file one runner.

### Fixed

- The Linux agent's memory no longer grows without limit: sync pages stop reading at
  their byte budget and the agent uses mimalloc for Rust and C (D-166).
- History reads no longer delay pongs and live frames, and a slow viewer keeps its
  session.
- A sync page reads its tables in one snapshot, so a commit between them cannot move the
  cursor past rows.
- One route's host key or sign-in failure no longer ends the race for the other route.
- A prune's checkpoint no longer fails on writes queued during it.
- `serde_json` 1.0.157 clears RUSTSEC-2026-0649, -0650 and -0659. The iPhone app also
  takes `p521` 0.14.1 and `ecdsa` 0.17.1 (RUSTSEC-2026-0662, -0675).

## [0.17.0](https://github.com/steamfield/statglass/compare/v0.16.2...v0.17.0) - 2026-12-12

### Added

- Processes → Ports shows current-user TCP listeners on This Mac, verified loopback
  actions, working directories, available Git context and matching Docker publications.
- Disk space → Developer files groups build output and dependencies by checkout or
  project. Comparable scans show changes within the dashboard session.

### Changed

- Rescanning a local volume restores the selected folder when possible. Largest files
  links to the retained folder view and back. Copy feedback stays beside the item.
- Updated seven iPhone dependencies to the versions recommended for Expo SDK 58.

## [0.16.2](https://github.com/steamfield/statglass/compare/v0.16.1...v0.16.2) - 2026-12-09

### Changed

- Host cards lead with a full-width CPU chart, show memory as an `InlineBar` meter row,
  and list LAN and Tailscale addresses as copyable values (`useAddressesFor`).
- The Linux agent units set `MemoryHigh=256M` and `MemoryMax=512M` (D-116 amendment).

### Fixed

- A tick stall with no sleep event is a `stalled` gap (`GapReason::Stalled`), not
  `sleep`; Linux agents recorded every stall as sleep (#16).
- The Linux processes collector names a process with a rewritten title by its program
  up to the first space, so Chrome renderers no longer produce multi-kilobyte app
  identities that failed usage writes (#16).

## [0.16.1](https://github.com/steamfield/statglass/compare/v0.16.0...v0.16.1) - 2026-11-26

### Added

- One-click in-place updates for Mac hosts (D-162): `update_remote_agent` updates any
  saved host, running the Mac app update transaction (backup, identity check, rollback)
  with per-host progress. Update all includes Macs.
- Settings tabs at `/dashboard/settings/<tab>` with `?focus=<row>` links, search across
  every tab (Cmd-F), disabled-reason links and a History storage meter.
- Hover readouts on every module area chart, painted imperatively through
  `usePaintedHover`.
- Add to iPhone on the Hosts page, and a handover summary after approving an iPhone.

### Changed

- `AgentUpdateVia` and Add host's reinstall mode are removed.
- Timeline's network lane draws bars; Apps in this range rolls while live.

### Fixed

- Tailscale literals hand over as Tailscale routes instead of being refused as LAN
  literals (D-160).
- The dashboard document no longer scrolls at short window heights.
- `release.sh cut` pushes and tags the release commit by its hash.

## [0.16.0](https://github.com/steamfield/statglass/compare/v0.15.0...v0.16.0) - 2026-11-26

### Added

- Hosts serve their own network addresses (`get_host_addresses`, D-153): Network,
  Overview and the popover card show a remote host's interface, local and public IP
  through `AddressResolver`, with a host-owned public lookup opt-in, a 24-hour cache
  and "Addresses unavailable" on failure.
- Hosts answer bounded history queries (`query.history.v1`), bounded per session and
  per host, with range totals in history answers (D-155).
- Handover for StatGlass for iPhone: the pairing reply lists the Mac's other hosts,
  and the Mac records an install intent per chosen host and applies it over SSH,
  resolving aliases with `ssh -G` and host keys with `ssh-keygen -F`.
- StatGlass for iPhone 1.0.0 (`apps/mobile`, D-140 to D-159), shipped separately
  through the App Store.

### Changed

- The live session policy is shared by the desktop and the phone: bounded catch-up,
  immediate stream rebind on a host change, and Reconnecting until a fresh frame.
- Typed session failures and panic supervision in `statglass-session`.

### Fixed

- A window's refill wait no longer depends on live detail and ends after 10 s.
- Remote history reads clamp the watermark to the request, scan the snapped grid and
  keep post-gap slots; the answer cache admits only complete replies.
- On Apple targets, IPv4 literals resolve through `getaddrinfo` for NAT64 networks.

## [0.15.0](https://github.com/steamfield/statglass/compare/v0.14.0...v0.15.0) - 2026-11-25

### Added

- Alert rules on Linux agent hosts (D-152): evaluated by the agent from its own
  settings, read and edited over `Query::AlertRules` and `Query::SetAlertRules`, and
  delivered from this Mac as inserted alert events sync in, past a per-host floor,
  with late alerts grouped into one catch-up message per host per sync pass.
- `mem.psi` and `cpu.loadavg` join `ALERT_METRICS` for Linux hosts.
- A Utilities sidebar group with Disk space at `/dashboard/disk-space` (D-153).
- Phone pairing on hosts (D-143 to D-145, D-151): Paired devices in Settings, a QR
  with pinned host keys and a single-use P-256 pairing key, approval on the host,
  per-device forced-command keys with a restricted scope, and
  `statglass-agent devices` on Linux.
- The shared session, mirror and dialer code for StatGlass for iPhone
  (`statglass-session`, `statglass-ssh`, `statglass-ipc`, `statglass-mobile`;
  D-140 to D-142, D-146 to D-150). The repository is now a Bun workspace with
  `packages/core` shared by both apps.

### Changed

- Disk drops its Activity | Space switcher; Volumes moves up under Disk I/O, links to
  Disk space and flags low space on boot volumes. `?view=space` redirects.
- Alert value and label display facts come from the schema.

### Fixed

- The Covered tier falls back when minute history was never synced.
- The store decodes only alert rows when reporting inserted alerts and rolls back
  failed usage flushes.
- The sidebar scrolls only its entries and re-places the host pill per breakpoint.

## [0.14.0](https://github.com/steamfield/statglass/compare/v0.13.2...v0.14.0) - 2026-11-24

### Added

- Custom alert rules (D-138): one metric, one comparison and one duration from the
  metrics Rust publishes (`ALERT_METRICS`, `ALERT_LIMITS`), stored in
  `Settings.alerts.rules`, validated in Rust and evaluated by the engine on the
  persisted tick.
- Alert destinations: ntfy and webhooks, kept in `alert-destinations.json` (0600),
  delivered through `/usr/bin/curl` with the request on stdin, with Send test and the
  last outcome per destination.
- A built-in host-offline rule: one notice when a saved host stays unreachable for
  five minutes, one when it returns, counting only time the Mac is awake.
- `statglass-notify` crate owning alert wording and delivery.
- Dashboard page entrance (D-139): the header and each card fade and rise in reading
  order once per page open (`usePageEntrance`), off under Reduce Motion and
  Performance mode.

### Changed

- The Alerts panel moved from Settings to its own Alerts page.
- The CSS `pageEnter`/`data-stagger` row entrance is replaced by `usePageEntrance`;
  `--motion-stagger` is 40 ms, with new `--motion-page` and `--ease-enter` tokens.

### Fixed

- `cookie` 0.18.3 for RUSTSEC-2026-0594.

## [0.13.2](https://github.com/steamfield/statglass/compare/v0.13.1...v0.13.2) - 2026-11-23

### Added

- One shared grouped process table (`ProcessGroupTable`) on Processes, CPU, GPU,
  Memory, Power, Disk, Network and Timeline, with selection, Quit and Force Quit
  everywhere (D-137). Processes groups by app; Command-A selects every group's quit
  targets plus visible members.
- `LiveProcess.app` and `LiveProcess.app_quit`, computed in Rust over the whole batch.
- Recorded app rows map to running processes and are disabled with "Not running"
  when nothing they name runs.

### Changed

- Disk by app drops its By process toggle.
- The running-app map for quit targets samples the full process table every 10 s.

### Removed

- `AppUsage.quit_pids`. `UsageProc.app_main` stays on the wire, unread.

### Fixed

- Recorded by-app cards over a rolling window hold the last answer, open apps and
  selection while the window moves, instead of emptying every 10 s.
- The host switcher menu opens below its trigger.

## [0.13.1](https://github.com/steamfield/statglass/compare/v0.13.0...v0.13.1) - 2026-11-22

### Fixed

- The Hosts reconnect panel truncates a long cause to one line with the full text on
  hover or focus.
- `url` 2.5.9 for RUSTSEC-2026-0592.

## [0.13.0](https://github.com/steamfield/statglass/compare/v0.12.1...v0.13.0) - 2026-11-22

### Added

- Per-route remote connection causes (`name_not_resolved`, `refused`, `no_route`,
  `local_offline`, `tailscale_down`) from SSH stderr and this Mac's interfaces, with
  `route_failures` on `RemoteHostStatus` (D-136).
- Remote retry schedule on `RemoteHostStatus` (`next_attempt_ms`, `attempt`,
  `dialing`, `waiting_for_network`) and the `REMOTE_DIAL_TIMEOUT_MS` constant.
- Hosts reconnect panel replacing charts on cards that aren't live, a page notice while
  this Mac is offline, and **Retry now** with dialing feedback.
- `DockerSnapshot.availability` (unavailable reason, installed runtimes, next attempt,
  launch window), the `docker_launch_runtime` command, and a Containers engine state
  card.
- GitHub star prompt card and feedback entry points in the Help menu, menu bar,
  sidebar and Settings.

### Changed

- Remote sources stop timed redials while this Mac is offline and redial on the next
  network change, with a 60 s fallback.
- Dual-route failures keep both routes' causes (`RemoteError::BothRoutes`) instead of
  one combined string.

## [0.12.1](https://github.com/steamfield/statglass/compare/v0.12.0...v0.12.1) - 2026-11-21

### Added

- Structured remote connection failure kinds (`RemoteError::Timeout`,
  `ConnectionFailureKind` / `RemoteFailureKind`) and durable `synced_through_ms`
  mirror watermarks on `RemoteHostStatus` (D-135).
- Shared `ErrorStateCard` backed by `@steamfield/ui/gif` and `@steamfield/ui/react/gif`,
  with viewport, native window visibility, Reduced Motion, and Performance-mode playback
  gating, offline icon fallback, configured route chips, and sanitized one-click
  diagnostic copy.
- Linux host settings can restart a host's `systemd` agent over SSH
  (`restart_remote_agent`).

### Changed

- Dashboard connection and update notices render below the sticky `PageHeader` inside
  `DashboardBanners`, keeping the 72 px header hairline aligned with the sidebar.
- Offline hosts with saved mirrored history keep metric pages crisp and offer
  **Jump to saved history**, **Switch to This Mac**, **Retry connection**, and
  **Turn on connection**; hosts without saved history and live-only pages render a
  focal error state instead of empty skeletons.
- Sidebar footer, Overview status pill, and Hosts cards surface accurate remote
  disconnection labels instead of `Stale · no new data` or `Connecting`.
- Upgraded `@steamfield/ui` to `~0.6.0` in both the app and `docs-site`.

### Fixed

- Mac app and Linux agent automatically reopen the history store every minute after a
  retryable open failure (such as a full disk or lock) without requiring a reset.
- Fixed SSH error message spacing typos (`hostdid`, `hostsent`) and preserved
  dual-route failure priority when both LAN and Tailscale fail.
- rustix 1.1.6 for RUSTSEC-2026-0486.

## [0.12.0](https://github.com/steamfield/statglass/compare/v0.11.1...v0.12.0) - 2026-11-10

### Added

- The Hosts page is a grid of host cards (D-134). Each shows 10 minutes of CPU and
  memory from mirrored history, the host's vitals (1-minute load against its cores,
  memory pressure, boot volume with the store's low-disk threshold, total network), its
  StatGlass version, and its state with the action that fixes it. While the page is
  visible the controller requests recent rows every 15 s, so cards stay current
  without putting hosts into detail mode.
- Agent update progress is owned by Rust: queued, probing, uploading with an
  approximate byte count, installing, restarting, reconnecting, and the last failure.
  A typed `RemoteHostsChanged` event fires when a rendered status field changes.
- rr jobs: while the Hosts page is visible, the controller reads `/tmp/rr.lock/info.json`
  over each host's SSH alias every 60 s (this Mac reads it locally). The file must be
  a regular file, not a symlink, under 4 KB, and owned by the SSH login. Jobs of one
  run are grouped across hosts, and failing reads back off to 5, 15 and 60 minutes.
- Shared `AlertChip`, `StatusDot` and `TruncatedText` components replace the private
  copies.

### Changed

- Host settings are sectioned on the shared settings rows: Connection, History on this
  Mac, Updates on this host, Remove.
- React Query's focus state follows the window visibility Rust tracks, so every
  polling query stops in a hidden window.
- `HostVitals` carries CPU and memory percent for every host; `RemoteHostStatus` no
  longer duplicates them.

### Fixed

- Reinstalling a saved Mac updates it in place under its own identity, after checking
  the Mac behind the alias is the same one, instead of being refused as already added.
## [0.11.1](https://github.com/steamfield/statglass/compare/v0.11.0...v0.11.1) - 2026-11-10

### Changed

- Dashboard and popover charts draw their frame at once, scan the baseline while
  history loads, and reveal their data once the window is whole (D-133). Rust sends the
  backfill plan ahead of a catch-up's rows, and hiding a window finishes the chunks it
  already promised.

### Fixed

- The tick scroll, number counts, Disk space map and Timeline zoom animate in
  production builds; the minifier writes duration tokens in seconds and they were read
  as milliseconds.
- rusqlite 0.41.1 for RUSTSEC-2026-0459.

## [0.11.0](https://github.com/steamfield/statglass/compare/v0.10.0...v0.11.0) - 2026-11-09

### Added

- The Overview machine header shows load averages (1, 5, 15 min), the thermal state at
  Serious or Critical, and a Network row with copyable local and public addresses, so
  the public address lookup (D-093) also runs while Overview is shown.

### Changed

- Dashboard page headers are pinned to the top of the scrolling page and drag the
  window.
- Overview area charts draw their lines at half the module pages' weight.
- The release DMG asset is `StatGlass.dmg` instead of `StatGlass_aarch64.dmg`.
- The machine header's laptop drawing is redrawn.
- Type sizes, weights, tracking, corner radii and icon strokes come from theme tokens
  in `src/app/styles/theme.css`, so a re-theme no longer edits components. No visual
  change apart from the Disk space map's corner radius (3 px to 4 px).

## [0.10.0](https://github.com/steamfield/statglass/compare/v0.8.1...v0.10.0) - 2026-11-08

0.9.0 was tagged but not published; 0.10.0 includes its signing and release changes.

### Added

- Largest folders on the Overview: the five biggest folders worth cleaning up on this
  Mac's startup disk (Xcode build data, simulators, caches, `node_modules`, models,
  Downloads and so on), from a report you run from the card. The last report is kept
  with its age and a Re-run button; a row shows the folder in Finder (D-132).
- Containers on the Overview, when Docker monitoring is on: the five containers that
  peaked highest over the time range, by CPU or memory, each linking to its page.
- Other hosts on the Overview, once a remote host is saved: each host's live CPU and
  memory or its connection state; a row switches the dashboard to that host.
- An Overview cards menu in the Overview header to hide and show cards. The choice is
  saved.

### Changed

- Releases are signed with a Developer ID under the hardened runtime and notarized by
  Apple, so the DMG opens without approving it in System Settings (D-131). 0.8.1 was
  Developer ID signed without notarization.
- A pushed version tag builds, signs, notarizes and drafts the release on GitHub's
  standard macOS runner; `scripts/release.sh cut` and `publish` drive it.

## [0.8.1](https://github.com/steamfield/statglass/compare/v0.7.0...v0.8.1) - 2026-11-08

0.8.0 was tagged but not published; 0.8.1 includes its changes, with Battery, Events and
Apps flowing into the Overview's card grid instead of a separate row that left gaps.

### Added

- Overview cards chart their module's history over the dashboard's time range, with the
  range control in the Overview header (D-129).
- A second Overview row: Battery (charge over the range, time remaining, health, cycles,
  battery power), Events (detector events in the range, each opening Timeline on that
  moment) and Apps (top apps by CPU, memory, GPU or energy over the range) (D-130).

### Changed

- Overview cards put the live reading in the header and three or four facts under the
  chart; the ring gauges and bars are gone. Memory pressure warnings show as a header chip.
- Network and Disk list upload or read first, matching their charts.
- The popover and the Battery page share one wording for time remaining and time to full.
- Each module page's lead chart is defined once and shared with its Overview card.

## [0.7.0](https://github.com/steamfield/statglass/compare/v0.6.2...v0.7.0) - 2026-11-07

0.6.2 was tagged but not published; 0.7.0 includes its changes.

### Removed

- The battery hours view and its `battery_hours` command; Battery's range history
  replaced it.

### Changed

- Timeline lanes default to °F before settings load, like the rest of the app.
- History commands reject an empty time range (start not before end). Four commands that
  accepted one (usage series, usage by app, network by app, series stats) now refuse it.
- Charts and tables stop showing the previous answer once what they show changes: another
  container's history, or a longer or shorter window.
- A failed history reset or history clear no longer leaves its button stuck.
- Keyboard focus holds row order on every live table (Processes, Network apps, Interfaces,
  cgroups, Disk processes, Containers and the per-app usage cards); the usage cards also
  hold on hover. A mouse click no longer freezes order once the pointer leaves.
- Container project groups come from the table's grouping model; markup, collapse and
  `?collapsed=` are unchanged.
- Host, update and cleanup confirmations no longer close on an outside click or Escape
  while their action runs.
- Module absence text names the actual host ("this host", a remote host's name) instead
  of "this Mac", and says when a module isn't in this edition.
- One crosshair look on every chart; resolution labels read the same everywhere
  ("10 s avg"), and container clocks no longer follow the system locale.
- The selected range in network and disk bars uses the shared selection veil.
- Disk I/O x ticks end at "now" and follow the shared axis rule; popover network bars
  stop rescaling every second.
- Container comparison gap bands and history details use Rust's coverage labels; points
  inside a collection or metrics gap no longer count as measured. A container whose stats
  read fails only breaks its own line; the engine total no longer repeats stale values for
  containers it couldn't measure, and History details explains the gap. Waking the Mac from
  sleep no longer records a clock change.
- Docker history stays readable however many interruptions a container records (the
  history database upgrades to schema 9 on first launch).
- The Timeline range control and Containers' history toolbar share one control; the
  Docker popover card uses the module card shell.
- Chart descriptions for screen readers change at most every 10 seconds instead of every
  tick, and heat-matrix descriptions spell out their resolution ("15-minute average").
- "Show as table" for Timeline lanes and container comparisons is one table: oldest
  first, min, avg and max in their own sortable columns, gap rows last, and times with
  seconds when buckets are shorter than a minute.
- The popover GPU stream shows its ceiling and window labels like CPU.
- Disk processes search matches PIDs and ports by their leading digits, like Processes;
  a PID substring ("40" for 1840) no longer matches.
- Informational lines stop announcing as alerts; status and error lines share one size.
- Module history charts share one y-axis treatment (ticks in the gutter) and five x ticks.
  Swap and Used memory gain gutter ticks in place of the corner label, the battery chart
  gains a percent grid and a live label, and Swap gains a selection summary.
- Chart labels share one span wording ("last 15 minutes" or "selected dates").
- The popover power sparkline stops rescaling every second. Container history fits its axis
  like the comparison chart and gains a 0 tick.

## [0.6.2](https://github.com/steamfield/statglass/compare/v0.6.1...v0.6.2) - 2026-11-07

### Changed

- Every dashboard table sorts through one shared table layer (TanStack Table), and every
  value column sorts by default. The first click sorts descending, or ascending for text,
  and a second click flips the order. Missing readings sort last in both directions, ties
  keep a stable order, and live tables hold their order while the pointer is over them.
- Containers and storage sort in both directions. The containers page keeps the direction
  in its URL (`&dir=`), and Image, Ports, State and Restarts are sortable.
- Remainder rows (Other apps, protocol overhead, N others, smaller items, unaccounted
  space) stay below the sorted rows. Other APFS volumes in the Disk space view sort among
  the folders.

### Added

- The Interfaces, Volumes, Disk space, Largest files and Disk processes tables are
  sortable. Disk processes sort the full list before the top-10 cut and search.

## [0.6.1](https://github.com/steamfield/statglass/compare/v0.5.0...v0.6.1) - 2026-11-04

0.6.0 was tagged but not published: its build dropped a list's data too early, so
Back from a container's detail lost the list's scroll position. 0.6.1 is the same
release with that fixed.

### Changed

- StatGlass uses far less memory. The popover no longer makes the WebKit GPU process
  hold about 250 MB while it is open: the whole app measured about 170 MB with the
  popover open, from about 420 MB. A closed dashboard is released after 10 seconds
  instead of 5 minutes, so closing it brings the app back to about 170 MB within
  seconds instead of holding 450 MB for 5 minutes. History the dashboard no longer
  shows is dropped after 30 seconds instead of 5 minutes, and history reads keep
  fewer database connections open.

### Added

- `statglass` commands accept a local date and time for `--from` and `--to`
  (`2026-11-03 15:00`, or `2026-11-03` for midnight) in this Mac's timezone.
- `statglass events --summary` counts a range's events per kind, with the processes
  named most often and a count per day.
- `statglass history` reports the width of each point slot and prints a "no data"
  row for empty slots.

### Fixed

- A remote host's last minutes not yet synced are labelled not synced instead of no
  data.
- A mistyped series label (`disk.read{dev=disk9}`) is an error with the closest
  stored series suggested, instead of an empty answer.
- Text output dates every time when a range reaches past today, and `top` says
  whether it shows average CPU or peak memory.

## [0.5.0](https://github.com/steamfield/statglass/compare/v0.4.1...v0.5.0) - 2026-11-03

### Added

- A bundled, read-only `statglass` command-line tool for agents and scripts. It
  answers `hosts`, `now`, `metrics`, `history`, `events` and `top` for this Mac and
  remote hosts, with JSON, agent and human output, an error envelope with a next step
  and stable exit codes, `schema` for JSON Schemas, `doctor`, and `skill install`.
  It asks the running app over an owner-only socket and never writes.
- Settings → Command line: an "Allow command-line access" toggle (on by default),
  installing or repairing the `~/.local/bin/statglass` link, and the skill install
  command.

## [0.4.1](https://github.com/steamfield/statglass/compare/v0.4.0...v0.4.1) - 2026-11-03

### Fixed

- The Linux agent's memory stays bounded on hosts that start many short-lived
  processes while a dashboard is open. Recent usage buckets leave memory once they are
  saved, and saved container buckets no longer stay for the full hour. Before, the
  agent could exceed its service memory limit and be killed by systemd-oomd.

## [0.4.0](https://github.com/steamfield/statglass/compare/v0.3.2...v0.4.0) - 2026-11-03

### Changed

- Kelvo is renamed to StatGlass. The app, Linux agent, bundle identifier, data and
  log paths, services and release files use the new name. StatGlass installs beside
  Kelvo, does not import its settings or history, and does not replace it through the
  updater.

### Fixed

- A remote host that fails to connect shows a notice with Retry connection, Open
  Hosts and diagnostics, and dashboard render errors keep the sidebar with retry and
  host navigation.
- A never-connected host shows Connecting and keeps its charts empty until real
  samples arrive, instead of reporting a 0 s cadence.
- A remote Mac with a locked or idle display keeps streaming to the controller. The
  controller applied the remote display-idle flag to its own stream delivery.

## [0.3.2](https://github.com/steamfield/kelvo/compare/v0.3.1...v0.3.2) - 2026-11-01

### Added

- Each host on the Hosts page shows the Kelvo version it runs and, when it is
  behind, the version this Mac can install, with a link to the release notes. An
  offline host shows the version it last reported.
- When hosts are behind this Mac, the Hosts sidebar entry shows a count and
  dashboard pages show a dismissible notice linking to Hosts. If this Mac has its
  own update pending, the notice asks to update this Mac first.
- Update all pushes the update to every reachable Linux host in turn, after a
  confirmation that lists them, and reports one result list.

### Fixed

- A host whose Kelvo version is too old to connect now shows its version and can
  be updated from its row.
- Dashboard pages animate in section by section again.

## [0.3.1](https://github.com/tryopendata/kelvo/compare/v0.3.0...v0.3.1) - 2026-10-30

### Fixed

- Recorded app usage no longer stores per-process detail for idle processes, which
  made history grow by roughly 80 MB a day. Under a small size limit that growth
  trimmed all older history, including resource charts, back to the last day.
  Processes are kept when they use at least 0.1% of a CPU core, any GPU, or at
  least 100 MB of RAM. App totals still include every process.
- When history is over the size limit, Kelvo now removes the oldest process
  details and recorded app usage first, and trims resource chart history only if
  that is not enough.

### Changed

- Reduced live-chart animation work by removing forced layout reads and keeping
  chart motion on separate drawing layers. Sampling and history detail are unchanged.
- Reused app identity lookups within each historical usage bucket, reducing
  repeated database work for helper processes.

## [0.3.0](https://github.com/tryopendata/kelvo/compare/v0.2.0...v0.3.0) - 2026-10-26

### Added

- Automatic installation of signed releases on Macs and Linux hosts, with
  per-host controls and update results. Macs wait until interactive windows are
  closed; Linux agents update independently through systemd.
- Timeline range selection, animated zoom and Back navigation, shared with module
  charts, plus focused event annotations.
- Recorded app usage for historical ranges, with top-ten app groups, expandable
  process details and comparison with the previous interval. Groups can be sorted
  by CPU, GPU, RAM, estimated CPU power or network usage.
- Saved compact popover cards, individual collapse controls and Collapse all /
  Expand all. The popover resizes to fit its content.

### Changed

- Stored app attribution and coverage alongside resource history, with older
  intervals kept at progressively coarser resolution. App attribution starts
  recording after the upgrade; earlier unrecorded app usage is unavailable.
- Raised the default history size limit to 750 MB. Existing valid saved limits
  are preserved; retention still depends on recorded activity and the size cap.

### Fixed

- Temperature defaults now follow macOS regional preferences while preserving
  saved choices. Battery history respects the module toggle, and unavailable
  Battery routes return to a supported page. ([#1](https://github.com/tryopendata/kelvo/issues/1))
- Memory pressure, usage and swap sections now use the full content width.
- Short and ongoing pauses no longer cover charts with prominent captions;
  pause details remain available on hover and keyboard focus.
- Historical selections retain their dates as live data arrives, recover after
  failed reads, and survive returning from container details.

## [0.2.0](https://github.com/tryopendata/kelvo/compare/v0.1.0...v0.2.0) - 2026-10-25

### Added

- Linux host monitoring over SSH, with bundled x86_64 and aarch64 agents, systemd
  installation, updates, removal and identity re-pairing.
- Linux CPU, memory, disk, network, hardware sensor, battery and power collectors
  where available, plus cgroup service and container monitoring.
- Remote per-app history and disk space reports.
- Rolling and fixed date ranges across module charts, with selection summaries.
- On-demand disk space reports with a drillable treemap.
- Per-app power draw lines and thermal zone history.

### Fixed

- Updated TLS certificate verification, Tokio, Vite and the test DOM dependency
  to resolve dependency audit findings.

- Remote feed replacement, reconnects after sleep, backoff and agent restarts.
- Loading stored remote history into live charts and preserving disk selections
  through process navigation.
- Linux agent memory accounting, stable sensor naming and counter reset handling.
- Repeated rendering in power, container and app usage views.
- Hidden volume heading layout and accessibility coverage.

## [0.1.0](https://github.com/tryopendata/kelvo/releases/tag/v0.1.0) - 2026-10-16

- First downloadable Apple Silicon release for macOS 26 or later.
- CPU, GPU, memory, power, sensors, network, disk, battery and process monitoring.
- Local history, Timeline, heatmaps, CSV export and alerts.
- Optional local Docker and remote Mac monitoring.
- Ad-hoc-signed DMG and signature-verified in-app updates.
