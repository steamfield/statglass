# 3 · Compare hosts over one interval

Proposed · Mac dashboard with Mac and Linux hosts · [Workflow wireframe](wireframes.md#compare-hosts) · [Shared gates](README.md#shared-acceptance-criteria)

## PRD

A test suite ends three minutes later than usual. One worker was busy while another appeared idle. Switching dashboards changes the observation time and makes it hard to see when the workers diverged. The developer needs to choose which machine and time to inspect next.

The owner watches distributed tests already. [Playwright describes uneven file-level sharding](https://playwright.dev/docs/test-sharding). [Hosts](../../src/app/routes/dashboard/hosts/route.tsx) already shows all machines, and [rr detection](../../plan/decisions.md) groups peers while there is demand. Sampling a lock every minute can miss short runs. The comparison must work after the lock disappears and without rr.

### Journey

1. Choose **Compare** in Hosts, select two to four machines and a fixed 5, 15 or 60 minutes ending now or at an entered time. Show the date and local time zone. Default to the last 15 minutes. Disable Compare with fewer than two hosts and explain the minimum. **Compare peers** from a running rr group preselects visible peers and the origin. Place the action alongside the host card link to avoid a nested button. Preview the selection and edit it. Never silently drop a fifth peer.
2. Replace the grid with aligned CPU strips using the same 0–100% host scale. Preserve host order. A cursor spans all strips. Hover to read, click to pin, arrows step through time and Escape clears the pin. Each row reports the measured bucket average, resolution and gaps. Keep moving data out of this view. **Refresh** re-reads this interval. **End now** advances it.
3. Switch to memory used in bytes while retaining the same instant. Capacity is context where known. High CPU on a small machine cannot establish throughput. Memory use alone cannot establish pressure. A blank interval says “No samples” with a reason when known.
4. Select a worker and **Inspect interval** to see its recorded series at the selected time and nearby buckets. Offer a link to the host's Timeline only when it can retain that interval. Back restores the comparison, selected time and original dashboard host. Done returns to Hosts.

No inferred start or finish, test result, automated diagnosis or worker ranking. The question is where to investigate. An offline host may have usable mirrored history. A failed query gets a per-row Retry. An empty mirror gets a coverage explanation. Show delayed sync as missing tail, never as zero load.

**Release test.** Four of five developers locate the deliberately constrained worker and the correct minute within 30 seconds. Repeat with a missing interval. No one should describe an unmeasured worker as idle.

## RFC

Reuse [queryHistory and historyGrid](../../src/app/hooks/use-history-series.ts#L61) with explicit host IDs. The current hook reads the selected host. A comparison view within Hosts owns independent queries keyed by host, metric, time bounds, resolution and clock correction. Read existing local history or the host mirror. Do not switch the global host per row or subscribe every worker to a full live feed.

### Clock alignment

Store one frozen controller interval `[start, end)` and pinned instant. Capture the controller-to-host offset once per selection. [RemoteHostStatus](../../src-tauri/src/remote/contracts.rs#L66) defaults to zero before a measurement. Add a local Rust transport read for selected hosts that snapshots [HostClock](../../crates/statglass-session/src/clock.rs) observation age and offset together. Distinguish a measured zero from unknown. Initially require an observation no older than 60 seconds at capture, four [normal ping periods](../../crates/statglass-session/src/source.rs#L930). Verify this with real reconnect and sleep fixtures. Keep a frozen comparison labelled with capture time. On refresh or resume recheck validity. Offline hosts without a usable observation can still open their own history outside the comparison.

Validate time domains against a known skew fixture before delivery. For host-clock history add the offset to request bounds and subtract it from returned timestamps, gaps and coverage exactly once. Local offset is zero. Use [hostTime](../../packages/core/src/host-clock.ts) and invalidate the affected row on a clock step of at least `CLOCK_STEP_THRESHOLD_MS`. Re-query on Refresh with a new captured offset. Historical clock changes cannot be reconstructed from today's offset. Label corrected remote rows approximate. If the offset is absent or unreliable, show “Clock unavailable” and exclude that row from aligned readings until refreshed.

### Plotting and query limits

- Use unlabelled `cpu.total` and `mem.used` as in [host cards](../../src/app/routes/dashboard/hosts/_components/host-cards.tsx#L172). Set a common target of at most 240 points per host with automatic tier selection. Rust supplies periods, gaps and aggregation. Use timestamps, never array positions. Read only a bucket covering the cursor, show its actual bounds and flag intersections with explicit gaps. [HistoryPage](../../packages/core/src/generated/types.ts#L1633) supplies no measured fraction. Never invent a percentage of coverage. Match [historyGrid](../../packages/core/src/history-grid.ts) by omitting the whole bucket if it overlaps an applicable gap, even if an average exists. Cut the line at gaps. Offer a text table. Use a common byte scale for memory with the maximum visible value as the shared upper bound. Label the scale and metric in the chart header. Respect configured units.
- Limit to two simultaneous reads, one selected metric at a time. Stop scheduling when hidden. Ignore obsolete responses on navigation, host removal, range changes and refresh. Preserve successful rows. Refuse invalid dates, duplicate hosts, future bounds or a range outside allowed presets. Resolve ambiguous local times with a displayed UTC offset.
- [RrJob](../../packages/core/src/generated/types.ts#L3069) supplies peers and a start indication. Use peer IDs only for selection. Keep the manual range authoritative. No new run records, remote payloads or persisted command strings.

## Delivery plan

1. **Prove alignment.** Use synthetic simultaneous spikes on two hosts with a 120 s clock difference, different tiers and a sleep gap. Check first and last bucket boundaries, measured zero versus cold-start zero, expired offsets, clock steps and stale mirrors. If offset handling cannot be validated, hold synchronized readings.
2. **Ship manual comparison.** Start with CPU, picker, pin and in-place interval inspection. Verify no global host change, no requests after leaving, keyboard navigation, units and partial failures. Compare with existing Hosts under four-host load.
3. **Add memory and rr entry.** Test disappearing jobs, five peers, duplicate origin, offline peers and unknown host IDs. Trial on an actual distributed run. Defer run markers, disk device normalization and iPhone until the task test demonstrates value.

## Implementation sequence

Use the [engineering guide](implementation.md). The shared history API already takes
an explicit host. The only new native fact needed is whether its clock was measured.

### C1 · Prove the time conversion

Start in [HostClock](../../crates/statglass-session/src/clock.rs). Add a single
observation accessor returning an optional projected host time and observation age
from **one** locked observation and one continuous-time reading. Factor the
calculation into a deterministic function beside `observe_at`. Reading `now_ms` and
`age_ms` separately can mix two pongs. Preserve the existing public accessors.
Test never observed, a measured zero offset, 60,000 versus 60,001 ms age, a replacement
observation, a backwards wall step and elapsed time spanning sleep.

Expose a read-only local command beside [RemoteManager::source](../../src-tauri/src/remote.rs#L137).
Do not call `RemoteManager::now_ms` for this read. Its fallback to controller time
hides missing observations. Resolve each selected source once, without a new dial.
Apply the age rule in Rust. The command reads controller state, never the network.

```text
comparisonClocks(hostIds) -> { capturedMs, rows: [
  { host, state: local | measured, offsetMs, ageMs }
  | { host, state: missing | stale | removed }
] }
```

Keep the input order. Validate two to four distinct IDs. Treat a host removed during
the read as one unavailable row. Never reuse the previous connection's measurement
after [source replacement](../../src-tauri/src/remote/registration.rs). If a source
changes in flight, discard its result. Check the actual desktop time domain with
a current mirror before changing any request math. The clock read uses the desktop
adapter only. Do not extend Hello, HostSummary or the pairing format.

### C2 · Align one metric in a pure route model

Add **new** `hosts/_lib/comparison.ts` under the dashboard route. Feed it frozen
bounds, the clock results and per-host HistoryPages. Use [hostTime](../../packages/core/src/host-clock.ts)
for each request and [historyGrid](../../packages/core/src/history-grid.ts) in host time.
Translate grid coordinates back for display only. Keep the actual grid anchor, even
when the first measured point starts late. At a pinned instant compute the containing
half-open bucket from that anchor. Never index a remote row by another row's bucket.
Do not carry the previous value across an omitted bucket.

Concrete fixture, in milliseconds relative to a common test epoch, with no wall-clock sleeps.

| Input | Studio | Linux |
| --- | --- | --- |
| Controller interval | [0, 60,000) | [0, 60,000) |
| Offset | 0 | +120,000 |
| Requested bounds | [0, 60,000) | [120,000, 180,000) |
| Spike bucket in source time | [20,000, 30,000) | [140,000, 160,000) |
| Pin at 25,000 | Show Studio's average | Show Linux's average over 20,000–40,000 controller time |
| Add a CPU gap at 155,000–156,000 on Linux | Unchanged | Suppress the entire overlapping Linux bucket |

Repeat with a negative offset, a gap for an unrelated module, an open-ended gap
and a cursor exactly on the end boundary. In the browser use real
[queryHistory](../../src-tauri/src/commands.rs#L131) shapes through mock transport.
Use 10 s and 20 s buckets for the fixture. Never encode the wireframe's one-minute
example as a production interval.

### C3 · Deliver the frozen comparison

Create a route-local `useComparison` for the selected generation. Use a two-slot
queue of explicit [history queries](../../src/app/hooks/use-history-series.ts#L61).
Include host, metric, corrected bounds, point budget and clock generation in each
query identity. An old in-flight read counts against concurrency until it settles.
Drop obsolete queued work, suppress placeholder data across hosts and release slots
on error. Retry only the failed row when its clock remains valid. Otherwise recapture
clocks for the same frozen range. A clock step invalidates the affected alignment.
Keep successful siblings visible. No interval timer or automatic advancing edge.

Place the picker beside [Hosts actions](../../src/app/routes/dashboard/hosts/route.tsx).
Keep the grid mounted only in browse and selection modes. Scope
[recent interest](../../src/app/routes/dashboard/hosts/_hooks/use-hosts-recent-interest.ts)
to those modes and release it while inspecting history. Do not mutate global host
selection or the saved chart window. Keep Back state in this route. On removal
show “Host removed” and let the user edit their selection. A single remaining
host can still be inspected but cannot start a new comparison alone.

### C4 · Extend without changing the time model

Add memory as a metric switch using the same bounds and pin. Share the maximum
across measured hosts only and give all-zero data a finite scale. Use the
[rr card model](../../src/app/routes/dashboard/hosts/_lib/host-card-model.ts) as a
selection hint. Union the originating host with valid peer IDs, remove duplicates
and show unavailable peers explicitly. Capture the chosen set on submit. A later
lock update must never replace it. Confirm navigating back reacquires normal demand.

**First checks** — `cargo test -p statglass-session clock`,
`bun run test -- packages/core/src/history-grid.test.ts src/app/routes/dashboard/hosts`
and `bun run test:e2e -- tests/e2e/hosts-dashboard.spec.ts`. Add a shell test for
the clock command. Run `make mobile-rust-check` for the shared session change.
Verify host-local history still works when Compare cannot align a remote clock.
