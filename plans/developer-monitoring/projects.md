# 4 · Resource usage by checkout

Proposed · This Mac · depends on the [Ports resolver](ports.md) · [Workflow wireframe](wireframes.md#projects) · [Shared gates](README.md#shared-acceptance-criteria)

## PRD

A developer runs an editor, two coding agents and several test watchers. The Mac begins swapping. Processes says that Node and rust-analyzer are large. The decision is which checkout to close. Most of the workers have no listening port.

[A macOS user report](https://github.com/anthropics/claude-code/issues/45507) describes accumulated backend processes. It motivates investigation, not a claim that any particular worker is abandoned. The existing [Processes route](../../src/app/routes/dashboard/processes/route.tsx) groups by app. Add **Projects** to the same view menu as Ports. Preserve the app view by default.

### Journey

1. Choose **Projects**. Sort by summed process memory. Each checkout gets a distinct row, even for two copies on the same branch. Show a short path disambiguator, process count, CPU and memory. Show how many visible processes have a verified working directory inside a checkout.
2. Expand the largest checkout. See each contributing process, PID, elapsed time and listening ports. Explain “Grouped by working directory. Shared tools may serve other projects.” Show the full path on focus. Keep an **Unassigned** group with reasons for missing evidence. It stays last and searchable.
3. Search by checkout or process. A process match reveals the whole checkout with matching rows highlighted and “Showing all processes in this checkout.” Never silently change totals under search. Preserve selection through live reordering.
4. Select an individual worker to expand its details inline. **Show in All processes** uses the same PID and start-time handoff as Ports. Back restores the expanded checkout and focus from memory. The existing [detail page](../../src/app/routes/dashboard/processes/detail-route.tsx#L51) only adds disk I/O. Let the developer decide whether to close a task via existing guarded controls. Never offer Quit project, bulk selection across checkouts or an “orphan” verdict.

Resolving shows progress and partial coverage without emptying the table. Zero matches offers Clear. Zero verified roots explains the coverage restriction and offers All processes. A stale association moves to Unassigned. When a selected process exits, close its actions and keep a brief “Process ended” message.

**Release test.** Four of five developers find the checkout responsible for the largest observed process footprint and identify a contributing worker within 20 seconds. Include two checkouts named alike, a multi-root language server and a denied process. Ask which memory would actually be freed. The UI must never promise a saving.

## RFC

Expand the local Ports resolver only after benchmarking a full process list. Do not inherit a parent directory across arbitrary child processes. Use the nearest verified checkout containing the observed working directory. Mark known multi-root tools unassigned when their sole owner cannot be established. Never use executable name, common branch, remote URL or a shared build path as an identity.

- In Rust, associate the same current-user process batch used by [live process rows](../../crates/statglass-ipc/src/process.rs) with a bounded directory snapshot. Use a checkout key scoped to the session and rooted in volume and directory identity. Distinguish linked worktrees and nested repositories. A process can belong to at most one group. Treat a process with a changed directory as unassigned until verified again. Label the last resolution time, since directory changes between reads can go unnoticed. No full path in stored series, exports or remote feeds.
- Return a generation, process identities, assignment status and totals from the same sample. Sum each distinct PID and start time once. CPU uses percent of one core and can exceed 100%. For missing CPU show measured subtotal with coverage or a dash when none. Memory is the sum of displayed process readings, which can share pages. Never divide it by physical RAM to claim system share. Expanded members and totals advance atomically.
- Resolve in batches off the sampler thread only while this view is visible. Start with 32 identities per work batch and a five-second freshness limit. Fairly revisit active identities. Invalidate on directory changes, exit, PID reuse, host change and teardown. Treat expired or unprocessed rows as unassigned. Prevent duplicate lookups with Ports. Measure before choosing final limits. Keep the normal app table independent. Never persist a checkout identity across a dashboard session.
- Add a desktop-only transport result for the grouped view, reusing existing process identities and action refusals. Guard individual actions with a fresh identity check. Never redirect an action to a group leader or a replacement PID. Discard late generations. No additional history writer.

## Delivery plan

1. **Validate before building UI.** Run real editor, language server, agent and test watcher fixtures in two Git worktrees. Measure correct assignment, unknown count, metadata latency and visible CPU with 500 processes. Require zero false checkout assignments and at least eight of ten known project-specific workers correctly grouped within five seconds in the fixture. If the result falls short, retain per-listener details and defer Projects.
2. **Deliver read-only grouping.** Extend Processes with stable sorting, disclosure, coverage and unassigned reasons. Test detached branches, same basename, changed directories, PID reuse, missing CPU, duplicated helpers, inaccessible roots and unmount during a batch. Assert actual members, units and subtotals. Verify All processes remains unchanged.
3. **Connect existing details.** Test search and Back, a disappearing worker, action restrictions and switching from an expanded checkout to Ports. Check the usability target against ordinary app grouping. Historical checkout attribution would require new retention and privacy decisions and stays out.

## Implementation sequence

Follow the [engineering guide](implementation.md). Do not start J2 until P2 has
proved checkout evidence for processes without listeners. First measure how often
a working directory really distinguishes the user's concurrent checkouts.

### J1 · Test both attribution and throughput

Start with the P2 resolver and independent, known process identities. Include a
watcher in a nested package, a shared editor, a process that changes directory,
two linked worktrees and a process that exits during lookup. Record expected and
observed assignments, unknown reasons, latency and native call counts. An identity
with conflicting ownership stays unassigned. If the only evidence is a working
directory, describe grouping by location and avoid claiming exclusive ownership.

A five-second target for 500 processes requires at least 100 lookups per second.
At 32 identities per batch this takes 16 batches. Running one batch per 1 Hz sample
would take 16 seconds. Let one bounded worker drain batches between samples while
visible. Prioritize new identities and rotate through expired ones fairly. Track
continuous time for expiry. Stop at the end of each batch if demand was withdrawn.
If the budget fails, reduce the proposed coverage or defer the feature explicitly.
Never increase sampler frequency to rescue it.

### J2 · Build the Rust projection with synthetic samples first

Add a **new** pure module under `crates/statglass-engine/src/` accepting one
[ProcessBatch](../../crates/statglass-engine/src/bus.rs), the immutable assignment
snapshot and a monotonic observation time. Keep this model independent of Tauri.
The resolver supplies an opaque checkout key derived from verified root identity.
Use the exact process identity as a map key. Ignore expired and mismatched assignments.
Remove missing identities after each full batch. On a conflicting duplicate, exclude
the duplicate from the sum and flag incomplete data. Never clone history rows,
app-group targets or truncated top-N tables into project totals.

```text
ProjectFrame { generation, sampleMs, resolvedAtMs, assigned, visible, groups }
ProjectGroup { key, label, locationHint, memoryBytes, cpuSubtotal,
               cpuMeasured, members }
ProjectMember { pid, startTimeUs, process, memoryBytes, cpuPct?,
                ports?, evidence | unknownReason }
```

Example acceptance fixture. PID 7 at start A contributes 300 MB and 140% CPU.
PID 8 at start B contributes 200 MB and unknown CPU to the same checkout.
The group displays 500 MB and 140% measured for 1 of 2 workers. A third unknown
worker contributes only to Unassigned. On the next tick PID 7 at start C has
no old membership, even if the executable is unchanged. Filtering for PID 8's
name retains the original group total and reveals both members on the first tick.
Assert the complete groups, member keys, coverage and order on both ticks.

### J3 · Feed the view only while it is visible

Use the existing [process interest union](../../packages/core/src/process-interest.ts)
with a full-table view and ports when needed. Never change collector interest
directly behind [LiveRegistry](../../crates/statglass-ipc/src/live/registry.rs).
In the desktop shell, use a dedicated view-scoped subscriber to the local
[engine bus](../../crates/statglass-engine/src/bus.rs#L146), following
[the host watcher](../../src-tauri/src/state.rs#L560) for access, with explicit
`recv_event` handling. The existing sampler publishes one shared process batch.
A second observer is enough. Never re-enumerate processes for measurements.

- Add `subscribeProjects(host, onFrame)` returning a scoped release function in the
  adapter. Model the native stream ID, channel, close and visibility hooks on
  [DockerStreams](../../src-tauri/src/docker.rs). Keep project data out of shared
  LiveMsg and the remote protocol. Bind one stream to the actual dashboard window,
  current local host and view generation. Unsubscribe by exact ID. A late successful
  setup after unmount immediately closes itself. A dead receiver releases its worker.
- Pass only the latest immutable process batch to projection. Keep a bounded set of
  unique lookup keys. Resolve directories off the async receiver and never wait for
  directory metadata to deliver a frame. Apply new evidence to the next complete
  batch. Drop results for exited identities and invalidated generations. On lag,
  discard stale state and wait for the next full batch. On close, show disconnected
  and remove actions. Paused or hidden views release the worker and indicate stale
  readings until a fresh frame arrives.
- Normal live process delivery can coexist with this observer. Measure the extra
  serialized bytes, UI work and native CPU against All processes. Avoid mounting the
  normal table or subscribing its selectors in Projects. If double delivery breaches
  the performance gate, hold release and move the projection to a single desktop
  delivery branch before expanding scope. Preserve other window consumers.

### J4 · Render and hand off

Reuse the P3 view picker and exact-member navigation. Use the existing grouped
table disclosure and row-hold helpers. Do not supply aggregate quit targets.
Derive search visibility and sort from the complete frame without recomputing
membership in React. Keep disclosure keyed by checkout ID and focus by PID plus
start time. The unassigned group has its own stable ID. Show observation age and
distinguish a pending lookup from denial. Treat an empty batch as a measured empty
result. Reset all selections on host change.

**First checks** — add projection tests under the new module and run
`cargo test -p statglass-engine projects` and `cargo test -p statglass projects`
once those tests exist. Run `bun run test -- src/app/routes/dashboard/processes src/app/components/process-group-table`
and `bun run test:e2e -- tests/e2e/process-selection.spec.ts`. Verify a second window
retains its normal process feed after Projects closes. Record worker shutdown,
cache size, measured assignment rate and before/after CPU on the same workload.
