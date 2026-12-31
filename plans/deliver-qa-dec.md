# December manual QA fixes

Skill: deliver. Profile: deliver. On resume, re-read shared/lane-dag.md before anything else.
plan_graph: /Users/riley/.codex/plugins/cache/claude-essentials/ce/6.4.1/shared/scripts/plan_graph.py
Started: 2026-12-31. Timebox: none. Landing branch: deliver/qa-dec.
Gate: `make check bindings-check` plus mobile and site checks and release hooks.
Runner: `timeout 1200 rr run --host m4-mini '...'` or m1-mini for scoped tests. Native hooks run locally.
Worktree setup: `bun install --frozen-lockfile`.

Status: Implementation and review complete.

## Spec

Fix #19 through #26 on 3f7d67fc. Make absent measurements clear to people and agents. Preserve actual values and the existing hardware, history and error boundaries. No new settings or changes to collection policy, stored formats or remote protocols. Cut v0.18.4 after the approved merge. Use Codex Astra for every lane and review as requested.

## Contracts

The private CLI events answer and summary carry known host-wide gaps using GapDto. A missing field from an older app means unknown coverage. Preserve existing JSON fields, errors and exit codes. Keep the requested event range. Source capabilities and app coverage are distinct in Rust. Screens consume existing module states. Each lane owns its own regression fixtures. No shared dependencies or new cross-lane APIs.

## Phases

### Phase 1: Reliable host and interval reporting
Scaffold: 89ba9511
Tag: qa-dec-phase-1

Demo: inspect a Linux GPU and Mac mini, follow iPhone pairing and privacy instructions, compare CLI events with history across a sleep and a quiet period.

| Lane | Size | Owns files | Reads | Tests | Model | Status | Branch | Done when |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| a | M | crates/statglass-query/, src-tauri/src/query/, src-tauri/src/query.rs, crates/statglass-cli/ | contracts, src-tauri/src/query/history.rs | | opus | merged | t3/query-gap-truthfulness | events, guides and time ranges agree |
| b | M | crates/statglass-collect/src/macos/, crates/statglass-store/src/usage/, crates/statglass-store/tests/, crates/statglass-engine/src/durable_usage/ | contracts, crates/statglass-schema/src/durable_usage.rs | | opus | merged | t3/battery-usage-qa | hardware and app coverage are accurate |
| c | M | src/app/routes/dashboard/gpu/, src/app/linux-host.test.tsx, src/app/routes/onboarding/, apps/mobile/src/pairing/help/, apps/mobile/test/pairing/, docs-site/src/pages/index.astro, docs-site/src/content/docs/privacy.md | contracts, src/app/components/module-page.tsx | | opus | merged | t3/linux-gpu-pairing-privacy | GPU, privacy and pairing match reality |

#### Lane a brief

Fix #19, #25, #26. Query stored host gaps, clip to requested window and merge touching spans. Include remote known unsynced periods where appropriate. Exclude module-only gaps. Preserve kind filters, unreadable counts and events in partially covered ranges. Read failures propagate. Carry gaps into events summary, schema and bounded CLI text. Distinguish older replies from confirmed quiet intervals. Use seconds for collapsed nonempty headers in events, top and history. Describe retention truthfully for entire and partial windows. Correct guides, skill reference source, help and recovery for Docker/Podman selectors and 10 s tiers depending on availability.
Test cases and mutations: mixed host/module gaps vs dropping gaps, summary vs list and old reply, quiet and partially covered periods, retention boundary vs always claiming clamped, same-minute endpoints vs truncation, invalid kind examples and missing tier. Run filtered cargo test for statglass-query, statglass-cli and statglass query::tests. Review: lane (public CLI contract).

#### Lane b brief

Fix #23 and #24. Check macOS Battery::probe against real desktop IORegistry properties. Reject absent internal batteries despite placeholder service. Keep laptop fallback and AC/full behavior. In usage figures preserve source support for apps lacking network facts, with accurate row completeness and measured time. Keep unknown distinct from measured zero and unsupported. Check all resources and UI projection. No new stored format.
Test cases and mutations: desktop placeholder vs service alone, full laptop and fallback, missing app facts vs clearing source support, partial, complete, zero and unsupported data. Run scoped cargo tests for battery and usage.

#### Lane c brief

Fix #20, #21, #22. Disclose on-demand public IP lookup by each host through ipify in onboarding, website and desktop privacy docs, including independence from updates. Correct iPhone setup to Access, iPhones, Pair iPhone with remote monitoring prerequisite. Use existing GPU module state on unsupported Linux, preserve navigation, supported charts and available history. Avoid invalidating genuine loading, missing samples or host changes.
Test cases and mutations: unsupported GPU with no drag hint vs chart always mounted, supported Mac still interactive, old pairing path and exclusive update claim. Update obsolete presentation assertion. Run scoped desktop Vitest and mobile Jest and typechecks.

## Log

The manual issue critique retained all ten observations grouped in eight issues. Model column records the deliver complexity class. All work uses gpt-6.3-astra.

Plan critique adopted after checking page.rs, watermark.rs, query.rs and module-state.ts. Use the M1 stream for mirrored event coverage, including known holes and lag behind S10. Missing metadata is unknown. Never discard events before the first metric bucket. Describe retention accordingly. Missing per-app measurements must be incomplete, distinct from a wholly absent app. Both Mac16,10 and Macmini9,1 returned BatteryInstalled = No on a placeholder service. Distinguish missing property from explicit false. Preserve disabled GPU history and supported host switches. Use m1-mini for Rust and m4-mini for frontend because m4-mini lacks Cargo.

Lane b passed 30 scoped tests on the M1 mini, including a live NotPresent probe. The M4 mini also publishes BatteryInstalled = No. A laptop on AC retains its internal battery. In the mixed-app fixture the source stays supported, a row with no network facts has no value, and a measured zero stays zero.

Lane c passed 32 desktop tests, 3 scoped mobile tests and the full mobile check (982 Jest cases and an iOS export). On an iPhone 17e simulator the setup path wraps in light and dark appearance, and the text scrolls above fixed actions at accessibility sizes. A debug warning about overlapping navigation effects appeared in the development build. At 820 × 566, onboarding fits in both themes with updates off. In the desktop mock the unsupported GPU page matches the Overview notice without chart controls. Switching back to This Mac restores the slider. The no-battery route opens Overview and retains Power & Sensors. The gallery and popover still show normal supported cards. A related blog post repeated the exclusive network claim, so it now explains the same lookup as the privacy guide. The first site run lacked the demo target. After building the mock app, all 252 site tests passed and Astro built 39 pages.

Lane a review found that a mirror can report pending pages before its first durable minute. Reproduced with a catching-up mirror. The fix takes the known M1 spans in that case and leaves the sync timestamp unknown. Once a minute is durable its tail already includes the remaining holes. The new regression failed against 3c1f7833 with an empty list. With six days of synthetic history, events and summary both preserved five events beside a gap and distinguished 45 minutes without recording from 15 minutes with 100% measured CPU. Text and JSON ranges agree, including top's whole buckets. An older Mac app returned unknown coverage. The documented selector matched six Docker series on a connected Linux host and a 12-hour read returned 10-second buckets. Installing the project skill twice left both files unchanged on the second run.

Final Astra review found no blockers. Its follow-up reproduced on 31e87081 when a gap started and ended in one second. Headers and gap lines now use the same fallback to distinct timestamps. The regression failed before the change and both CLI suites passed afterward (56 tests). No findings rejected.

Fix review confirmed the timestamp correction and found no regressions. Replayed the subsecond interval against a running Mac app, then passed the CLI scenarios again. The source for the completed phase is 714e0617. The repository runs the combined native, bindings and performance gate once through the release push. The release workflow requires approval for signing. iPhone distribution is separate.

## Follow-ups

None.
