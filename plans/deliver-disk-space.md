# Disk space improvements

Status: proposed. Implementation has not started. Baseline `4b043685`, 2026-12-12.

**Start with A1 only.** A user who scans again after cleaning up should land back in the
folder they were inspecting. Ship that improvement without waiting for a file operation
or a change to the treemap. This plan orders the work in the existing
[UX pack](developer-monitoring/disk-experience.md), [cleanup pack](developer-monitoring/cleanup.md)
and [storage pack](developer-monitoring/storage.md). Use those for the detailed contracts.

Keep the current Disk space page, scanner, single-click navigation, linked hover and
keyboard controls. Start on This Mac. Leave remote scans read-only. See the
[workflow wireframes](developer-monitoring/wireframes.md#scan-again) for the intended
transitions and the [design system](../plan/design-system.md) for presentation.

## A. Keep your place

- [ ] **A1 · Restore after Scan again.** Follow [U1](developer-monitoring/disk-experience.md#implementation-sequence).
  Start with a failing test in [route.test.tsx](../src/app/routes/dashboard/disk-space/route.test.tsx).
  Open three folders, sort by size and focus a child. In the replacement fixture reuse
  the old folder ID for an unrelated directory and assign the surviving folder a new ID.
  Assert the breadcrumb, table contents, sort and focus all belong to the surviving folder.
- [ ] In [HostSpace](../src/app/routes/dashboard/disk-space/_components/space-view.tsx)
  capture a one-use return location above the report key. Keep the keyed remount.
  [useSpaceScan](../src/app/hooks/use-disk-space.ts) currently writes start status to
  the query cache and handles errors internally. Return the accepted status or a
  failure outcome to the initiating view as well. Bind the restore request to the
  accepted scan ID. Ignore late results after a new request, navigation or host change.
  Use U1's read-only retained-tree lookup. A restored name never authorizes an action.
- [ ] **A2 · Inspect siblings.** Follow U2. From Largest files, open the containing
  folder and return to the original list position. Explain a pruned result and offer
  Finder. Preserve Escape and Command-Up.
- [ ] **A3 · Confirm actions in place.** Follow U3. Keep copy feedback with the row,
  announce it to assistive technology and show retryable errors beside the table.
  Test with a delayed reply after a second row has been selected.

**Ship A when** one rescan returns to a surviving folder with zero extra navigation
clicks. If the folder is gone, show the nearest retained ancestor and explain why.
A cancelled or failed rescan keeps the previous report when available. Returning to a
different host, volume or scan scope must not restore the old selection.

## B. Review one local file before moving it to Trash

- [ ] **B1 · Verify feasibility before offering the action.** Follow [T1–T3](developer-monitoring/cleanup.md#implementation-sequence).
  Preserve scan-time identity in both the tree and largest-file results. Test changed
  files, renamed ancestors and reused paths. Prove the native move acts on the reviewed
  object in an isolated test account. Keep Finder as the fallback if this cannot be established.
- [ ] **B2 · Deliver the review flow.** Start with eligible individual Downloads files
  under the [eligibility policy](developer-monitoring/cleanup.md#eligibility-is-a-positive-list).
  Test cancellation, protected locations, expired approvals and duplicate submission
  with a fake adapter. Enable execution only after B1 passes. Never fall back to
  permanent deletion.
- [ ] **B3 · Reconcile the outcome.** Follow T4. Offer Show in Trash and Scan again.
  Keep the previous report visibly stale and read-only for moves. Invalidate stale
  Overview highlights. If the reply is lost, reconcile the operation before retrying.
  Reuse A1 for the next scan. Never promise an increase in free space.

**Ship B when** every refused or cancelled operation leaves the fixture intact, the
reviewed file alone reaches Trash on success, and the user can find it again.
If B is blocked, record the native limitation and continue with C.

## C. Show what changed

- [ ] **C1 · Measure comparable scans.** Follow [S1–S3](developer-monitoring/storage.md#implementation-sequence).
  Coordinate the listing changes with B1. Keep the Developer files breakdown useful
  on the first scan. Verify totals with reversed traversal order and shared hard links.
- [ ] **C2 · Show the current folder's change.** Follow U4. Compare the same verified
  folder across complete scans of the same scope. Show both measurements and times.
  A missing or replaced item gets an explanation. Never treat it as zero bytes.

**Ship C when** a known size change is shown exactly once for comparable results,
including after a cancelled intermediate scan. Suppress misleading deltas for
partial access, scope changes and ambiguous identities.

## D. Qualify folders separately

- [ ] After B, follow T5 for eligible generated folders only. Review the entire bounded
  inventory, show hidden-item impact and require the folder name. Block on any change,
  protected descendant, inaccessible entry or exceeded limit. Test real package-manager
  layouts on disposable fixtures. Keep unsupported folders on Show in Finder.

**Ship D only if** the folder safety checks and native move guarantee both hold.
No batch actions, automatic cleanup, emptying Trash or override for protected targets.

## Verification and handoff

Run the relevant checks as each slice lands.

```sh
bun run test -- src/app/routes/dashboard/disk-space
bun run test:e2e -- tests/e2e/disk-space.spec.ts
cargo test -p statglass-collect disk_space
cargo test -p statglass-engine disk_space
cargo test -p statglass disk_space
```

Follow the [engineering guide](developer-monitoring/implementation.md) for bindings,
transport, native lifecycle and mock fixtures. Use the [release checks](developer-monitoring/README.md#shared-acceptance-criteria)
for visual comparison, performance and full suites. Record evidence and deferred
items in [Progress](../plan/PROGRESS.md). Only mark a release complete when its
observable outcomes pass. Keep native cleanup disabled for any unverified target class.
