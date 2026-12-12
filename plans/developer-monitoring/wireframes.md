# Workflow wireframes

**For interaction and information hierarchy only.** Use the linked StatGlass screens and
[design system](../../plan/design-system.md) for the visual implementation. These diagrams
omit the unchanged sidebar, host selector and banners. Brackets identify actions, arrows
show the next state and indentation shows disclosure. Values are fictional.

## Ports

Start from [ProcessesRoute](../../src/app/routes/dashboard/processes/route.tsx#L130).
Keep PageHeader, SearchField, the flush SectionCard and the existing column sets in All
processes. Its card title is hidden. Add the view picker to the visible header actions.
Allow the actions to wrap as PageHeader already does. In Ports replace the column sets
with Refresh. Use DataTable and the process table's member identity treatment.

```text
Processes       [All processes v] [Search: 3000] [CPU | Memory | ...]
                [Show port 3000]
                         |
                         v
Processes       [Ports v] [Search: 3000] [Refresh]
This Mac / TCP / read at 10:15:02

Port    Bind         Process     Checkout                 PID
v 3000  127.0.0.1    node        stacks / main           2831
        ~/Projects/stacks
        [Copy address] [Open as HTTP] [Open as HTTPS]
        [Show in All processes]

[Clear search] -> also see
> 3001  127.0.0.1    node        stacks / search         3402
> 5432  127.0.0.1    Docker      kelvo-db-1              9001
```

Expand 5432 to see the proxy, publication and **View container**. When the runtime
cannot confirm a match, leave the process visible and omit the container action.
If 3000 changes owners, replace its actions with “Listener changed” and **Refresh**.

## Developer files

Use the existing [SpaceReportView and TableCard](../../src/app/routes/dashboard/disk-space/_components/space-report.tsx#L123).
Leave SpaceSummary, Breadcrumb and SpaceMap in place. Add a third option to the existing
Table segmented control. Match the volume-wide scope of Largest files. The heading
must explain why changing treemap folders does not filter this table.

```text
Disk space    This Mac / Macintosh HD
  Existing scan summary                              [Scan again]
  Existing breadcrumb and treemap

Developer files on this volume
  [Contents | Largest files | Developer files]
  09:15 -> 10:15                            [Sort by change]

Location                 Builds    Dependencies    Size    Change
v statglass-ios         18.6 GB         1.4 GB    20 GB   +6.0 GB
    ~/Worktrees/statglass-ios/target
    12.6 GB -> 18.6 GB                         [Reveal in Finder]
> stacks-search          1.3 GB         3.1 GB   4.4 GB   +2.5 GB
> stacks                 2.2 GB         5.6 GB   7.8 GB   -1.2 GB

Shared hard links excluded. Allocated size can exceed space freed.
```

First scan shows Size without Change. An incomplete comparison keeps Size and
explains the missing delta in the row. At narrow widths put category amounts inside
the disclosure. Returning to Contents restores the selected folder.

## Compare hosts

Start at [Hosts](../../src/app/routes/dashboard/hosts/route.tsx#L46). Keep its existing
host actions and grid until Compare is chosen. Use the existing Button and selection
patterns, then the [chart components](../../src/app/components/charts) and shared
crosshair behavior. Use one continuous time axis for the measured buckets.
The letters below stand in for readings, not proposed chart marks.

```text
Hosts       3 hosts / 3 live             [Compare] ... [Add host]
  [Compare] -> [x] Studio  [x] Linux 01  [x] Mini
               [Last 15 min v] [Ending 10:15 CST] [Compare 3]

Hosts / Compare              [CPU | Memory used] [Refresh] [Done]
  10:00-10:15 CST            [Edit hosts] [End now]
  CPU 0-100%             10:00        10:09           10:15
                                        |
  Studio                  measured      | 29%           [Inspect]
  Linux 01                measured      | 98%           [Inspect]
  Mini                    measured   gap|gap  measured   No samples
                                        |
  Pinned 10:09-10:10 / 1 min average / remote times approximate

  [Inspect Linux 01] -> 10:08  96%    10:09  98%    10:10  92%
                         [Back to comparison]
```

One-minute averages are illustrative. Display actual bucket bounds per host when
they differ. A host with an unknown clock gets an explanation and Retry in place of
an aligned strip. A gap within a measured series leaves the rest of the strip intact.

## Projects

Reuse the [Processes header](../../src/app/routes/dashboard/processes/route.tsx#L130)
and [grouped table](../../src/app/components/process-group-table) disclosure and
keyboard patterns. Keep checkout summaries read-only. Individual actions belong to
the existing process member row after navigation.

```text
Processes                [Projects v] [Search: cargo]
6 of 8 processes assigned / grouped by working directory

Checkout                     Workers        CPU      Memory
v statglass-ios                    2        86%      4.8 GB
    ~/Worktrees/statglass-ios
    Showing all processes in this checkout
    rust-analyzer        PID 1102           22%      2.9 GB
    cargo                PID 1103           64%      1.9 GB
      [Show in All processes] -> focus PID 1103 if still current
                                  [Back to Projects]

[Clear search] -> also see
> stacks                           2        13%      2.6 GB
> stacks-search                    2         4%      1.2 GB
> Unassigned                       2         2%      0.9 GB
```

A match expands the checkout while keeping all contributors in its total.
Expanding Unassigned gives a reason per worker. If a process exits, preserve focus
on the nearest surviving row and announce the exit. Never select a replacement PID.

## Scan again

Keep [SpaceSummary](../../src/app/routes/dashboard/disk-space/_components/space-summary.tsx),
the breadcrumb and the existing treemap. Only the result line and focus restoration
are new. The comparison shown here requires U4.

```text
Disk space / Macintosh HD                       [Scan again]
Volumes > Macintosh HD > Users > me > Projects > site
  Existing treemap and table, focused on target

  [Scan again] -> progressive scan -> same folder and sort
  site / 18.6 GB -> 6.2 GB / down 12.4 GB since 10:15

Largest files / build.log
  [Show in Contents] -> site > logs / build.log focused
  [Back to Largest files] -> original file and scroll position
```

## Move to Trash

Use [the current row actions](../../src/app/routes/dashboard/disk-space/_components/space-table.tsx#L266)
and the app's confirmation pattern. Only local eligible items reach confirmation.

```text
Downloads / build.log                  2.1 GB   [More]
   Show in Finder
   Copy path
   -----------------
   Move to Trash...

Review / Move build.log to Trash?
   /Users/me/Downloads/build.log
   File / 2.1 GB / modified today 09:40 / scanned 10:15
   Space may stay in use until Trash is emptied.
   [Cancel, focused]                    [Move to Trash]

   -> Moved build.log to Trash. [Show in Trash] [Scan again]
   -> Or: Item changed. Nothing moved. [Scan again]
```

For an eligible folder add counts, largest children, the hidden-file warning and
a name confirmation field. A protected item explains the refusal and keeps
Show in Finder. No confirmation can override the refusal.
