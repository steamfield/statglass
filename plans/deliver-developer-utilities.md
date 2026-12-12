# Developer utilities on Mac

Skill: deliver. Profile: deliver.
plan_graph: /Users/riley/.claude/plugins/marketplaces/claude-essentials/plugins/ce/shared/scripts/plan_graph.py
Started: 2026-12-12. Timebox: none. Landing branch: deliver/developer-utilities.
Gate: `make check bindings-check` plus relevant Playwright journeys, architecture and release gates. Filtered tests: `bun run test -- src/app/routes/dashboard/disk-space`, `cargo test -p statglass-collect disk_space`. Typecheck: `bun run typecheck`.
Runner: plain commands.
Worktree setup: `bun install --frozen-lockfile`.

## Spec

Implement [Ports](developer-monitoring/ports.md), [Developer files](developer-monitoring/storage.md)
and [Disk space U1–U4](developer-monitoring/disk-experience.md) on This Mac. Keep remote and
existing app tables intact. Exclude Trash, Projects and host comparison. Errors stay visible,
incomplete measurements do not imply zero, data is report- or window-scoped and transient.

## Contracts

The landing branch owns command registration, generated bindings, transport, mock and
Ports UI. Separate native modules supply listener snapshots and
finished scan summaries. Preserve wire payloads and current background behavior.
Screen layout follows [wireframes](developer-monitoring/wireframes.md) and existing controls.

### Phase 1: Developer utilities

Scaffold: 8192355831eabb02b9d760a2ee7903f8dcbdf43c

Demo: `bun run dev:fast`, open Processes and choose Ports, scan Disk space twice, inspect Developer files and return to Contents.

| Lane | Size | Owns files | Reads | Tests | Model | Status | Branch | Done when |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| a | L | crates/statglass-collect/src/macos/listeners/, crates/statglass-collect/src/macos/listeners.rs, crates/statglass-collect/src/macos/libproc.rs, crates/statglass-collect/src/macos/ports.rs | ports.md | cargo test -p statglass-collect ports | codex | merged | t3/macos-listening-ports | local endpoints and checkout details verified |
| b | L | crates/statglass-collect/src/disk_space/, crates/statglass-collect/src/macos/space.rs, crates/statglass-engine/src/disk_space.rs, crates/statglass-engine/src/disk_space/ | storage.md | cargo test -p statglass-engine disk_space | codex | merged | t3/developer-disk-utilities | complete comparable summaries and safe reveal |
| c | L | src/app/routes/dashboard/disk-space/, src/app/hooks/use-disk-space.ts, tests/e2e/disk-space.spec.ts | disk-experience.md | bun run test -- src/app/routes/dashboard/disk-space | codex | merged | t3/disk-space-developer-utilities | navigation, restore, feedback and folder changes |

#### Lane a brief

Implement P1/P2 typed platform reads. Test loopback TCP v4/v6, deduplication, missing permission versus no listener, PID reuse, bounded checkout metadata and exact port filters. Leave shell actions and Docker to landing.

#### Lane b brief

Implement S1–S3 and U1, U2, U4 data. Test folded children, hard links in both orders, nested checkouts, cancel, changed scope, stale handles, truncation and denied reads. No remote collection or persistent metadata.

#### Lane c brief

Implement U1–U4 in the existing report. Test changed IDs, cancellation, navigation during scanning, folder fallback, largest file Back, keyboard and stale clipboard results. No file mutations. Render the Developer files table for completed local reports.

## Log

Base 4b043685. The original feature packs were critiqued before their technical expansion.
The user authorized merge, push and release. Preserve unrelated checkouts.

## Follow-ups

## Contract review

Codex review accepted all seven points. Lane b owns retained resolution and stable
folder identity across settlement. Lane c owns all Disk space UI, including the
Developer files tab and placeholder guards. Landing supplies the typed transport
before c, invalidates comparison state on host switches and verifies publication
uniqueness from Docker inventory. The scaffold registers listener modules and
the engine re-export. Codex handles every lane at the user's request.
