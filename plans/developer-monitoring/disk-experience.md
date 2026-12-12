# Disk space polish · keep your place

[Implemented](../deliver-developer-utilities.md) · incremental Mac improvements · [Wireframe](wireframes.md#scan-again) · [Engineering guide](implementation.md)

## PRD

The report already works well for finding a large folder. The friction starts **after**
finding it. A developer drills into a build directory, cleans up in Finder and rescans.
They want to see whether that directory shrank, without repeating the entire search.
Today the report ID changes, the view remounts and the navigation context is lost.
Another user finds a large file and wants to see what else lives beside it.

Preserve the progressive treemap, linked hover, table order, keyboard navigation,
breadcrumbs, volume picker and existing scan cadence. No additional dashboard cards,
automatic scans, persistent paths or general file browser.

| Priority | Small interaction change | Why it earns space |
| --- | --- | --- |
| 1 | Keep **Scan again** in the same place. Restore folder, table tab, sort and row focus when possible. | Removes repeated navigation after every cleanup. |
| 2 | In Largest files, **Show in Contents** opens the file's containing folder and focuses the row. **Back to Largest files** restores the exact list position. | Shows adjacent files before deciding what belongs together. |
| 3 | Keep **Show in Finder** and **Copy path**. Give feedback at the original row and make the menu available on focus. | The current confirmation sits above the table, sometimes offscreen. |
| 4 | After a comparable rescan show one line beneath the active breadcrumb, e.g. “This folder · 18.6 GB → 6.2 GB · down 12.4 GB since 10:15”. | Answers whether the cleanup helped without a second reporting screen. |

The fourth improvement measures a single revisited folder. It depends on verified
identity and completeness from [storage](storage.md#implementation-sequence). Ship
the first three without waiting. Keep the folder delta separate from volume free space.
If an item disappeared, say “Folder no longer shown. Returned to Projects.” A path
can disappear through pruning, access changes or renaming. Never call that proof of deletion.

## RFC

### Implementation sequence

**U1 · Restore the view.** First extend the [route tests](../../src/app/routes/dashboard/disk-space/route.test.tsx)
with a rescan whose folder IDs change and whose old ID now names an unrelated folder.
[HostSpace](../../src/app/routes/dashboard/disk-space/_components/space-view.tsx) mounts
`SpaceReportView` keyed by report ID. Keep that key so stale hooks and actions reset.
Store a temporary return location **above** the key. The existing
[report view](../../src/app/routes/dashboard/disk-space/_components/space-report.tsx)
provides the breadcrumb path, active tab and table. Lift only the return information.

- When the user requests Scan again, capture host, volume, selected scan options,
  current breadcrumb components, tab, sort and a focused row's relative name and kind.
  Store the scroll anchor and offset within the table. Discard on scope change, leaving
  the page or host change. Never reuse an old node ID or largest-file index on a new report.
- During scanning keep today's progressive display and let the user browse. If they
  navigate independently, cancel the pending restore. Cancel or failure returns to the
  previous report when retained. Restore once after the matching new report settles.
  Do not repeat on query refetch or steal focus if the user has moved elsewhere.
- For a local report, implement a bounded read-only resolver in
  [Scan](../../crates/statglass-collect/src/disk_space/mod.rs) over the **retained tree**.
  Take breadcrumb names as display hints only. Match exactly one folder child per level
  under the root, using the report's existing lock. Never turn names into filesystem paths.
  Reject empty, dot, separator-containing or excessive components. Stop at the deepest
  uniquely retained ancestor. Return report ID, matched depth and current node ID.
  Keep the result separate from cleanup identity. Matching names only supports navigation.
- Expose via a local report command following [disk_space_subtree](../../src-tauri/src/disk_space.rs#L123).
  Cap at 64 levels and 16 KiB of hints. Use the root on invalid state. Keep the default
  remote workflow unchanged. Avoid a request per path segment. Restore the selected
  row only when unique. Otherwise focus the table heading. Do not activate any row action.

**U2 · Move between file and folder.** Reuse the resolver with a second input variant,
a report-scoped largest-file target. Derive the parent from the retained native entry.
The displayed parent is truncated and cannot serve as a path. If the parent is pruned,
offer **Show nearest folder** with its name, or Show in Finder. If only the file is
folded, open the parent and explain “Included in smaller items.” Keep the previous
tab, sort, focused file and scroll for one Back action. Let the table's existing
Command-Up and Escape keep their meanings. Preserve single-click folder navigation
in the treemap and table. No extra click to open a folder.

**U3 · Keep feedback near the action.** Extend
[useSpaceItemActions](../../src/app/routes/dashboard/disk-space/_hooks/use-space-report.ts#L129)
with report, target, operation and request sequence. In [RowActions and ItemMenu](../../src/app/routes/dashboard/disk-space/_components/space-table.tsx#L266)
replace the copy icon briefly with a check in the same footprint and announce “Path copied”
in a polite status region. Use one timer for the latest action and clear it on teardown.
Keep errors visible at the table until dismissed or retried. Ignore late completions for
another row. Keep existing accessible names. At narrow widths put less common actions
in one focusable menu instead of widening the reserved column. The optional
[Trash workflow](cleanup.md) shares that menu and always requires a separate review.

**U4 · Verify change.** Ask Rust for before and after bytes only for the one selected
folder, on two complete scans of the same scope and stable object. Retain its previous
facts during rescan even if it was outside a recognized developer category. Include all
file types consistently and suppress the delta on ambiguous hard-link attribution.
No change line on first scan, unverified replacement, different options or incomplete
measurement. The UI formats the signed difference using the user's units.

### Test and release

Run `bun run test -- src/app/routes/dashboard/disk-space` and
`bun run test:e2e -- tests/e2e/disk-space.spec.ts`. Cover deep paths, changed IDs,
equal names, pruned rows, cancellation, user navigation during scanning, keyboard-only
Back, narrow layouts, delayed clipboard failures and focus after a menu closes. Test
the local resolver against synthetic folded trees in `cargo test -p statglass-collect disk_space`.

Compare with the current experience on the same fixture. After three levels of
drill-down, users should reach the surviving folder with one Scan again and no
navigation clicks. Four of five should inspect a large file's siblings and return in
two actions. Every cancelled scan must preserve the old report when available.
Run [shared checks](README.md#shared-acceptance-criteria). Keep each improvement
independently removable if it adds more control clutter than time saved.
