# Plan: remote hosts stay reliable and readable from far away

Skill: deliver. Profile: deliver. On resume, re-read shared/lane-dag.md before anything else.
plan_graph: /Users/riley/.claude/plugins/cache/claude-essentials/ce/6.3.2/shared/scripts/plan_graph.py
Started: 2026-12-23. Timebox: none. Landing branch: deliver/remote-reliability.
Gate: `make check`. Filtered tests: `cargo test -p <crate> <name filter>`, `bun run test -- <path>`, `bun run --cwd apps/mobile test -- <path>`. Typecheck: `cargo check --workspace --all-targets`, `bun run typecheck`.
Runner: plain commands. Rust commands are prefixed with `CARGO_TARGET_DIR=/private/tmp/claude-501/-Users-riley-Projects-statglass/8e757a27-06a9-4909-bf32-0b61ec2c6908/scratchpad/target` so lanes share one build cache.
Worktree setup: `bun install --frozen-lockfile && make stub-dist`.
Suppressions: biome-ignore, #[allow(, #[expect(
Manifests: Cargo.toml, package.json

## Spec

A person in Taiwan watching home-lab hosts in the US opens either app and sees charts without holes StatGlass caused, hosts that connect and stay connected, and wording that says what is happening when something is missing. The Linux agent stays within its memory limit however many viewers sync from it.

### What was measured (2026-12-23, agents and apps on 0.17.0)

- m1-linux: agent RSS about 462 MB against `MemoryHigh=256M`, memory pressure near 96%, 6,869 stalls in 9 days, 490 to 789 minutes a day lost as `stalled` gaps. A SIGTERM took over 90 s to act on. After a restart, 11 MB.
- prod: the user unit had no linger, so the agent stopped at each logout: 751 to 1,296 minutes a day of `app_not_running`. Linger is now on (host change, user approved).
- Agent memory: live Rust heap is flat at 19.6 MiB over 6 simulated hours while RSS climbs from 37 to 82.5 MiB and keeps climbing. The static build's `malloc` is Zig 0.17's `SmpAllocator`, not musl's; it never returns memory. mimalloc settled at 57.4 MiB. On prod, four syncing clients took the agent from 37 MB to 291 MB in 5.5 minutes.
- What drives it: a stored row is about 3.4 KB. `HostServer::sync` reads up to 2,000 rows (6.8 MB), encodes them, and if over the client's byte cap rereads half as many, up to 11 times. A 16 KB page returns 3 or 4 rows. The client halves its page whenever a reply takes over 500 ms, which at 250 ms RTT is most of the time, so distance makes the host work harder and the sync slower.
- At 250 ms RTT and 1 MB/s, liveoak synced under 5% of the 10 s tier in 160 s and never reached the minute tiers. At 10 ms the whole sync takes 72 s.
- The host's session loop awaits each history read, so a slow read holds back Pong and live frames. Clients then drop the session at about 45 s and start again. 630 of 779 m1-linux sessions lasted 40 to 60 s.
- Process rows are 93% of the live stream (42.6 KB/s of CBOR with repeated field names).
- One route's host-key or sign-in failure ends the connection race even when another route already verified. `192.168.86.x` is a common home range, so a stranger's machine can answer there while travelling. That failure is not retried until the user asks.
- `history housekeeping failed: database table is locked`, close to hourly on m1-linux: prune handles queued writes between batches, which can leave a transaction open when it reaches `wal_checkpoint`.
- m1-linux had Tailscale SSH on, which the iPhone cannot use. Now off (host change, user approved), key login over the tailnet verified.

In scope:

1. Agent memory: bounded page reads, mimalloc in the Linux agent, an RSS gate on the shipped build.
2. Host sessions: history reads never delay Pong or live frames; a slow viewer skips stale process rows and is not disconnected for lag; sessions are logged at info.
3. Housekeeping's locked checkpoint.
4. Client sync over long links: page size follows throughput, not round trips; the last hour arrives first; coarse tiers before fine; recent rows between pages; charts use a complete coarser tier while the finer one is still arriving.
5. Client connections: one bad route does not block a good one; longer handshake deadline; SSH compression; connection transitions logged.
6. Linger: install and update turn it on without sudo where the host allows it.
7. UX states and wording in both apps within the current design: last readings stay while reconnecting, sync progress is visible, "not synced yet" is distinct from a real gap, and a gap says why it happened.

Out of scope: a redesign of any screen; new wire messages or fields; delta encoding of process rows; the phone keeping history (D-154); the leaked logind sessions on m1-linux; publishing a release.

Assumptions:
- No wire change is needed. Every fix works between a new client and a 0.17.0 host and the reverse.
- The 10 s tier's older rows still sync after the head hour; nothing is dropped from the mirror.
- Compression is requested, never required: a server that refuses it connects without.

Error model: host-side read failures still answer `Message::Error`. A second history request while one waits is answered in order; more than `MAX_WAITING_HISTORY` waiting is a protocol error that closes the session, since the client never has more than one outstanding. Mirror head rows that fail validation set `history_error` and the ordinary sync continues. A provider panic or an oversized sync reply ends the session with its error, as today; the history lane carries it to the session loop. A race where every route failed reports `RemoteError::Routes` when any failure is retryable (so it keeps retrying), else the first non-retryable error as today. `record_failure` takes `identity_changed`, `incompatible` and `incompatible_side` from the first route that has them, so a mixed failure still offers re-pairing or an update while it retries.

## Contracts (scaffold commit)

    crates/statglass-store/src/
      reader/page.rs            sync page reads, bounded by rows and by estimated wire bytes
      types.rs                  PageLimit
    crates/statglass-remote/src/
      server.rs                 session accept, handshake and the select loop; wiring only
      server/history_lane.rs    answers SyncRequest and RecentRequest off the loop, in order
      server/live.rs            frames, process batches, headline summaries: conversion and pacing
    crates/statglass-session/src/   (phase 2)
      source/sync.rs            sync scheduling: head hour, tiers, page size
      source/page_size.rs       page size from throughput; pure
      mirror/head.rs            in-memory last hour of 10 s rows ahead of the durable cursor
      source/transition_log.rs  logs connects, disconnects and retries from ConnectionStatus changes
    crates/statglass-store/src/reader/
      sync_coverage.rs          which tier an Auto read uses while a mirror is still syncing (phase 2)

```rust
// statglass-store types.rs
/// Bounds of one sync page. The first row always fits, so a page always advances.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PageLimit { pub max_rows: u32, pub max_bytes: usize }

// statglass-store reader/page.rs
impl Reader {
    /// As read_after_since, stopping before the estimated CBOR size passes `max_bytes`.
    pub fn read_page(&mut self, host: HostId, tier: Tier, after: Option<Cursor>, limit: PageLimit,
        kinds: SyncKinds, from_ms: Option<i64>) -> Result<CursorRead>;
}

// statglass-remote server/history_lane.rs
pub(super) const MAX_WAITING_HISTORY: usize = 4;
pub(super) enum HistoryAsk { Sync(SyncRequest), Recent { from_ms: i64, to_ms: i64 } }
/// One worker per session, so replies (which carry no id) keep the order they were asked in.
/// Never aborted: dropping the lane closes its queue, and the worker ends after the read in
/// progress, so `keep` outlives the last read (as in `Answering`).
pub(super) struct HistoryLane { /* queue sender */ }
impl HistoryLane {
    pub(super) fn new(provider: Arc<dyn ServerProvider>, kinds: SyncKinds, keep: Arc<dyn Send + Sync>)
        -> (Self, mpsc::Receiver<Result<Vec<u8>>>);
    /// Err when MAX_WAITING_HISTORY are already waiting.
    pub(super) fn ask(&self, ask: HistoryAsk) -> Result<()>;
}
```

`mimalloc` goes in the workspace manifest and in `statglass-agent` for `cfg(target_os = "linux")`.

## Phases

### Phase 1: the host serves any number of viewers in bounded memory (MVP)

Demo: `cargo-zigbuild test -p statglass-agent --test rss_gate --target aarch64-unknown-linux-musl` in a Linux container: four clients sync a full history at the smallest page while live frames and Pongs keep arriving, and RSS stays under the gate.

Test cases:
- Page: rows, gaps and events merge in `seq` order across a byte cut with none skipped or repeated; paging to the end at any budget equals one unbounded read; `more` is false only on the last page; a first row over the budget is still returned; the encoded page never passes the cap for rows, many layouts, gaps and events with large payloads; the read steps at most one row past the budget per table.
- Housekeeping (inline): a write queued while `prune`'s last roll-down runs does not make the prune fail, and that write is kept.
- Session: Pong and live frames arrive while a sync read blocks; sync then recent replies arrive in the order asked; too many waiting requests close the session; a lagged viewer stays connected, its frame timestamps stay monotonic, each frame's layout precedes it, and it gets the current status and capabilities; a worker that dies ends the session instead of leaving history waiting; process batches coalesce to the newest while the viewer is slow and frames are not dropped for them; a provider error still answers `Message::Error`; the provider sees the session end after its last read.
- RSS: the four-client sync above on the shipped allocator.

| Lane | Size | Owns files | Reads | Tests | Model | Status | Branch | Done when |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| a | M | crates/statglass-store/src/reader.rs, crates/statglass-store/src/reader/page.rs, crates/statglass-remote/src/host_server.rs, crates/statglass-store/tests/page_regressions.rs, scripts/architecture/rust-size-ceilings.txt | contracts, crates/statglass-store/src/types.rs, crates/statglass-remote/src/lib.rs | crates/statglass-store/tests/page.rs, crates/statglass-remote/tests/page_budget.rs | opus | pending | | its tests and the store and remote suites pass |
| b | M | crates/statglass-remote/src/server.rs, crates/statglass-remote/src/server/, crates/statglass-session/src/codec.rs | contracts, crates/statglass-remote/src/answering.rs, crates/statglass-engine/src/bus.rs | crates/statglass-remote/tests/slow_viewer.rs | opus | pending | | its tests and the remote suite pass |

Inline, in the scaffold: `checkpoint_truncate` commits any open batch first. In `prune`, `roll_down` handles queued writes and can return with their transaction open; `prune_mirror` cannot, so the test drives `prune`.

Inline, after both merge: the mimalloc global allocator, `crates/statglass-agent/tests/rss_gate.rs`, its CI step beside the musl pipe test, the `agent.rss` budget in `perf-budget.json`, and decision D-166 amending D-116.

#### Lane a brief

- Goal: a sync page costs one read proportional to what it returns.
- Interface: `Reader::read_page` and `PageLimit` as in Contracts. `read_after_since` keeps its signature and calls it with an unlimited byte budget. `HostServer::sync` makes one `read_page` call.
- Behavior:
  - Step each table's rows lazily. Stop a table when its own running cost passes the budget or `max_rows` is reached, then merge the three by `seq` and cut the merged list at the budget. `more` is true if anything was left behind in any table or by the merged cut. `last_seq` is the last item kept, or `after` when nothing was read.
  - Cost is an upper bound on the CBOR size `statglass_proto::encode_message` produces: 5 bytes per f32 stat plus a fixed row overhead; a layout the page has not used yet costs its keys and labels; an event payload travels as a byte string, so 1 byte per byte plus its header. Count the message envelope too. The store cannot depend on proto, so `crates/statglass-remote/tests/page_budget.rs` holds the bound against the real encoder.
  - A page always holds at least one item when one exists. If that single page is over 256 KiB encoded, `HostServer::sync` returns today's "A history row exceeds the maximum page size" error.
  - Truncation, epoch and `from_ms` semantics are unchanged.
  - Reads are lazy: a unit test in `reader/page.rs` with a `#[cfg(test)]` counter on `Reader` (like `history_rows_read`) holds that a table steps at most one row past the budget.
- Entry points: `HostServer::sync` is the only production caller of `read_after_since`.
- Invalid inputs: `max_bytes` 0 (one item); `max_rows` 0 (clamped to 1, as today); a cursor from another epoch (starts at 0, as today); a row naming a missing layout (`StoreError::Corrupt`, as today).
- Mutations: count rows but not layouts; set `more` from the merged cut only; drop the first item when it is over budget; let gaps and events past the budget through uncounted.
- Decisions already made: move the body into `reader/page.rs` and lower or remove `reader.rs`'s ceiling entry in the same change.
- Out of scope: changing page order, adding wire fields, caching pages, any change to retention.
- Done when: the listed tests and `cargo test -p statglass-store -p statglass-remote` pass.

#### Lane b brief

- Goal: nothing a viewer asks for, and no slowness on its link, delays its Pong and live frames or ends its session early.
- Interface: `HistoryLane` as in Contracts. `server/live.rs` takes `send_frame`, `process_to_wire`, `headline_metrics`, `headline_series` and the summary message; `headline_metrics` and `headline_series` stay exported from where `lib.rs` exports them now.
- Behavior:
  - `SyncRequest` and `RecentRequest` go to the lane; the select loop writes its encoded replies. Clamps on `max_rows`, `max_bytes` and the recent span are unchanged, as are the 256 KiB sync and `MAX_WIRE_BYTES` recent limits and their messages.
  - The lane holds the session's `Release` (`keep`), so `end_session` runs after its last read, as `Answering` does.
  - A process batch due for this viewer replaces any batch not yet written, and is written only when no input, reply or bus event is ready. The period is measured from the last write.
  - `Recv::Lagged(n)`: log at info with the session and count, send `SourceStatus` and `CapabilitiesChanged` (either may have been among the lost messages), then keep draining. The subscriber still holds the newest messages in order, and `send_frame` sends a layout whenever it differs from the last one sent. Never send `latest_frame` here: older queued frames would follow it. `Recv::Closed` still ends the session.
  - The lane's channel closing while the session runs is a transport error, never a silently disabled select arm.
  - `codec::write_frame`'s timeout becomes 30 s, matching the client's heartbeat timeout, as a named constant.
  - Log at info when a session starts (session, scope, client features count) and ends (session, seconds, reason). "peer closed" is an ordinary end, not an error.
- Entry points: every arm of `Connection::incoming` and `Connection::event`, and `serve_connection`'s select. `answering.rs` is unchanged.
- Invalid inputs: more than `MAX_WAITING_HISTORY` waiting requests (`RemoteError::Protocol`, session ends); a provider panic in a read (session ends with a transport error, as today).
- Mutations: await the read in the loop; answer recent before an earlier sync; keep every process batch in a queue; send the latest frame on a lag before draining; ignore a closed lane.
- Decisions already made: frames are never dropped for a slow viewer, only processes, since frames are 3 KB/s and draw the charts.
- Out of scope: request ids, delta encoding, compression, the client side.
- Done when: the listed test and `cargo test -p statglass-remote -p statglass-agent` pass.

### Phase 2: long links connect, stay connected and fill charts in a useful order

Demo: `link_probe` against liveoak through a 250 ms, 1 MB/s link: connected once, the last hour within about 10 s, every tier complete, no reconnects.
Depends on: phase 1

Behavior by lane, to be expanded into briefs with test cases during phase 1:

- a, sync scheduling. Order after connecting: recent rows; the head hour when the 10 s cursor is missing or over an hour behind; M15, M1, S10; recent rows whenever due between pages. Page size starts at 32 KiB, floor 16 KiB, cap 256 KiB, and aims for about 1 s of transfer: the time measured is request to receipt, less the smallest heartbeat round trip seen, and never includes the mirror write. A heartbeat is lost only when no message at all has arrived for 30 s; a Pong still missing after 120 s ends the session. After a live hole over 10 s the ring refills with the next recent snapshot. The ring refills again when the head hour lands. Sync progress is published as a percentage at most once a second.
- b, connections. A non-retryable failure on one route is held while others are pending and dropped when one succeeds; each route still verifies its own host key and identity, so a success is never less checked than today. `connect/tests.rs::non_retryable_failure_ends_the_race_during_grace` asserts the old rule and is replaced on purpose. `HANDSHAKE_TIMEOUT` 20 s, SSH connect 10 s on both dialers. `-oCompression=yes` for OpenSSH; russh with `flate2`, preferring `zlib@openssh.com`, falling back to none. Every connect, disconnect and scheduled retry is logged at info with host, route, duration and reason; repeated identical failures log once until they change.
- c, mirror. `MirrorSink::head(epoch, page)` holds up to an hour of 10 s rows in memory beside `recent`, merged into `recent_rows`; dropped as durable pages cover them, on epoch change, and when S10 catches up. The Auto rule goes in the store's `auto_tier`, which every desktop chart, disk, stats and CLI read already uses: for a host with sync cursors, a tier counts only when its newest row reaches the next coarser tier's (less one coarse bucket), or, for S10, when the range starts within an hour of the newest M1 row, which the head covers. Otherwise the next coarser tier answers. A host sampled here has no cursors and is unaffected.
- d, linger. Install and update run `loginctl enable-linger` for a user layout, verify it, and keep the existing warning when it fails.

| Lane | Size | Owns files | Reads | Tests | Model | Status | Branch | Done when |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| a | M | crates/statglass-session/src/source.rs, crates/statglass-session/src/source/sync.rs, crates/statglass-session/src/source/page_size.rs, crates/statglass-session/src/source/policy.rs, crates/statglass-session/src/source/recent.rs, crates/statglass-session/src/source/quiesce.rs, crates/statglass-session/src/source/phone_tests.rs, scripts/architecture/rust-size-ceilings.txt | contracts | crates/statglass-session/src/source/long_link_tests.rs | opus | pending | | |
| b | M | crates/statglass-session/src/connect.rs, crates/statglass-session/src/connect/, crates/statglass-remote/src/transport.rs, crates/statglass-ssh/src/, crates/statglass-session/src/source/status.rs, crates/statglass-session/src/source/transition_log.rs | contracts | crates/statglass-session/src/connect/route_tests.rs | opus | pending | | |
| c | M | crates/statglass-session/src/mirror.rs, crates/statglass-session/src/mirror/, crates/statglass-session/src/mirror_sink.rs, crates/statglass-session/src/mirror_policy.rs, crates/statglass-session/src/recent_rows.rs, crates/statglass-store/src/reader/tiers.rs, crates/statglass-store/src/reader/sync_coverage.rs | contracts | crates/statglass-session/src/mirror/head_tests.rs | opus | pending | | |
| d | S | crates/statglass-remote/src/agent_install/ | contracts | | sonnet | pending | | |

Phase 2 scaffold: `MirrorSink::head(&self, epoch: Uuid, page: SyncPage) -> Result<(), MirrorError>` with a default that accepts and ignores; `TransitionLog::observe(&mut self, host, &ConnectionStatus)` called from `run_loop` at each published change; the new deadlines with `make bindings` (`REMOTE_DIAL_TIMEOUT_MS` is generated); the `flate2` feature; and `crates/statglass-remote/examples/link_probe.rs`, a real client over a shaped link.

Lane b is `Review: lane`, because it changes what a host-key, sign-in or identity failure does.

### Phase 3: both apps say what is happening

Demo: the browser dev server and the iPhone simulator on mock scenarios `remote-syncing`, `remote-reconnecting` and `remote-gaps`, light and dark, beside the neighbouring screens.
Depends on: phase 2

Rust publishes the facts, both apps word them from `@statglass/core`: sync progress on the remote status; the span of an answered history page that is not synced yet, as its own field and never as a stored gap; and gap reasons as they are now. Wording: "Syncing history · 40%", "Not synced yet", "Reconnecting · last reading 12 s ago", "Agent stalled (low memory or CPU)", "Agent wasn’t running". The first screens to change are sent to the user as one sample before the rest.

| Lane | Size | Owns files | Reads | Tests | Model | Status | Branch | Done when |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| a | M | packages/core/src/history-state.ts, packages/core/src/remote-hosts.ts, packages/core/src/remote-connection.ts, packages/core/src/phone-connection.ts, packages/core/src/mock/ | contracts | | opus | pending | | |
| b | M | src/app/components/, src/app/hooks/, src/app/routes/dashboard/ | contracts | | opus | pending | | |
| c | M | apps/mobile/src/ | contracts | | opus | pending | | |

(Rust facts, bindings and shared model types are the phase's scaffold. Owned files narrow when the briefs are written.)

## Log

- 2026-12-23: host changes made with the user's approval: linger on for riley on prod, agents restarted on prod, liveoak and m1-linux, Tailscale SSH off on m1-linux.
- Rejected: layout caching as a leak. m1-linux stores 56 layouts, so a full cache is small.
- Rejected: writing the head hour into the mirror's tables. `SyncWatermark` is defined as the newest durable row, so rows ahead of the cursor would claim history that has not synced.

- 2026-12-23: plan critique (opus): eight findings, all applied. Mixed route failures keep their re-pair and update facts; the history lane reports errors and is never aborted; lag recovery drains in order; the tier rule moved into the store; phase 2's shared pieces moved to its scaffold; the connection lane is marked for review; the checkpoint fix is inline.

## Follow-ups
