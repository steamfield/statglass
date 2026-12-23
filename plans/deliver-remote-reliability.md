# Plan: remote hosts stay reliable and readable from far away

Skill: deliver. Profile: deliver. On resume, re-read shared/lane-dag.md before anything else.
plan_graph: /Users/riley/.claude/plugins/cache/claude-essentials/ce/6.3.2/shared/scripts/plan_graph.py
Started: 2026-12-23. Timebox: none. Landing branch: deliver/remote-reliability.
Gate: `make check` (about 7 minutes; `updater-patch-test` fails in this nested worktree because cargo finds the main checkout's workspace, so run it on a copy of `vendor/tauri-plugin-updater` in the scratchpad, then `bun run check` and `make bindings-check`). Filtered tests: `cargo test -p <crate> <name filter>`, `bun run test -- <path>`, `bun run --cwd apps/mobile test -- <path>`. Typecheck: `cargo check --workspace --all-targets`, `bun run typecheck`.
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

Error model: host-side read failures still answer `Message::Error`. A second history request while one waits is answered in order; more than `MAX_WAITING_HISTORY` waiting is a protocol error that closes the session, since the client never has more than one outstanding. Head rows that fail validation set `history_error` and the ordinary sync continues. A provider panic or an oversized sync reply ends the session with its error, as today; the history lane carries it to the session loop. A race where every route failed reports `RemoteError::Routes` when any failure is retryable (so it keeps retrying), else the first non-retryable error as today. `record_failure` takes `identity_changed`, `incompatible` and `incompatible_side` from the first route that has them, so a mixed failure still offers re-pairing or an update while it retries.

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
Scaffold: fe901ac5051a69a7eeecf0c8013188df0eba2853
Tag: deliver-remote-reliability-phase-1

Test cases:
- Page: rows, gaps and events merge in `seq` order across a byte cut with none skipped or repeated; paging to the end at any budget equals one unbounded read; `more` is false only on the last page; a first row over the budget is still returned; the encoded page never passes the cap for rows, many layouts, gaps and events with large payloads; the read steps at most one row past the budget per table.
- Housekeeping (inline): a write queued while `prune`'s last roll-down runs does not make the prune fail, and that write is kept.
- Session: Pong and live frames arrive while a sync read blocks; sync then recent replies arrive in the order asked; too many waiting requests close the session; a lagged viewer stays connected, its frame timestamps stay monotonic, each frame's layout precedes it, and it gets the current status and capabilities; a worker that dies ends the session instead of leaving history waiting; process batches coalesce to the newest while the viewer is slow and frames are not dropped for them; a provider error still answers `Message::Error`; the provider sees the session end after its last read.
- RSS: the four-client sync above on the shipped allocator.

| Lane | Size | Owns files | Reads | Tests | Model | Status | Branch | Done when |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| a | M | crates/statglass-store/src/reader.rs, crates/statglass-store/src/reader/page.rs, crates/statglass-remote/src/host_server.rs, crates/statglass-store/tests/page_regressions.rs, scripts/architecture/rust-size-ceilings.txt | contracts, crates/statglass-store/src/types.rs, crates/statglass-remote/src/lib.rs | crates/statglass-store/tests/page.rs, crates/statglass-remote/tests/page_budget.rs | opus | merged | deliver/remote-reliability-1a | its tests and the store and remote suites pass |
| b | M | crates/statglass-remote/src/server.rs, crates/statglass-remote/src/server/, crates/statglass-session/src/codec.rs | contracts, crates/statglass-remote/src/answering.rs, crates/statglass-engine/src/bus.rs | crates/statglass-remote/tests/slow_viewer.rs | opus | merged | deliver/remote-reliability-1b | its tests and the remote suite pass |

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
Scaffold: 92b9d3a3e960b2e4353ca055e0fddf4aeeb5cccf
Tag: deliver-remote-reliability-phase-2

Sync, connections, mirror and linger. The full briefs follow the table.

| Lane | Size | Owns files | Reads | Tests | Model | Status | Branch | Done when |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| a | M | crates/statglass-session/src/source.rs, crates/statglass-session/src/source/sync.rs, crates/statglass-session/src/source/sync/replies.rs, crates/statglass-session/src/source/page_size.rs, crates/statglass-session/src/source/policy.rs, crates/statglass-session/src/source/recent.rs, crates/statglass-session/src/source/quiesce.rs, crates/statglass-session/src/source/route_watch.rs, crates/statglass-session/src/source/phone_tests.rs, crates/statglass-session/src/source/long_link_tests.rs, scripts/architecture/rust-size-ceilings.txt | contracts, crates/statglass-session/src/mirror_sink.rs | | opus | merged | deliver/remote-reliability-2a | its cases pass, `cargo test -p statglass-session` passes |
| b | M | crates/statglass-session/src/connect.rs, crates/statglass-session/src/connect/, crates/statglass-remote/src/transport.rs, crates/statglass-remote/src/transport/, crates/statglass-ssh/src/, crates/statglass-ssh/tests/, crates/statglass-session/src/source/status.rs, crates/statglass-session/src/source/status/, crates/statglass-session/src/source/transition_log.rs | contracts, crates/statglass-session/src/error.rs | | opus | merged | deliver/remote-reliability-2b | its cases pass, the session, ssh and remote suites pass |
| c | M | crates/statglass-session/src/mirror.rs, crates/statglass-session/src/mirror/, crates/statglass-session/src/mirror_policy.rs, crates/statglass-session/src/recent_rows.rs, crates/statglass-store/src/reader.rs, crates/statglass-store/src/reader/tiers.rs, crates/statglass-store/src/reader/sync_coverage.rs, crates/statglass-store/tests/sync_coverage.rs, crates/statglass-engine/src/history_store.rs | contracts, crates/statglass-engine/src/history_queries.rs | | opus | merged | deliver/remote-reliability-2c | its cases pass, the store, engine and session suites pass |
| d | S | crates/statglass-remote/src/agent_install/ | contracts | | sonnet | merged | deliver/remote-reliability-2d | its cases pass, `cargo test -p statglass-remote agent_install` passes |

Lanes own the tests they write; each brief lists the cases. Lane b is `Review: lane`, because it changes what a host-key, sign-in or identity failure does.

Phase 2 scaffold: `MirrorSink::head` with a default that accepts and ignores; `ConnectionStatus.sync_percent: Option<u8>`, cleared wherever `catching_up` is on a disconnect; stub `source/transition_log.rs`, already fed every status a source publishes (`logged` in `source.rs`), so lane b only fills in `observe`; `HANDSHAKE_TIMEOUT` 20 s and SSH connect 10 s, with bindings; russh's `flate2` feature; `crates/statglass-remote/examples/link_probe.rs`, a real client over a shaped link. `Reader::set_memory_from` and `HistoryStore::set_memory_from` are lane c's alone, so they are not stubbed.

```rust
// mirror_sink.rs
/// Takes a page of the newest hour, ahead of the durable cursor. Held in memory only.
/// Pages of one head arrive in order; `first` starts a new head and drops the old one.
fn head(&self, page: SyncPage, first: bool) -> Result<(), MirrorError>;

// store reader.rs / engine history_store.rs
/// 10 s rows from this time on are held in memory beside the store, so an Auto read that
/// starts there may use the 10 s tier while its durable rows are still arriving.
pub fn set_memory_from(&mut self, from_ms: Option<i64>);   // Reader
pub fn set_memory_from(&self, from_ms: Option<i64>);       // HistoryStore: applied to each pooled reader

// source/transition_log.rs
impl TransitionLog { pub(super) fn observe(&mut self, host: HostId, status: &ConnectionStatus); }
```

#### Lane 2a brief

- Goal: over a 250 ms, 1 MB/s link the last hour arrives first, then the rest of history, without the session ending or the recent minutes going stale.
- Interface: `source/sync.rs` owns what is asked for and in which order; `source/page_size.rs` is a pure `PageSize` (`new`, `bytes`, `observe(received_bytes, elapsed, min_rtt)`). `source.rs` keeps the message loop, below its present ceiling. `adapt_page_bytes` goes.
- Behavior:
  - Order after connecting, with a mirror: recent rows if wanted; the head hour (S10, `after: None`, `from_ms: now - 1 h`, then the page's own `last_seq` as cursor with the same `from_ms`) when the durable S10 cursor is missing or the S10 watermark is over an hour behind; then M15, M1, S10 from their durable cursors. Head pages go to `MirrorSink::head`, never `ingest`. A failed, truncated or rejected head sets `history_error` and the ordinary sync goes on without it.
  - Recent rows stay due every 15 or 30 s during a sync, between two pages. One history request is outstanding at a time, always.
  - Page size starts at 64 KiB, floor 64 KiB (16 until the link probe showed layouts filling such pages), cap 256 KiB, aiming for 1 s of transfer. Transfer time is request to receipt less the smallest heartbeat round trip seen this session, and never includes the mirror write. At most doubles or halves per page.
  - A request times out after 60 s with no message at all, or 120 s in any case. The heartbeat is lost only when no message of any kind has arrived for 30 s while a Ping is outstanding, or when that Pong is 120 s late. Path probes (`route_watch`) keep their 5 s rule.
  - `write` over a slow link: the 30 s in `codec` applies; no other change.
  - After the head lands, and after a hole of more than 10 s beyond the frame interval in the live stream on one timeline, the live ring refills once from the next recent snapshot (`ring_filled = false`), on a new timeline as today.
  - `sync_percent`: `None` unless this round began more than 10 minutes behind on some tier. Otherwise 0 to 100 over the round's rows, each tier weighted by the rows between where it starts and now, moved by the newest `bucket_ts` received; never goes down within a round; published at most once a second; `None` when the round ends or the session does.
  - The phone (no mirror) is unchanged except for the page-independent parts: heartbeat and refill rules.
- Entry points: every reader and writer of `next_tier`, `in_flight`, `recent_pending`, `history_failed`, `timed_out`, `ring_filled` and `page_bytes` in `source.rs`, `policy.rs`, `recent.rs`, `quiesce.rs`; `control_changed` restarts a sync when detail starts.
- Cases: the order above against a scripted host; head skipped when under an hour behind; head pages use the ephemeral cursor and the durable cursor is untouched; a new head starts after a reconnect; recent rows asked between two pages of a long sync; a 0.17.0 host (same messages) syncs; page size table (fast LAN grows to the cap, 250 ms and 1 MB/s reaches at least 128 KiB, 50 KB/s settles between the floor and 64 KiB, a slow mirror write does not shrink it); a Pong held behind 40 s of other messages does not end the session, silence for 30 s does; a live hole refills the ring once; `sync_percent` rises, ends and is absent for a short catch-up.
- Mutations: send head pages to `ingest`; measure page time after the mirror write; drop the RTT from the page-size sum; block recent rows until the last tier; count only Pongs as life.
- Out of scope: wire changes, request ids, parallel requests, the UI.

#### Lane 2b brief

- Goal: a host connects if any of its routes works, whatever the others answer, and the log says what happened to every connection.
- Behavior:
  - `connect_routes`: a non-retryable failure joins `failures` like any other. A session wins by the same preference and grace rules as today. Two sessions with different identities still fail as `Identity`. With no session: any retryable failure gives `RemoteError::Routes` (retryable, as today); otherwise the first non-retryable failure in target order, unchanged. Single-target endpoints are unchanged.
  - `record_failure` reads `identity_changed`, `incompatible`, `incompatible_side` and `remote_version` from the first route in a `Routes` error that carries them. `failure_kind` keeps its priority order.
  - `preferred_error` (used by one-shot `connect`) returns the most telling cause as today; check it with mixed failures.
  - `HANDSHAKE_TIMEOUT` is 20 s and SSH connect 10 s on both dialers (done in the scaffold).
  - `-oCompression=yes` on the monitoring session only (`OpenSshDialer::command`), not on install or upload commands. russh: prefer `zlib@openssh.com`, then `none`; never legacy `zlib`, which compresses before authentication.
  - `TransitionLog::observe`: info for connected (host, route, version), session ended (seconds, reason) and a failed attempt (reason, attempt, seconds to the next); the same failure repeating logs once until it changes or a connection succeeds. No addresses or user names beyond what today's error text holds.
- Entry points: `connect`, `connect_routes`, `next_session`, `promote` in `route_watch.rs` (calls `connect`); `record_failure`, `record_connected`, `record_panic`, `record_stopped`.
- Cases: LAN host-key failure then a Tailscale success, and the reverse order; sign-in failure likewise; host-key failure on one route and timeout on the other retries and still reports both route failures; identity mismatch plus timeout still offers re-pairing; incompatible plus timeout still reports the side; two non-retryable failures do not retry; different identities still refuse. The ssh command carries compression for monitoring and not for install. russh negotiates compression with the Docker OpenSSH fixture when present, and a server without it still connects (config-level test where Docker is absent). Repeated failure logs once.
- `connect/tests.rs::non_retryable_failure_ends_the_race_during_grace` asserts the old rule: replace it with the first case.
- Mutations: return on the first non-retryable failure; treat `Routes` as non-retryable when any member is; take identity facts from the top-level error only; let the first success win over a preferred route within grace.
- Out of scope: trusting or changing any host key, new failure kinds, the UI.

#### Lane 2c brief

- Goal: while history is still arriving, a chart shows the best data the mirror has instead of a blank stretch.
- Behavior:
  - `Mirror::head` validates like `ingest` (epoch, layouts, caps, grid, at most an hour before the newest row) and keeps S10 rows in memory. `first` drops the previous head. Rows a durable page has committed leave the head by the same rule as `recent`; the head clears on an epoch change and once the S10 watermark passes its newest row. Never more than 400 rows.
  - `recent_rows` returns head and recent rows, recent winning for the same bucket and layout.
  - The mirror tells its `HistoryStore` where in-memory rows begin (`set_memory_from`, the oldest head row, contiguous with the recent snapshot) and clears it with the head.
  - `auto_tier` for a host with a row in `cursors`: S10 counts when its newest row is within 5 minutes of the newest M1 row (the recent snapshot's span), or when the range starts at or after `memory_from`; M1 counts when its newest row is within 15 minutes of the newest M15 row. A tier that does not count gives way to the next coarser. If the coarser tier holds no rows at all, keep the finer one. A host without cursors behaves exactly as today. `Fixed` and `Covered` choices are unchanged.
  - `SyncWatermark` keeps its meaning: durable rows only.
- Entry points: `cursor` (epoch change), `ingest`, `recent`, `prune`, `ring_history` in `mirror.rs`; every caller of `auto_tier` and `auto_tier_for`; pooled readers in `HistoryStore::read`, `reset` and `reopen`.
- Cases: 24 h read midway through the S10 sync answers from M1, and from S10 once done; 7 day read midway through M1 answers from M15; first ever sync with only M15 present; last hour from the head while S10 is hours behind; the same read with no head (app restarted, host offline) answers from M1; head dropped on epoch change and as durable rows cover it; a head page with a wrong epoch or bad row is rejected and changes nothing; a local host never changes tier; the steady one-minute lag between tiers does not flip the tier.
- Mutations: count the head in the watermark; ignore `memory_from`; apply the rule to a host without cursors; keep the head after an epoch change.
- Out of scope: gap rows, the wire, the UI. `MirrorPolicy::auto_choice` stays as it is.

#### Lane 2d brief

- Goal: an agent installed for a user keeps running after that user logs out, without the person having to know about linger.
- Behavior: for a user layout, `activate` and `restart` run `loginctl enable-linger` for the target user before starting the unit, tolerate failure (no polkit permission, no `loginctl`) without failing the install, and verify the result with `loginctl show-user --property=Linger`. When it is still off, the existing warning, with its sudo command, is returned with the result; when it is on, there is no warning. `probe.warnings` before an install says linger will be turned on only if it is off, in the same place as today. System layouts do nothing.
- Entry points: `activate`, `restart`, `roll_back` (leaves linger alone), `probe.rs::warnings`, `flows.rs`, and the Docker lifecycle tests (`make remote-scripts-test`), whose `loginctl` stub must record the call.
- Cases: on after install, on after update, already on, refused, missing `loginctl`, system layout.
- Mutations: fail the install when linger is refused; skip the update path; report success without checking.

### Phase 3: both apps say what is happening

Demo: the browser dev server and the iPhone simulator on mock scenarios `remote-syncing`, `remote-reconnecting` and `remote-gaps`, light and dark, beside the neighbouring screens.
Depends on: phase 2
Scaffold: edf99aef42fb2704e2cc50196cf66ed42a455b70
Tag: deliver-remote-reliability-phase-3

Rust publishes the facts and `@statglass/core` words them once for both apps. No layout, color or component changes: existing bands, notices, pills and cards get new states and words.

| Lane | Size | Owns files | Reads | Tests | Model | Status | Branch | Done when |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| a | M | src/app/hooks/use-gap-bands.ts, src/app/hooks/use-gap-bands.test.tsx, src/app/hooks/use-host-recent-history.ts, src/app/hooks/use-host-recent-history.test.tsx, src/app/components/disk-io-chart.ts, src/app/components/disk-io-chart.test.tsx, src/app/routes/dashboard/timeline/, src/app/routes/dashboard/_components/, src/app/routes/dashboard/route.tsx, src/app/routes/dashboard/route.test.tsx, src/app/routes/dashboard/hosts/ | contracts, packages/core/src/history-state.ts, packages/core/src/remote-connection.ts | | opus | merged | deliver/remote-reliability-3a | its cases pass, `bun run test -- src/app` passes |
| b | M | apps/mobile/src/data/, apps/mobile/src/host/, apps/mobile/src/hosts/, apps/mobile/src/module/ | contracts, packages/core/src/history-state.ts, packages/core/src/phone-connection.ts | | opus | merged | deliver/remote-reliability-3b | its cases pass, `bun run --cwd apps/mobile test` passes |

Phase 3 scaffold, inline: the Rust facts, bindings, mock scenarios and the shared wording, each with tests.

- `Mirror::unsynced(tier, now_ms) -> Result<Vec<(i64, i64)>, MirrorError>`: the spans between the tier's durable watermark and now that no in-memory row a read of that tier merges covers. Empty when what is missing is no more than the tier's ordinary lag (12 minutes: a 5-minute commit, a 5-minute round on battery, the open minute, one spare), and for a tier with no rows at all.
- `HistoryPage.unsynced: Vec<UnsyncedSpan { from_ms, to_ms }>`, clipped to the request, for the tier the page answered from. Empty for this Mac and always on the phone, which reads the host's own history (D-154). It never enters `gaps`, the store or sync.
- `RemoteConnection.sync_percent: Option<u8>` from `ConnectionStatus`.
- `gapBands(..., { unsynced, agent })` in `history-state.ts`: the span becomes a band "Not synced yet"; a stored gap that overlaps it wins. `gapLabel` words: `stalled` "Too busy to sample"; `app_not_running` "StatGlass wasn’t running", or "Agent wasn’t running" on a Linux host (`agent: true`).
- `remote-hosts.ts` `routeLabel`: "LAN · syncing history 40%", or "syncing history" without a percent, in place of "catching up history".
- `lastReadingText(lastSeenMs, nowMs)`: "last reading 12 s ago", then minutes, hours and days.
- Mock scenarios: `remote-syncing` (connected, 40%, a 24 h page with an unsynced span), `remote-reconnecting` (connecting, no failure yet, last reading 12 s ago, readings retained), `remote-gaps` (a Linux host with stalled, agent-not-running and offline gaps).

#### Lane 3a brief

- Goal: on the Mac, a remote host's page keeps what it knows on screen and says what is missing and why.
- Behavior:
  - Every chart that draws gap bands also draws the page's `unsynced` span, and passes `agent` for a Linux host. `disk-io-chart` only passes `agent`: its page carries no unsynced spans. While a span is unsynced the ring-gap query refetches on its existing minute poll, no faster.
  - A connected host that is syncing shows the percent in the notice line and on the host card, from `routeLabel`. The number updates in place without moving other text (tabular figures).
  - A drop shorter than 30 s with no classified failure shows one status line, "Reconnecting · last reading 12 s ago", where the connected line sits, with the readings kept. The full card appears once the failure is classified or 30 s pass, so a brief drop never swaps the page for an error card, on Processes and Containers too.
  - The seconds tick in their own component, as `RetryMeta` does.
- Entry points: `use-gap-bands`, `use-host-recent-history`, `disk-io-chart`, timeline `_lib/gaps.ts` and the lane and table views that read it, `HostConnectionNotice`, the dashboard shell's `useFocal`, `host-card-model`, `live-sidebar`.
- Cases: an unsynced span on a 24 h chart, a Timeline lane and a host card lane; a stored gap inside it keeps its own label; no band for this Mac; percent appears, updates and goes; a 5 s drop keeps readings and shows the line; a drop with a host-key failure goes straight to the card; 30 s passes and the card appears.
- Mutations: draw the band over a stored gap; show the card on the first connecting status; render the whole notice each second.
- Out of scope: new components in the design system, colors, moving anything.

#### Lane 3b brief

- Goal: the phone uses the same words as the Mac and keeps the last readings through a reconnect.
- Behavior:
  - Gap captions pass `agent` for a Linux host, everywhere `gapBands` is called.
  - The connection pill and host rows say "Reconnecting · last reading 12 s ago" while readings are held, and the module pages' "Reconnecting" messages use the same text. Offline keeps its cause.
  - VoiceOver announces a reconnect once, never each second: the age stays out of the announced text.
- Entry points: `useConnection`, `ConnectionPill`, `rowConnection`, `remoteStatusLine` callers in `module/pages/*`, and every `gapBands` caller.
- Cases: pill, row and module page while held; no last reading yet reads "Connecting"; an offline host keeps its cause; the announcement fires once over ten seconds; Linux and Mac gap captions; the longest text at the largest Dynamic Type size wraps and is not cut.
- Mutations: put the age in the announcement; drop the readings on the first connecting status.
- Out of scope: sync progress and unsynced spans, which the phone never has.

The desktop's first screens are sent to the user as one sample when lane a lands.

## Log

- 2026-12-23: host changes made with the user's approval: linger on for riley on prod, agents restarted on prod, liveoak and m1-linux, Tailscale SSH off on m1-linux.
- Rejected: layout caching as a leak. m1-linux stores 56 layouts, so a full cache is small.
- Rejected: writing the head hour into the mirror's tables. `SyncWatermark` is defined as the newest durable row, so rows ahead of the cursor would claim history that has not synced.

- 2026-12-23: plan critique (opus): eight findings, all applied. Mixed route failures keep their re-pair and update facts; the history lane reports errors and is never aborted; lag recovery drains in order; the tier rule moved into the store; phase 2's shared pieces moved to its scaffold; the connection lane is marked for review; the checkpoint fix is inline.
- 2026-12-23: lane 1/a merged (e9529ffb). Accepted: pages of several items trust the size estimate and only a page of one item is encoded to check the 256 KiB cap; a missing layout on the one row read past a page reports `Corrupt` a page earlier than before; `reader/page.rs` is 389 production lines, wire costs included.
- 2026-12-23: lane 1/b merged (be040a25). check-lane's `xit(` hit is `fn exit(` in a tracing subscriber, not a skipped test. `sessions.rs` changed with the behavior: the frame now precedes process rows, and a viewer that stops reading is dropped after 30 s, not 10 s. Accepted: a history place frees when its read finishes, before the reply is written; the lag line is not rate limited; `Interest` still sends `latest_frame`, as before.
- 2026-12-23: worktrees sharing one CARGO_TARGET_DIR overwrite each other's workspace crates, so from phase 2 each lane uses its own target directory.
- 2026-12-23: mimalloc as Rust's allocator alone did not hold: SQLite's C allocations kept growing in Zig's `malloc` (one 10-round run looked level, three later runs reached about 400 MiB after 5). The `override` feature covers C too and stays level. D-166 has the numbers.
- 2026-12-23: phase 1 review (opus): one block and three follow-ups, all held. A sync page now reads its tables in one snapshot (a commit between them moved the cursor past rows for good; the old code had this too). Process pacing forgives up to 250 ms, so a batch slightly early is not dropped. Lag recovery asks `ServerProvider::capabilities`, which never touches SQLite. m1-linux's huge pages are at `madvise`; measuring the agent on its 16 KiB pages is left for the exercise.
- 2026-12-23: from phase 2 on, portable Rust builds and the test suites run on prod through rr, not on the dev Mac.
- 2026-12-23: lane 2/d merged. Install warnings carry the linger command.
- 2026-12-23: lane 2/c merged. Accepted: CSV export ignores `memory_from`; M1 counts as present once it has rows.
- 2026-12-23: lane 2/b merged after its review (opus, two blocks and two follow-ups, all held). Mixed failures keep the re-pair and update advice on the phone; the session-end line no longer blames the app when the network path went away; a route that needs attention is logged when another one connects.
- 2026-12-23: lane 2/a merged. `source/sync/replies.rs` joined its files so `sync.rs` stays readable. A session ended by sleep now publishes a disconnected status. Accepted: the percentage estimates where M1 and M15 begin until their first page; the newest hour is asked for once per session.
- 2026-12-23: phase 2 review (opus): one block and three follow-ups, all held and fixed. 10 s rows held in memory no longer count as cover for a minute or 15-minute read; a session replaced mid-sync drops its percentage; the CLI query reports the same unsynced stretches as the app; round steps and progress moved out of `policy.rs` into `source/sync/`.
- 2026-12-23: lane 3/a merged. A stream closed without a known cause arrives as `unreachable`, so it counts as unclassified for the first 30 s. The stall caption became "Too busy to sample": the longer one covered its neighbour and ran off the card. Accepted: Timeline hides captions on bands under 12% of the range, as before; a stored gap for one module also cuts the unsynced band in Timeline's other lanes.
- 2026-12-23: lane 3/b merged with its test and fixture updates outside its files. Accepted: module pages still swap charts for the notice while connecting, as an existing test requires.
- 2026-12-23: scope grew at the user's request: charts get one flow from loading to data (D-167). A recording of the desktop was approved before it went to every chart and the phone. From here on, delegates run on Codex.
- 2026-12-23: a new viewer now gets a host's last hour before anything older, in pages that start at 64 KiB, and process rows slow down on a link that queues. The slow-link probe has the numbers in D-167.
- 2026-12-23: final review (Codex) of the loading flow: fourteen of fifteen findings held or led to a change. The largest: the Processes page was never slowed down, because it asks for a period of 0; a page read before any rows had landed was not read again; the Timeline took no part in the flow; a chart that scrolled replayed its wipe every tick; a failed first read left the loading light on. D-167 claimed the newest page of the hour comes first; the sync sends the oldest first, so the text and the mock changed, not the sync. Rejected: the light passing over newly hatched parts when a host drops mid-copy.
- 2026-12-23: fix review (Codex): eight findings. Fixed: a hole of up to 12 minutes inside the copied hour was taken for ordinary lag, so a chart stopped looking before its last page landed; an empty page counted as final; an open Timeline table kept its old readings; wipes at two edges of a scrolling chart; busy states for parts in the middle; a rounded column in the heat matrix; a waiting disk axis that ran past its range. Rejected: the mock's first-sync host moving on to older history, since that scenario stands for a host that is still copying.
- 2026-12-23: final gate at 80d22a45: Vitest 3,408, mobile 995, Rust 2,045 on prod and 414 for the app on the Mac, frontend performance gate 16, all passed. Browser suite on prod: 620 of 628. Four failures are `hosts-worst-case`, which main has too. The other four come and go under load: the same four files, repeated four times, failed four runs of 56 on this branch and four on main, and the events test passed 20 of 20 on the Mac.
- 2026-12-23: the exercise agent ran three hours on prod with a full history: 109 MB resident, 114 MB at its peak.

- 2026-12-23: main had gained the test quality delivery, so it was merged into this branch first (46acfcc2) and everything ran again on prod: Vitest 3,343, mobile 982, browser suite 584 of 584, clippy and the portable Rust tests, all passed. Merged to main as a560c7ce.

## Follow-ups

- Charts fill faster only once a release is out and the agents on the hosts are updated. Until then prod and m1-linux run 0.17.0 and keep growing in memory.
- The phone's gap captions are cut to one line at the largest text sizes.
- Disk I/O pages carry no `unsynced` spans, so a remote host's disk charts show loading for the first answer only.
- GPU Frequency, Containers, Folders and the Overview hosts card still say "Loading…" in words.
- The Timeline's five seconds of slack around the minute poll have no test.
- `hosts-worst-case` in `tests/e2e/hosts-dashboard.spec.ts` fails on prod, on main too: the tooltip for cut-off text never opens there, probably because of Linux fonts. It passes on a Mac.

- `linux::space::tests::volumes_are_the_reported_filesystems_and_plan_walks_their_mount` compares two live readings of a disk's usage, so it fails on a host whose disk is being written to. Not from this branch.
- `docker::integration_tests::idle_probe_resumes_within_one_minute_without_stats_while_idle` failed once on prod under load. This branch does not touch that code.
- `AgentStatus.warnings` (such as linger being off) is not shown in the app's setup screen. The warning before install already carries the command to run.
- The iPhone's system log keeps warnings and above, so the new connect, drop and failure lines appear in the desktop log only.
- A CSV export ignores `memory_from`, and the M1 tier counts as present as soon as it has any rows.
- `make mobile-check` ends red on `expo install --check`: Expo has published newer patch versions (jest-expo 58.0.18 and others). It is not from this branch.
- `ce` plan_graph: `check-lane` reads `fn exit(` as an `xit(` test marker.
