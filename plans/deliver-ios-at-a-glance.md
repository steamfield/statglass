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

Demo: Try demo hosts, drag a host, switch machines, move and hide a card, inspect and pin a reading.
Test cases: RFC §8 slices 1–4, including all presentation states in §4, plus invalid settings, conflicting orders, empty roster, disappearing destination, stale drop, dismissal, persistence and rollback.

| Lane | Size | Owns files | Reads | Tests | Model | Status | Branch | Done when |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| a | M | apps/mobile/src/ui/reorder-list.tsx, apps/mobile/src/ui/reorder-row.tsx, apps/mobile/src/hosts/hosts-list.tsx, apps/mobile/src/hosts/host-drag.tsx, apps/mobile/src/settings/host-settings.tsx, apps/mobile/src/data/hosts-list.ts, apps/mobile/test/ui/, apps/mobile/test/hosts/hosts-list.test.tsx, apps/mobile/test/settings/hosts.test.tsx | RFC §3 | | codex | pending | | Hosts drag and VoiceOver persist |
| b | M | apps/mobile/src/hosts/host-row.tsx, apps/mobile/src/hosts/row-model.ts, apps/mobile/src/hosts/row-context.tsx, apps/mobile/src/host/host-page.tsx, apps/mobile/src/host/connection-pill.tsx, apps/mobile/src/data/live.ts, apps/mobile/src/data/live-stream.ts, apps/mobile/src/data/live-subscription.ts, apps/mobile/src/data/host-sparkline.ts, apps/mobile/src/data/last-update.ts, apps/mobile/test/hosts/host-row-layout.test.tsx, apps/mobile/test/hosts/row-range.test.tsx, apps/mobile/test/data/, apps/mobile/test/connection/ | RFC §4 | | codex | pending | | Trusted freshness and exception hierarchy |
| c | M | apps/mobile/src/module/, apps/mobile/src/data/module-series.ts, apps/mobile/src/data/history.ts, apps/mobile/test/module/, apps/mobile/src/widgets/, apps/mobile/test/widgets/ | RFC §5 | | codex | pending | | Fixed readout and labeled previews |
| d | M | apps/mobile/src/host/card-stack.tsx, apps/mobile/src/host/dashboard-editor.tsx, apps/mobile/src/host/dashboard-order.ts, apps/mobile/src/cards/, apps/mobile/test/host/card-stack.test.tsx, apps/mobile/test/cards/ | RFC §6 | | codex | pending | | Direct module drag and visibility |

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

## Follow-ups

Five-person usability study and physical-device haptics require people and hardware.
