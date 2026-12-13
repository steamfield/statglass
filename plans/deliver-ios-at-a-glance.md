# Plan: iPhone at a glance

Skill: deliver. Profile: deliver. On resume, re-read shared/lane-dag.md before anything else.
plan_graph: /Users/riley/.codex/plugins/cache/claude-essentials/ce/6.3.2/shared/scripts/plan_graph.py
Started: 2026-12-12. Timebox: none. Landing branch: deliver/module-entrance.
Gate: `make mobile-check && make check bindings-check`. Filtered tests: `bun run --cwd apps/mobile test -- --runInBand <path>`. Typecheck: `bun run --cwd apps/mobile typecheck`.
Runner: plain commands.
Worktree setup: `bun install --frozen-lockfile`.

## Spec

Deliver [the reviewed RFC](../plan/rfc-ios-at-a-glance.md) as one integrated phone release. Its sections 3–8 define behavior, error states, entry points, cancellation and acceptance cases. Keep Mac visuals, native touch and no new transport or package. Use existing rollback, trust and retry policies.

## Contracts

PhoneSettings owns hiddenCards, demoHostOrder, openLastHost, lastHost and dismissed hints (Switch, Card, Host, Chart). Restore each independently. Preserve normal host order. Existing ReorderList owns gestures. The driver owns HostPager, header, launch, pairing, documentation and integration. The stack reports pickup through the dashboard context. No lane writes generated code.

## Phases

### Phase 1: Inspect and arrange machines on iPhone
Scaffold: 042458be991037e8d5298ec50f87ea2438b09197
Tag: ios-at-a-glance-phase-1

Demo: Try demo hosts, drag a host, switch machines, move and hide a card, inspect and pin a reading.
Test cases: RFC §8 slices 1–4, including all presentation states in §4, plus invalid settings, conflicting orders, empty roster, disappearing destination, stale drop, dismissal, persistence and rollback.

| Lane | Size | Owns files | Reads | Tests | Model | Status | Branch | Done when |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| a | M | apps/mobile/src/ui/reorder-list.tsx, apps/mobile/src/ui/reorder-row.tsx, apps/mobile/src/hosts/hosts-list.tsx, apps/mobile/src/hosts/host-drag.tsx, apps/mobile/src/settings/host-settings.tsx, apps/mobile/src/data/hosts-list.ts, apps/mobile/test/ui/, apps/mobile/test/hosts/hosts-list.test.tsx, apps/mobile/test/settings/hosts.test.tsx | RFC §3 | | codex | merged | deliver/module-entrance | Hosts drag and VoiceOver persist |
| b | M | apps/mobile/src/hosts/host-row.tsx, apps/mobile/src/hosts/row-model.ts, apps/mobile/src/hosts/row-context.tsx, apps/mobile/src/host/host-page.tsx, apps/mobile/src/host/connection-pill.tsx, apps/mobile/src/data/live.ts, apps/mobile/src/data/live-stream.ts, apps/mobile/src/data/live-subscription.ts, apps/mobile/src/data/host-sparkline.ts, apps/mobile/src/data/last-update.ts, apps/mobile/test/hosts/host-row-layout.test.tsx, apps/mobile/test/hosts/row-range.test.tsx, apps/mobile/test/data/, apps/mobile/test/connection/ | RFC §4 | | codex | merged | deliver/module-entrance | Trusted freshness and exception hierarchy |
| c | M | apps/mobile/src/module/, apps/mobile/src/data/module-series.ts, apps/mobile/src/data/history.ts, apps/mobile/test/module/, apps/mobile/src/widgets/, apps/mobile/test/widgets/ | RFC §5 | | codex | merged | deliver/module-entrance | Fixed readout and labeled previews |
| d | M | apps/mobile/src/host/card-stack.tsx, apps/mobile/src/host/dashboard-editor.tsx, apps/mobile/src/host/dashboard-order.ts, apps/mobile/src/cards/, apps/mobile/test/host/card-stack.test.tsx, apps/mobile/test/cards/ | RFC §6 | | codex | merged | deliver/module-entrance | Direct module drag and visibility |

#### Lane a brief
Implement RFC §3 machine drag through HostsList, useHosts and Settings. Validate cancellation on interruption and roster changes, single-row suppression, stationary release, offscreen IDs and demo isolation. Tests must fail on stale drop or lost viewability. Preserve existing nested clients.

#### Lane b brief
Implement §3 readings and §4. Share row presentation and announcements, track receipt on live callbacks only. Invalidate on all listed transitions. Mutate alarm precedence, age renewal and host identity in tests. Dashes for untrusted values.

#### Lane c brief
Implement §5 across module and network plots. Test premature pinning, shifting bounds, a stale preview winning, history failure hiding a good ring and empty data. Avoid caching in queries.

#### Lane d brief
Implement §6 dashboard controls. Verify Power/Battery combinations, unavailable actions, hidden order, cancelled changes and restore. Never reorder hidden cards or affect unrelated preferences.

## Log

The RFC already received an Astra critique. Use Codex for all implementation and review. Preserve the existing delivery checkout and prior UX work.

The four Codex lanes shared the delivery checkout and landed together in `f80b556e` after the settings scaffold. The landing page and guides came from a separate Codex checkout and merged at `8dcfa329`. Shared commits prevent attributing individual file changes to a lane by Git ancestry. Review covered the combined change.

Accepted all 13 review findings. Restore the selected page on a rejected swipe, reconcile native pairing before Continue, cancel a removed pairing destination, keep stationary actions on the sole card, and test last-machine storage through demo, restart and removal. Track live frame identity separately from display receipts in the shared session so equal timestamps cannot extend the watchdog. Keep backfill available to plots while waiting for a live frame, require a new sample after pause and show actionable history failures alongside a usable ring. Cap scrolling during web drags, restore offsets across disconnected hosts and test intermediate and downward moves.

The iPhone 17e simulator showed both direct drags, the picker, restored order on restart, chart pinning and the dashboard editor. Compared with the Mac popover, dashboard and gallery. The phone keeps its native large title and sheets, a right-side density control for thumb reach, and two columns of supporting readings to fit a narrow screen. At accessibility sizes the editor title moves above the action row. The site uses simulated readings, session-only ordering and CPU detail as its interactive example.

The Codex fix review confirmed all 13 findings and caught two issues introduced by changing the demo to 15 minutes. At `213efab8` each Network direction shows 60 averages of 15 samples and the chart labels announce 15 minutes. Measured all 120 bars at more than 2.7 CSS pixels wide in Chromium and WebKit at a 375 px viewport. The dashboard geometry test waits for the exact 16 px gap after the entrance settles.

The combined change passed the plan checker against the mobile and site directories, the shared session and the shell test. The mobile gate ran 36 tooling tests, 943 Jest tests in 102 suites, the Expo export, 20 doctor checks and the single React check. A concurrent run timed out in screen demand. The complete rerun passed. Site lint, Astro check, 39 pages and 252 tests passed. The first full browser run passed 623 cases. All five WebKit failures passed in isolation and all 628 cases then passed together in 3.6 minutes.

For source revision [213efab8](https://github.com/steamfield/statglass/commit/213efab826306b44c280fac4abfe00f2be82f082), the local push hook passed 2,391 Rust tests (74 ignored), 3,325 frontend tests, generated binding checks and all 16 production browser performance cases. The Rust performance suite was outside the changed paths. The 20-second popover and Overview samples used 3.23 and 8.08 ms of main-thread time per second respectively, with no long tasks. Jest warned about a worker during shutdown. A separate run with open-handle detection passed all 27 tests in the navigation, card stack and sheet suites and exited cleanly.

[Hosted checks for the source revision](https://github.com/steamfield/statglass/actions/runs/49075933747) passed all required jobs. The Linux run recorded 1925 passing and 51 ignored tests. The six browser groups passed 625 cases directly and three on retry (process selection, alert editing and Timeline event focus). The frontend and mobile jobs passed 3,325 and 943 tests respectively. These results precede the documentation-only update.

## Follow-ups

Five-person usability study and physical-device haptics require people and hardware. Verify VoiceOver focus and recovery against a paired Mac on device before release.

The [frontend audit](https://github.com/steamfield/statglass/actions/runs/49075933747/job/150959849838) flagged cross-spawn and css-what. The [Rust audit](https://github.com/steamfield/statglass/actions/runs/49075933747/job/150959849959) reported RUSTSEC-2026-0662, RUSTSEC-2026-0649, RUSTSEC-2026-0650, RUSTSEC-2026-0659 and yanked versions. Both jobs are advisory. No manifest or lockfile changed. The [release maintainer](../.github/dependency-audits.md) still needs to assess reachability and remediation before release.
