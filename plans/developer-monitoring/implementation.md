# Implementing developer monitoring

Original implementation guide for the [six packs](README.md). See the [delivery log](../deliver-developer-utilities.md) for completed work. Paths and symbols below refer to
the reviewed baseline `4b043685`. Names in contract sketches and files marked **new** are
proposed. Check the current tree before editing. Each pack has a technical handoff under
**Implementation sequence**. Start with one feature and ship its smallest useful path.

## Pick a starting point

| Pack | First executable change | Evidence required before extending scope |
| --- | --- | --- |
| [Disk space polish](disk-experience.md#implementation-sequence) | U1. Reproduce a deep rescan that reuses a folder ID for a different folder. | Return to the intended location without handing an old action to the new row. |
| [Move to Trash](cleanup.md#implementation-sequence) | T1. Verify scan-time identity survives pruning and a replaced file is refused. | Review-only policy first. Native move safety and folder acceptance are separate decisions. |
| [Ports](ports.md#implementation-sequence) | P1. Add a loopback fixture beside `reads_a_listening_port_of_its_own`. Keep the old numeric projection green. | Separate address families and partial reads on a real Mac. Then prove working-directory coverage. |
| [Developer files](storage.md#implementation-sequence) | S1. Drive one synthetic tree through the existing scan workers with a tiny build folder the display tree will discard. | Identical attribution in opposite traversal orders. Then attach the summary to a finished report. |
| [Compare hosts](compare.md#implementation-sequence) | C1. Test an unobserved clock and a measured zero at the same simulated time. | One skewed pair of histories aligns without filling gaps. Then build the picker. |
| [Projects](projects.md#implementation-sequence) | J1. Reuse P2 on a measured full process list. Record accuracy and latency before any UI. | Pass the attribution gate. Then deliver one grouped batch through the native and mock adapters. |

**Remaining scanner work.** Review the current listing and retained identities before
starting Trash feasibility. Folder reveal does not establish a safe move operation.
T1 and S1 both extend the bulk listing. Land one representation of kind and identity
before either consumer depends on it. T2–T3 do not require category inference.
T4 depends on U1 for navigation and T5 requires independent folder evidence. U4
needs S3 for comparable measurements. Never authorize T5 using S1's display labels.

P1–P3, S1–S2 and C1–C3 each deliver a useful Mac feature. S and C have no dependency
on P. J needs P2 and P3, including the return-to-process behavior. P4, S3 and C4 are
independent extensions. Avoid a shared project database. A disk candidate can survive
a process exit, a PID can change directories and a worker can run several jobs.
No stable identity across these domains has been established.

## Trace one request before coding

1. Read the feature's existing route test and the native owner linked in its pack. Record
   the current result with one fixture. Add the first failing assertion at the boundary
   where the new fact becomes knowable. Preserve the existing default view in the fixture.
2. Keep OS reads in `statglass-collect`, behind the platform gate. Follow the existing
   [crate edges](../../scripts/architecture/crate-edges.json). The shell depends on
   `statglass-engine`, which already [exposes selected collector APIs](../../crates/statglass-engine/src/lib.rs#L114).
   Expose narrow functions or a result type there. Never add a shell-to-collector dependency.
   Leave local presentation payloads in the shell. Keep native handles, paths used for actions
   and worker state behind that boundary. Only serializable display values cross to the view.
3. Register Tauri commands in [lib.rs](../../src-tauri/src/lib.rs). Use the
   [command helpers](../../src-tauri/src/commands.rs) for blocking work. Validate the real
   window label and host in Rust. For local-only operations call
   [AppState::local_host](../../src-tauri/src/state.rs#L277) before any OS access.
   Gate storage with its existing edition check. For Ports and Projects propose one
   `process_locations` field in [Edition](../../src-tauri/src/edition.rs), available only
   in the unrestricted macOS build. Check it again in the command. Leave Quit tied to
   `process_signal`. Update edition serialization tests, the mock edition and test literals.
4. Use `make bindings` after changing Rust signatures. Inspect generated diffs for incidental
   wire or phone changes. Add methods to [Transport](../../packages/core/src/transport/contracts.ts),
   compose the adapter in [createTauriTransport](../../src/desktop-transport/native.ts) and
   the deterministic fixture in [createMockTransport](../../packages/core/src/mock-transport.ts).
   Use the existing `Pick<Transport, ...>` pattern. Keep the [phone seam](../../apps/mobile/src/data/seam.ts)
   unchanged. Test a browser demo and a native adapter with the same fixture shape.
5. Use `CommandResult` and [CommandError](../../crates/statglass-ipc/src/error.rs).
   Distinguish invalid input, unknown host, remote refusal and unexpected worker failure.
   Expected absences such as unreadable locations and unmeasured clocks are tagged outcomes
   in successful payloads. An empty collection means a completed read. A failed read
   never becomes an empty collection. Return bounded, user-safe messages without paths.
   Test malformed command input at deserialization and semantic validation separately.
6. Keep hooks and components beside their owning route. Use the existing host-scoped
   providers. Keep numeric timestamps in milliseconds except process start identity in
   microseconds. Validate safe integers, finite values and ranges. Opaque IDs are strings.
   No paths, user queries, branches or PIDs in URL state, query keys, settings or logging.
   Preserve sensitive navigation state in route memory only. On host change discard it.

## Window and work ownership

| Event | Ports and Projects | Developer files | Compare hosts |
| --- | --- | --- | --- |
| Enter | Read edition, local host and visibility first. Start one view generation. | Read only a selected, settled local report. | Capture selected clocks and range on explicit Compare. |
| Change filter | Filter in memory, except an exact port absent from a truncated snapshot needs a scoped reread. | Sort retained rows, never rescan. | Cursor movement is local. Range and metric changes invalidate pending reads. |
| Hidden or occluded | Invalidate work and release metadata, channel and demand. | Preserve existing scan policy. Dashboard hide cancels a running scan. | Stop scheduling reads. Preserve pinned time. |
| Resume | Acquire a new generation and fresh identities. | Re-read actual status and report ID. | Revalidate clocks before showing aligned readings. |
| Leave, reload or destroy | End the matching generation even if subscription setup is pending. | Unmount drops view caches. Dashboard destruction clears both report and baseline. | Cancel queued reads, detach observers and ignore late completions. |

Trash has a separate command lifecycle. An unsubmitted ticket expires on hide.
A submitted operation has one native owner through completion. Neither a component
cleanup nor a retry may repeat it. See [T4](cleanup.md#implementation-sequence).

For native cleanup follow [window visibility](../../src-tauri/src/windows.rs), the page-load
and destruction callbacks in [lib.rs](../../src-tauri/src/lib.rs), and
[DockerStreams](../../src-tauri/src/docker.rs) for scoped release. Handle host removal,
replacement, pause, display sleep and shutdown as well as React unmount. A command already
in an OS call may finish. Check cancellation before the next unit of work and compare its
generation again before publishing or acting. Never hold a registry lock over I/O, channel
delivery or await. Snapshot immutable inputs, release the lock, work, then commit only
if the owner still matches. No feature needs a general task scheduler.

## Handoff after each slice

Record the fixture, changed symbols, commands and results, screenshots where applicable,
measured limits and any remaining hardware checks. Exercise a late reply from the previous
view after the next view is ready. Test the old behavior with the new mode off. Keep each
slice removable through its route entry and command registration without a database rollback.
Run the [shared checks](README.md#shared-acceptance-criteria) before release. The scoped
commands in each pack are starting points. A filter matching zero tests is a failed check.
