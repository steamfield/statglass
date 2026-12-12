# 2 · Developer storage in Disk space

[Implemented](../deliver-developer-utilities.md) · macOS · [Workflow wireframe](wireframes.md#developer-files) · [Shared gates](README.md#shared-acceptance-criteria)

## PRD

A developer finishes a week of parallel branches. The disk is nearly full. No single checkout looks alarming, but many copies of dependencies and build products remain. They want to find the biggest contributors, inspect a real folder and see whether their own cleanup helped.

The owner already uses Disk space for this. One [macOS incident](https://github.com/openai/codex/issues/66829) reported 12.3 GiB of generated files across 57 integrated checkouts. That illustrates the cumulative problem. The [existing categories](../../crates/statglass-collect/src/disk_space/highlights.rs#L70) cover dependencies, Xcode and simulators. The missing answer is how those bytes relate to specific checkouts.

### Journey

1. Run the normal on-demand scan of a local volume. Keep the treemap as default. In the finished report choose **Developer files** beside Contents and Largest files in the existing Table control. Show scan time, volume, exclusions and measurement limits.
2. Rank checkouts by measured build and dependency bytes. Show the candidate root name, distinct worktree path, build output, dependencies and total. Expand to inspect paths. A linked worktree remains separate from its main checkout. Use “Other locations” for recognized outputs without a checkout marker. Keep machine-wide caches separate.
3. **Reveal in Finder** uses the measured folder. Keep this aggregated view read-only. A measured folder can be inspected in Contents before the separate [Trash review](cleanup.md). A missing folder offers a rescan. Explain why allocated bytes and actual free space can differ on shared storage.
4. After a second comparable scan, **Change** sorts signed differences by largest increase. Display both times, previous and current bytes. Use “No earlier scan” on first use and “Can't compare” with the reason for incompatible scans. Offer **Scan again** using the same volume and options. A cancelled scan never replaces a good baseline.

If the scan is incomplete, show measured amounts with a visible limitation and suppress change for the affected scope. Never treat an excluded, folded, moved or unreadable path as zero. A clean scan with no matches explains the supported categories. Existing scans for remote hosts remain unchanged.

**Release test.** Four of five users find the checkout and exact folder responsible for an injected 6 GB build increase in 30 seconds after scanning. All distinguish measured growth from promised savings. For the first release use largest measured output instead of growth.

## RFC

[SpaceService](../../crates/statglass-engine/src/disk_space.rs) retains one report and small highlights. The [tree](../../crates/statglass-collect/src/disk_space/tree.rs) folds children below 0.5% or beyond 120. Comparing visible rows would silently lose hundreds of small folders. Add an accumulator to the local scanner before display folding. Reuse allocation, file identity, exclusions, cancellation and mount rules. Never launch a second filesystem walk.

Two details in [the parallel walk](../../crates/statglass-collect/src/disk_space/walk.rs#L158) affect correctness.

1. The volume report counts a hard-linked inode on the first worker to see it. Exclude multi-link files from per-checkout attribution **before** that test. Show “Shared hard links excluded” and leave the volume total unchanged. Walk the same pnpm fixture in reverse order and require identical checkout totals. A transition between link classes makes the affected comparison unavailable.
2. A failed directory listing currently finishes an empty node. Record incompleteness at the error site and propagate to candidate ancestors independently of the truncated unreadable-path list. Carry skipped paths, ignored listing failures and cap overflow through the scan. Suppress change when the affected scope cannot be proven complete. For limits outside a candidate, describe the scan as partial and never infer a missing checkout.

- First rules cover project-associated `node_modules`, `.next` and Cargo `target` with matching package or Cargo manifest evidence. Skip arbitrary directories named target. Attribute each counted file once to its outermost matched category within a checkout. Never add parent and child totals. Use only names and file kinds already present in a directory listing. A .git file or directory indicates a checkout candidate. Never open it, read HEAD, follow links or run Git. Keep candidate paths distinct and never infer branch or shared repository identity. Label results “Checkout candidates” in the table explanation. Carry candidate and manifest context into child jobs before the display tree can discard them. A path alone identifies an unverified location. Leave custom build directories and machine-wide Xcode cache attribution to existing views.
- Rust emits report-scoped category rows, allocated bytes, completeness and opaque reveal handles. Store the original folder identity independently of display node IDs. Revalidate the report, identity and root before reveal. A replacement or symlink swap fails closed. Limit the index to 4,096 matched roots and 8 MiB of additional retained metadata, whichever comes first. Validate these proposed limits in phase 1. Indicate truncation at the cap and disable change for incomplete scans.
- Retain one bounded previous summary in memory across rescans of the same volume while the dashboard exists. Capture it before replacing the full tree. Keep this single summary separate from the tree and discard it on destruction even after a failed scan. Keep the last complete baseline through failures. Clear on changing host, volume, scope or dashboard destruction. No paths on disk. Pair by volume identity, options, rule version, checkout and folder identity plus relative path. Track a bounded per-root fingerprint of excluded linked entry names and link classes. Any change or overflow disables that comparison. Compare identical complete sets only, flag membership changes and ambiguous shared-file attribution. Never infer removed bytes from missing rows. Let users see present size even without a delta.
- Preserve the existing hide-to-cancel behavior. A cancelled rescan keeps the previous finished report. A cancelled first scan has none. Say “Scan cancelled. Previous comparison saved” only when true. A successful compatible scan calculates deltas before advancing the baseline. Keep the result attached to that report.

## Delivery plan

1. **Measure one scan.** Validate recognition on many tiny sibling worktrees, nested dependencies, shared hard links, clones, hidden folders, package monorepos and large generated trees. Compare enabled and disabled scans on the same fixture. Record elapsed time, peak memory, skipped entries and cancellation latency. Block release on unexplained double counting.
2. **Deliver the ranked breakdown.** Use the existing [SpaceView route](../../src/app/routes/dashboard/disk-space/route.tsx). Test reveal after tree folding, stale reports, host changes, partial access and keyboard expansion. Keep current treemap, largest files and Overview highlights unchanged.
3. **Add change on rescan.** Test A → cancelled → B → C, exclusions, replaced volume, rename, new worktree and cap overflow. Verify signed bytes on the same complete folder, explicit unknown elsewhere and baseline disposal. Persistent history and arbitrary folder scans need separate privacy and lifetime decisions.

## Implementation sequence

Use the [engineering guide](implementation.md). This work is read-only. Coordinate
changes to the directory listing with [Trash T1](cleanup.md#implementation-sequence)
so file identity is gathered once. Neither feature requires the other to ship.

### S1 · Classify before pruning

Start in [Walk::visit](../../crates/statglass-collect/src/disk_space/walk.rs#L153).
Add a fixture with a huge unrelated directory, two worktrees, one 2 MiB target below
the retention threshold, nested packages and a shared hard link. Assert exact bytes
and paths with one worker and several. The normal volume total must remain identical.

1. Opt in explicitly only for This Mac's dashboard scan. Pass the choice through
   [SpaceService](../../crates/statglass-engine/src/disk_space.rs) to
   [Scan::start](../../crates/statglass-collect/src/disk_space/mod.rs#L95).
   Leave the protocol server, remote agent and existing non-dashboard callers off.
   Keep opt-in out of serialized scan requests. Check both production listers and
   test builders if the internal Listing changes.
2. In a **new** `disk_space/developer.rs` inside the collector, classify a completed
   directory listing before draining names. Directory jobs carry nearest candidate
   root and active category handle. A package manifest establishes eligible sibling
   outputs. A nested manifest can supply evidence inside a monorepo. Once in a
   category, descendants inherit it and cannot start another. Never treat dependency
   internals as another checkout. Preserve the exact sibling order passed to
   [record_listing](../../crates/statglass-collect/src/disk_space/tree.rs#L113).
3. Capture unambiguous file kinds and directory IDs in the
   [bulk parser](../../crates/statglass-collect/src/macos/space.rs#L140). The present
   listing stores only directory names. Retain errors for short records, skipped
   entries and lossy names. Feed eligible single-link bytes into a per-directory
   subtotal before `count_files`. Merge once per job without nesting tree, queue
   and accumulator locks. The existing file accounting continues untouched.
4. Freeze results only after the coordinator joins all workers. Use checked sums,
   deterministic tie-breaking by relative location and an explicit truncated state.
   At the cap, stop retaining extra identities, mark the index incomplete and
   suppress comparisons. The ordinary treemap still completes. Keep retained
   names and handles independent of pruned nodes.

### S2 · Bind the table to a completed report

Expose a local read and reveal operation beside [disk_space.rs](../../src-tauri/src/disk_space.rs).
Use a distinct developer target so a folded folder never borrows a treemap node ID.

```text
diskSpaceDeveloperFiles(host, reportId) -> { reportId, finishedMs, scope,
  coverage, rows: [{ location, label, categoryBytes, totalBytes,
  completeness, change, folders: [{ handle, label, category, bytes }] }] }
diskSpaceRevealDeveloperFolder(host, reportId, handle) -> revealed | changed
```

Require the current finished report. Reject running, stale or foreign report handles.
Use a report-scoped opaque location ID. Keep native path and identity evidence in
Rust. Resolve on reveal against the same volume and current folder identity. No path
arguments. The existing `with_scan` also accepts the running scan, so use a dedicated
finished-report accessor. Wire through [nativeDiskSpace](../../src/desktop-transport/native-disk-space.ts)
and [the space mock](../../packages/core/src/mock/disk-space.ts). Add a report-keyed
read beside [useSpaceLargest](../../src/app/routes/dashboard/disk-space/_hooks/use-space-report.ts#L110).
Enable only for the selected tab after completion. Hide it on remote hosts. Do not
key by the current breadcrumb. Reset stale results on report replacement.

### S3 · Compare on successful settlement

[The free settle function](../../crates/statglass-engine/src/disk_space.rs#L246)
already preserves the prior report on cancellation and swaps it on completion.
Capture the previous compact summary before that swap. Compute the comparison once
for the winning completed report, before the boot-only highlights branch in
`SpaceService::settle`. A status read, a new scan or `clear` can settle first.
Never advance a baseline twice. Keep expensive sorting outside the service lock.
Keep retained evidence in memory only, separate from SpaceHighlights.

| Transition | Expected result |
| --- | --- |
| First complete A, then same-scope B | B carries the signed B minus A delta. B becomes the next baseline. |
| A, then cancel or start failure | A remains the finished report. No new delta or baseline. |
| A, then incomplete B, then complete C | B shows measured amounts only. Compare C to A and print both times if scope still matches. |
| New volume, changed include set, host change or dashboard destruction | Forget comparison evidence. Returning to the same mount name does not revive it. |
| Missing folder identity, changed membership or hard-link ambiguity | Current bytes remain visible. Explain why the affected delta is unknown. |

Tie host changes to explicit baseline invalidation in the shell. Guard a finishing
scan with the scope generation so it cannot repopulate a cleared baseline. Preserve
the existing persistent highlights policy. Invalidate a cleanup-affected report as
described in the [cleanup pack](cleanup.md), even if its tab is closed.

**First checks** — `cargo test -p statglass-collect disk_space`,
`cargo test -p statglass-engine disk_space`, `bun run test -- packages/core/src/mock/disk-space.test.ts src/app/routes/dashboard/disk-space`
and `bun run test:e2e -- tests/e2e/disk-space.spec.ts`. Compare scan wall time and
peak memory with classification disabled on the same tree. Record limits before release.
