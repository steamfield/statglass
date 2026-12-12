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
Tag: developer-utilities-phase-1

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

### Integration and review

The native branches started at `81923558`. The UI branch started at `ac155737` after
the shell, generated commands and mock report lookups were available. All three
ownership checks passed after correcting the directory separators in this plan.
The three implementation commits were `aa5a26cc`, `084bd8c0` and `f3fae732`.
The landing work in `d55d69c9` added the Ports view, local command lifecycle, Docker
join and comparison of verified folders outside omitted subtrees. The header keeps the
view switch beside the title so swapping controls leaves the switch in place.

The Codex review identified five issues. `f9f31bd6` limits in-flight directory evidence,
marks incomplete totals as lower bounds, verifies a proxy’s publication for every
action, resolves both orders of dual-stack bindings and restores comparisons on ordinary
folder navigation. All five findings were accepted. The second review found no blockers.

The final local journeys covered light and dark themes, narrow layouts, keyboard
navigation, clipboard feedback, restoration and process selection. The gallery and
neighboring tables were compared with the browser mock. The 36 Playwright cases
passed in Chromium and WebKit. The iPhone gate passed 883 tests, export and 20 Expo
Doctor checks after the dependency alignment in `818b2686`.

The local phase tag `developer-utilities-phase-1` marks `f9f31bd6`.
`make check bindings-check` passed with 2,391 Rust tests (74 ignored), 3,325 desktop
and core tests and current generated bindings. The isolated restart acceptance passed
ordinary, background and remote-setup launches.

## Follow-ups

- Exercise real Docker Desktop and OrbStack publications and run the five-person checkout task.
- Leave linked worktree branches unknown when a Git pointer cannot be verified. The working directory remains visible.
- Keep Trash, Projects and host comparison in their separate proposals. No file mutation shipped here.


## Contract review

Codex review accepted all seven points. Lane b owns retained resolution and stable
folder identity across settlement. Lane c owns all Disk space UI, including the
Developer files tab and placeholder guards. Landing supplies the typed transport
before c, invalidates comparison state on host switches and verifies publication
uniqueness from Docker inventory. The scaffold registers listener modules and
the engine re-export. Codex handles every lane at the user's request.
