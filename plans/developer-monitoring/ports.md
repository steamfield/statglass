# 1 · Ports in Processes

[Implemented](../deliver-developer-utilities.md) · macOS · [Workflow wireframe](wireframes.md#ports) · [Shared gates](README.md#shared-acceptance-criteria)

## PRD

A developer starts two branches of the same web app. The second opens on 3001. Before running a migration or restarting a server they need to know which checkout answers on 3000. Searching for “node” gives identical names. Even a correct process match can end at a proxy.

[Vite tries the next port](https://vite.dev/config/server-options.html#server-port). [TidyPorts](https://tidyports.app/) already shows branch and resource context. Our [existing search test](../../src/app/routes/dashboard/processes/route.test.tsx#L150) finds Docker's backend for 5432. The useful improvement is to connect that listener to the individual process row or container detail.

### Journey

1. In Processes, type `3000`. Preserve ordinary search. Offer **Show port 3000** for decimal inputs 1–65535. The header's **All processes → Ports** also lists every visible listener, ordered by port then binding and PID.
2. Show the port, bind address, process, checkout and PID. Start with up to 1,024 endpoints. Show a truncation warning when capped and apply exact port filters before capping. Search accepts an exact number or text in names and checkout labels. A number outside the range gets a correction. Clearing the filter restores all listeners. Keep distinct owners and IPv4/IPv6 bindings visible. Suppress browser actions for shared or ambiguous listeners.
3. Expand a row to see the directory, branch when known, observation time and the individual process. **Copy address** copies a literal endpoint for a loopback binding. For a verified local loopback binding offer **Open as HTTP** and **Open as HTTPS** as explicit user choices. Never guess from port or send a discovery request. For wildcard binds show “All interfaces” and the raw bind value. For other addresses show the binding only.
4. For an unambiguous Docker publication show the container name and host → container port. **View container** opens that container. Leave the proxy visible. No proxy quit shortcut. Keep this view read-only. For a native process, **Show in All processes** clears conflicting search and expands and focuses the exact member by PID and start time. Use the existing member row's confirmation and edition rules there. Never redirect to an app group on exit. Back restores the original Ports filter and scroll position from host-scoped memory.

**No match** says “No matching TCP listener visible to your account” with Clear and Refresh. A failed read says “Couldn't read listeners” with Retry. A denied directory leaves the endpoint usable. A changed binding disables the old actions and offers Refresh. Keep this view local to This Mac. Existing remote process search stays intact.

**Release test.** Four of five developers identify the correct checkout in ten seconds, with no wrong opens, using two Node processes, a different owner on 30000 and an unrelated Docker publication. Separately verify that a database listener receives no automatic traffic.

## RFC

Keep the [five-second port cache](../../crates/statglass-collect/src/macos/ports.rs) and wire rows unchanged. It reports numbers only. Add a local, on-demand Rust read in the macOS collector with a desktop command returning a bounded snapshot of listener records. Fields are generation, observation time, PID, start time in microseconds, address family, bind address, TCP port and metadata status.

Split [listening_ports](../../crates/statglass-collect/src/macos/libproc.rs#L156) before it deduplicates families and converts failed reads to empty results. Preserve that legacy projection for process rows. The new snapshot distinguishes a complete empty result, partial enumeration with a count of unreadable processes, and a failed read. For partial results always show “Some processes could not be read” even if no rows match. Suspend the route's full-table port demand while Ports is active and restore it on exit. Respect demand from other windows. Start with refresh on entry and explicit Refresh, coalescing requests. Label the timestamp. Live CPU figures stay in Processes.

### Checkout identity

Resolve working directories only for current-user listeners on a bounded worker. Recheck PID and start time around reads. Use the nearest verified Git root. First ship directory and checkout labels. A branch is optional and only available when bounded, local metadata reads can be validated. Treat every `.git` pointer as untrusted. Never follow a path into another volume, protected location or symlink. Reject arbitrary absolute paths and traversal outside a verified repository. Leave linked worktree branches unknown if the common repository cannot be verified. Test hostile pointer files and replacements. For a verified detached HEAD show the short revision. A directory is evidence of location, never proof of framework or purpose. No command lines, environments, repository hooks or network mounts. Return unknown on denial, ambiguity, unsupported metadata or a limit. Escape untrusted names. Prevent nested markers in dependencies from silently taking ownership. Reuse this resolver for [Projects](projects.md) only after measuring coverage.

### Container identity and actions

The [Docker collector](../../crates/statglass-collect/src/docker.rs#L399) currently drops binding values when it keeps port keys. Add structured host IP, host port, protocol, container port and container ID from the enabled local engine. Match a known proxy and exact publication, account for wildcard and dual-stack ambiguity, and keep multiple candidates unresolved. Expired inventory, truncation, stopped engines and exposed-only ports never establish a match. Never start Docker to answer a row.

Commands accept opaque row references, revalidate generation and socket ownership before actions, and refuse stale targets. Build HTTP URLs from validated loopback literals and an allowed scheme in Rust, bracket IPv6 and use the existing platform opener. No arbitrary URL or shell input. A process can still exit after validation. Drop snapshots on host change or close.

## Delivery plan

1. **Prove attribution.** Compare native results with known fixtures for Vite, two sibling worktrees, a detached HEAD, IPv6, a shared socket, unreadable directories and rapid PID reuse. Measure latency with many listeners. If ownership fails, retain the directory and mark branch unknown.
2. **Deliver Ports.** Add the local snapshot, exact filter, accessible details, copy and explicit open. Verify stale actions, unsupported editions, empty versus failed reads, malicious text, double refresh and restoring All processes. Test the time target before adding integrations.
3. **Resolve proxies.** Add Docker publication data and container navigation. Test disabled Docker, TCP versus UDP, conflicting binds and engine switches on Docker Desktop and OrbStack. If the runtime cannot establish a unique mapping, ship proxy details alone.

## Implementation sequence

Follow the [engineering guide](implementation.md) for registration, mocks and teardown.
P1–P3 are the first release. Keep the existing search and public process row contract intact.

### P1 · Produce a trustworthy listener snapshot

Start beside [listening_ports](../../crates/statglass-collect/src/macos/libproc.rs#L161).
Extend its existing test with two controlled listeners, one IPv4 and one IPv6, and
a non-listening socket. Use a synthetic decoder fixture for partial reads and shared
ports. Verify the SDK layout on supported Macs before interpreting addresses. The
existing decoder only needs a subset of the socket fields. Never guess offsets from
a single capture. If a binding cannot be decoded, keep the number, label the address
unknown and omit endpoint actions.

Extract one lower-level iterator or callback emitting validated TCP bindings and a
read outcome. Keep the old `listening_ports` wrapper sorted and deduplicated, with
its reusable scratch buffers and [PortCache](../../crates/statglass-collect/src/macos/ports.rs)
cadence. The new **snapshot** uses `list_pids`, `bsd_info` and `start_time_us` directly
on demand. Restrict to the current user before reading descriptors. Distinguish gone
processes from access failures and descriptor-list truncation. Deduplicate duplicate
descriptors by owner, family, address, scope and port. Preserve distinct process owners.
A failed PID listing fails the request. Do not invoke process sampling to refresh
this snapshot. Measure the cost of both the legacy hot path and an explicit read.

### P2 · Resolve the location and own the action

Add a **new** collector module beside [macOS processes](../../crates/statglass-collect/src/macos/processes.rs).
Implement one bounded lookup taking a process identity and returning a directory,
optional checkout evidence and reason when unavailable. Recheck the UID and start
time at both ends. Keep filesystem work off the sampler. Resolve each matching
process once per snapshot, irrespective of socket count. Limit ancestor walking
to 32 levels on the same local volume. Stop on denied or ambiguous components.
A late metadata result can never be attached to a different owner.

Proposed shell contract in a **new** `src-tauri/src/listeners.rs`, with the registry
owned by [AppState](../../src-tauri/src/state.rs). Names below are transport methods.

```text
readListeners(host, exactPort?) -> { snapshot, observedMs, partial, truncated,
  unreadableCount, rows: [{ row, pid, startTimeUs, process, port, binding,
  location, publication, actions }] }
listenerAction(host, snapshot, row, action) -> copied | opened | changed | unavailable
releaseListeners(host, snapshot) -> unit
```

Validate a provided port as an integer from 1 through 65535. Accept only copy,
open HTTP and open HTTPS action variants. If clipboard writes remain in the existing
desktop clipboard helper, return the validated endpoint for copy and report success
only after the write resolves. Never send a URL from the client. Re-read all matching
owners before an action. Disable opening on ambiguous ownership, stale generations
or incomplete verification. Reserve a generation before scheduling work. Supersede
on Refresh and release only the matching generation. No stale action automatically
retries. Test a listener changing processes while the review row is open.

### P3 · Connect the page

In [ProcessesRoute](../../src/app/routes/dashboard/processes/route.tsx) split the view
switch from the mounted table consumer. The existing table owns its current
[useProcessInterest](../../src/app/hooks/use-process-interest.ts) demand. Ports requests
no periodic rows. Persist view-local sort and search above the switch. Run numeric
input through the existing search until **Show port** is explicitly chosen.
Use an exact-port reread only for a truncated list and release that scope on Clear.

For **Show in All processes**, wait for a fresh full batch, find the exact member
by PID and start time, expand its group and scroll the virtual table to its member
key. Reuse [liveGroupRows](../../src/app/components/process-group-table/live-group-rows.ts)
and member refusal rules. A missing process gets “Process ended” with Back. Never
select a group or signal directly from a listener. Verify the former hover, sorting,
column selection and keyboard behavior after returning.

### P4 · Join enabled Docker publications

Start with [inspect_unpooled](../../crates/statglass-collect/src/docker.rs#L346).
Preserve the existing exposed-port strings. Add a local projection for structured
publications at the point where binding values are available. Read from the enabled
engine's [snapshot and detail owner](../../crates/statglass-engine/src/docker/mod.rs).
Avoid per-row live inspection. If the inventory lacks bindings, request one bounded
refresh for the expanded proxy and show unknown until verified. Key the join by
engine identity, inventory generation, protocol and host binding. Require unique
ownership across the relevant inventory. Engine replacement invalidates both the
join and navigation. Test an exposed-only 5432 and a published 15432 → 5432 together.

**First checks** — `cargo test -p statglass-collect listening`,
`cargo test -p statglass-collect ports`, `bun run test -- src/app/routes/dashboard/processes`
and `bun run test:e2e -- tests/e2e/process-selection.spec.ts`. Include the new shell
tests and the Docker suites when their slices land. If the native address or ownership
proof fails, release inspection only and record the unsupported cases.
