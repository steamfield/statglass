# Move a scanned item to Trash

Proposed · This Mac · [Wireframe](wireframes.md#move-to-trash) · [Engineering guide](implementation.md)

## PRD

After finding a 14 GB build folder, the user currently has to reveal it in Finder
or copy a path into a terminal. Going outside the report loses the size and scan context.
A stale path or a similarly named checkout makes a mistake expensive. Let the user review
one measured item, move it to the Mac's Trash and check the result without typing a path.

Prioritize this ahead of storage comparisons. It works in today's Disk space report
without waiting for checkout classification. Start with the most predictable personal
files. Expand to folders only after the independent folder checks below pass.

### Journey

1. On a completed scan of This Mac, expose **Move to Trash…** in the existing Contents
   and Largest files row menus, after Reveal and Copy path with a separator. Provide a
   focusable overflow button so the action is discoverable without right-clicking. Keep
   single-click folder navigation and linked hover unchanged. Never trigger cleanup from the treemap.
   No trash icon beside navigation, keyboard shortcut, multi-selection or swipe action.
2. Open a review sheet and recheck the item. Show the exact name, full wrapping
   Finder path, type, last modified time, scan age and allocated size. Make invisible or
   bidirectional characters unambiguous. Distinguish unavailable size from zero.
   **Cancel** has initial focus. Escape dismisses before submission. Enter on the row
   or repeat key events can never confirm. The destructive button says **Move to Trash**.
3. For a folder, show fresh file and directory counts plus its largest children. Say
   “Everything inside this folder will move, including hidden files.” Require the exact
   folder name in a blank field before enabling the final button. Paste is allowed.
   If contents changed, close the approval and require a new review. A name match alone
   never authorizes a move.
4. Disable duplicate submission. Once submitted, say “Moving to Trash…” and do not
   imply that closing the sheet cancels an OS operation. On success show “Moved
   build.log to Trash” with **Show in Trash** and **Scan again**. Explain that free
   space may stay unchanged until Trash is emptied. Never auto-empty Trash.
5. Preserve the current location and scroll. Mark the old report “Scanned before
   cleanup” and disable further moves from it. A successful rescan restores the nearest
   surviving breadcrumb and shows measured sizes. If the original folder is gone, land on
   its parent. Do not subtract bytes optimistically. Reconcile Overview highlights too.

**Recovery.** Use Finder's [Put Back or drag-out workflow](https://support.apple.com/en-ie/guide/mac-help/mchlp1093/27/mac/27)
where available. Show in Trash uses the actual returned location. If it cannot be verified,
offer Open Trash only. Never promise undo, restore over a replacement or silently retry.
A rejected operation leaves the report and other read actions usable. An uncertain outcome
requires checking Finder and rescanning.

**Release test.** On disposable fixtures, four of five users move the intended file
without leaving the report and find it again in Trash. All five must distinguish two
similarly named checkout paths and cancel the wrong one. Any unintended move blocks
release. Measure completion time against today's Reveal workflow. Test folder review separately.

## RFC

### Eligibility is a positive list

The table describes proposed launch boundaries. Apply them in Rust on review **and**
commit. Every other target is read-only. Granting scan access, including Full Disk Access,
does not grant cleanup eligibility. Do not ask for broader permissions.

| Target | Decision and user-facing fallback |
| --- | --- |
| Ordinary, user-owned, single-link regular file below the actual local Downloads directory on the boot data volume | First release. Require a complete measurement and unchanged identity. |
| User-owned generated folder under a verified local checkout below the user's Projects directory | Second release. Only exact `node_modules`, `.next` or Cargo `target` with matching adjacent manifest evidence. Never infer eligibility from the name alone. |
| Home, Downloads or Projects themselves, checkout roots, sources, hidden configuration, Git metadata, package manager stores, application bundles, nested checkouts or anything containing a protected item | Refuse. Explain “This location is protected.” Allow Reveal where available. |
| System and volume roots, Applications, Library including user Library, private data, caches managed by another app, Docker data, backups, Trash, other accounts, synced or cloud-managed content, external/network volumes, remote hosts | Outside the allowed roots or unsupported. Keep existing inspection tools. No override inside StatGlass. |
| Alias, symlink, hard-linked file, mount boundary, immutable or locked item, special file, unknown owner, missing or unreadable metadata, truncated or partial target | Refuse. Explain the specific uncertainty. Never follow links or unlock an item. |
| Synthetic rows, incomplete scans, old reports, Overview highlights and arbitrary pasted paths | No cleanup action. Open a complete current report. |

Resolve allowed roots from the signed-in user's actual home and verified directory
identities. Compare path components and filesystem identities, never string prefixes.
Reject redirects, symlinked roots, provider-managed ancestors, unexpected devices,
unsafe ancestors and uncertain normalization. Apply protection to every descendant.
Do not require link count one on directories. The strict folder policy will exclude
many real dependency trees with symlinks. Measure this on npm, pnpm, Bun and Cargo
fixtures before exposing folder cleanup. If most are ineligible, retain Finder handoff
and evaluate a narrower set of safe artifacts separately.

### Review is separate from execution

```text
diskSpaceReviewTrash(host, reportId, target)
  -> blocked(reason) | ready(ticket, expiresAt, displayFacts)
diskSpaceCommitTrash(host, ticket)
  -> moved(receipt) | changed | blocked(reason) | failed(reason) | uncertain
diskSpaceShowTrash(host, receipt) -> revealed | unavailable
```

Only the existing report-relative SpaceTarget comes from the UI. No operation takes a
client path. Rust owns one short-lived, random, single-use ticket per dashboard,
bound to host, window session, report generation, target, original identity chain,
reviewed facts, policy version and monotonic deadline (proposed 60 seconds). Cancel,
replacement review, host change, scan start, hide, reload and teardown invalidate it.
Check again when async preparation completes. Consume it atomically before any
commit work. Reject replay, wrong window, wrong host, expiration and parallel commits.
A review never moves an item. No generic filesystem command or remote RPC.

### Implementation sequence

**T1 · Preserve identity before adding actions.** Begin in
[parse_entries](../../crates/statglass-collect/src/macos/space.rs#L140). The bulk listing
currently discards directory IDs and retains file IDs only for deduplication. A
[SpaceTarget](../../crates/statglass-collect/src/disk_space/mod.rs#L254) resolves a display
path, which is insufficient evidence to move anything. Carry lossless component names,
kind, volume and file IDs and a creation/change fingerprint for eligible retained entries.
Reject lossy names or incomplete fingerprints. Preserve identity through
[Tree::record_listing](../../crates/statglass-collect/src/disk_space/tree.rs#L113)
and the largest-file heap, with a stable mapping for the final report. Equal sizes must
not reorder targets. Bind node and largest-file references to the same object.
Never accept a running report via the existing running-or-finished lookup.
Measure added memory on a large volume. Bound extra metadata and disable cleanup
for missing evidence without degrading read-only scans.

**T2 · Implement a review-only policy.** Put pure classification, ticket transitions and
fixture tests in a **new** `src-tauri/src/disk_space/cleanup.rs`. Use a small native
metadata reader behind the existing [platform boundary](../../src-tauri/src/platform/mod.rs).
Verify every ancestor without following links, including the mapping from the scanner's
Data volume to Finder's path. Compare scan, review and current identities. Test changes
to source, ancestor and volume separately. Place a short exclusive reservation on the
report during commit. Scan start and another commit must observe it. Never hold the
service mutex over filesystem I/O. Start with only the review command and no mutation
backend. Present reasons through [SpaceItemActions](../../src/app/routes/dashboard/disk-space/_components/space-table.tsx)
for both keyboard and context menus. Follow the [Docker cleanup flow](../../src/app/routes/dashboard/containers/_components/docker-cleanup-flow.tsx)
for review states, keeping Docker policy separate.

**T3 · Prove the native move before enabling the button.** Isolate a macOS adapter for
[FileManager.trashItem](https://developer.apple.com/documentation/foundation/filemanager/trashitem%28at%3Aresultingitemurl%3A%29)
using existing objc2-foundation support. Verify required crate features and use the
returned URL because the filename may change. Never fall back to unlink, recursive
removal, a shell command, elevated access or a cross-volume copy. A path-based call
has a race between the final check and the move. Holding an open descriptor alone
does not bind that call to the reviewed inode. First evaluate an in-memory
[NSURL file reference](https://developer.apple.com/documentation/foundation/nsurl/filereferenceurl%28%29?language=objc)
for the reviewed object. A reference may follow an item after it moves. Revalidate
that it still has the approved parent, name and location. Verify whether the native
Trash API preserves the reference through execution or resolves it back to a path.
Treat a missing reference, a moved object or an unsupported filesystem as ineligible.
Test continuous source and ancestor swaps on disposable data. Document
the guarantees and residual race. **If the reviewed object cannot be targeted reliably,
keep that target class on Reveal in Finder.** A passing stress test alone cannot prove
atomicity. Do not ship an unreviewed staging rename or silently relax this gate.

**T4 · Reconcile results.** Register the commands as described in the
[engineering guide](implementation.md). One owner in the shell finishes a submitted
operation even if the initiating view disappears. Keep only a bounded in-memory receipt.
Verify returned identity before revealing it. For an ambiguous native failure, mark
the report stale, show “Check Trash before trying again” and forbid automatic replay.
Suppress stale highlights in the engine and its owner-only summary file, then invalidate
report, subtree, largest files, developer rows and Overview queries. A failed refresh
must not change a successful move into a failure. Test a lost reply, duplicate click,
window close, a new item at the original path and a Trash filename collision.

Record the terminal result by operation ID for the current dashboard session so
reopening the view can reconcile a lost reply without submitting again. When the
receipt is no longer available, show an unknown outcome and require a fresh scan.
Keep the old report read-only until a different successful report replaces it.

**T5 · Qualify folders separately.** Limit review to complete, bounded trees on the
same device. Preserve a scan-time inventory fingerprint covering names, identities,
types, change metadata and membership, independent of tree pruning. Recompute during
review and commit. Stop on unsupported entries, out-of-budget traversal or any difference.
Measure before choosing limits. Never force a move of a changing build tree. If the
inventory or move guarantee is infeasible, omit folder execution and retain the explicit
reason. No batch deletion, automated suggestions or persistent exemptions in this release.

### Verification

Start with `cargo test -p statglass-collect disk_space`, `cargo test -p statglass-engine disk_space`,
`cargo test -p statglass disk_space` and `bun run test -- src/app/routes/dashboard/disk-space`.
Extend [disk-space.spec.ts](../../tests/e2e/disk-space.spec.ts) for cancel, keyboard focus,
denials, expiry, stale reports, successful rescan and unknown outcomes. Assert that denied
and cancelled cases preserve the complete fixture tree. For success compare the original
identity and contents with the item in Trash and verify every sibling is unchanged.
Use a fake adapter for routine tests. Native acceptance uses only explicitly disposable
fixtures in an isolated test account. Never touch unrelated Trash contents.
