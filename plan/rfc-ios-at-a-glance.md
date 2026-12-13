# RFC — StatGlass for iPhone at a glance

Implemented · 2026-12-12 · Product and architecture · iPhone only

Reviewed by GPT-6.3 Astra using the CE devil’s advocate review. The revisions below incorporate the
findings. See the [delivery log](../plans/deliver-ios-at-a-glance.md) for implementation and verification. The usability targets in §8 remain unmeasured.

**Make it possible to answer “Which machine needs me, and is that reading current?” in five seconds.** Keep
the Mac’s visual hierarchy and metric semantics. Make the path from a reading to its history, or from a
connection problem to its remedy, obvious on a phone.

[Design system](design-system.md) · [iPhone architecture](rfc-ios-app.md) · [Earlier polish](rfc-ios-polish.md) · [Chart parity](rfc-ios-parity.md)

## 1. The user’s next decision

A developer away from their desk sees a busy build machine, a laptop with high memory use and a server that
stopped reporting. They need to distinguish work in progress from memory pressure and a stale reading. A
person checking one Mac every day wants to go straight to it. Someone opening the app for the first time
needs to know what to do on the other device.

The product direction is agreed. The five-second target is a hypothesis to test. The evidence so far is a
walkthrough of the demo and the implementation, including the module entrance work through `bfa6b2cb`. We
have no measured baseline for task completion yet.

- The [host row](../apps/mobile/src/hosts/host-row.tsx) already collapses disconnected machines, calls out
  low disk space and dims stale content. The 72 pt CPU chart still dominates the four smaller readings.
  Memory pressure is easy to miss.
- The [pager](../apps/mobile/src/host/index.tsx) already swipes between machines. The [card
  stack](../apps/mobile/src/host/card-stack.tsx) already supports rearranging and compact cards. Both reward
  someone who knows the gestures.
- The [chart readout](../apps/mobile/src/module/chart-readout.tsx) can add several lines below a plot.
  Pinning already has haptic feedback and VoiceOver controls. The remaining problem is seeing a reading
  without moving the rest of the page.
- The branch already reserves space for arriving data, remembers scroll positions and keeps the range
  control during connection. Keep those behaviors. The following changes are proposals.

## 2. What should look like the Mac

Use the same fixture, theme, units, clock and window for each comparison. The [design
system](design-system.md) and rendered macOS screens settle visual disputes. The phone owns touch behavior
and accessible reflow.

| iPhone surface | Mac reference | What carries over | Deliberate phone adaptation |
| --- | --- | --- | --- |
| Hosts | Dashboard → Hosts | Machine name first, connection next, CPU lane, memory meter and labeled readings in that order | One column of cards. Reflow the readings before labels or units collide. |
| Machine | Overview and the menu-bar popover | Module swatch, title and trailing headline, restrained corner glow, compact and expanded bodies | Vertical stack, native large title, machine picker and density control with separate touch targets |
| Module | Corresponding dashboard detail page | One primary figure, grouped supporting values, legend, chart, breakdown and associated rows | Wrap the stat strip, keep Power and Battery rings, use a native range sheet and finger inspection |
| Pairing, recovery and editing | Mac setup, connection notices and popover customization | Same terms, warning glyphs, grouping and action priority | Native navigation, sheets, direct card dragging and accessible actions |

Use the generated [theme](../apps/mobile/src/theme.generated.ts), existing `Text` roles, `Card`, `CardGlow`,
`BarSwatch` and chart models. SF Pro for labels, rounded tabular figures for headlines, tabular digits for
changing values. Keep labels and units legible. Avoid a second border around an existing card. A machine
name gets enough space to distinguish similar suffixes.

CPU stays cyan, GPU pink, memory violet, power amber, temperature orange, network green, battery lime and
disk blue. Use module ink and the common 100/60/35/20% ramp for related marks. Keep the value foreground
neutral. Match the Mac’s status glyphs and words. Memory warning or low disk gets a warning triangle.
Critical pressure gets a destructive octagon. Paused gets the pause glyph. Unsupported gets the info circle
and a reason. Use the existing card status glyphs for the Hosts row too. Power stays amber even when
healthy. No new health score, traffic-light palette, oversized tiles or phone-only glass layer.

Use the branch’s 150 ms feedback and crossfade, 280 ms entrance and 20 ms stagger tokens. Enter once on
deliberate navigation. Keep the baseline, axes and layout stationary on ticks. No path interpolation,
perpetual shimmer or entrance replay on focus, reconnect, settings changes or foreground return. Reduce
Motion removes travel and stagger. Keep opaque surfaces available with Reduce Transparency.

## 3. Read the fleet, then one machine

**Hosts.** Keep the user’s order through every live update. Reserve a consistent place for the most
important *current* exception, even when it clears. Use the existing right side of the header for
connection. Within the readings, emphasize the affected label and promote one short exception next to the
machine identity in the existing status area. Avoid adding a second copy of the same warning. On narrow
screens reserve a second status line for the connected card. Never move a different host under a finger as a
warning changes.

Use the host’s discrete memory pressure level and `disk_low` from [host
readings](../packages/core/src/host-readings.ts). Show critical pressure first, then low disk, then warning
pressure. Keep every affected field marked and include each in the accessible summary. Connection problems
take precedence over current metric warnings. A Mac at 96% memory with normal pressure shows “96%” and
“Normal”. Linux stall percentages remain measurements. Do not infer alarms from CPU, load, memory percentage
or missing samples.

Keep the chart and meter recognizable. Try a two-by-two layout for Load, Memory pressure, Disk and Network
on a small phone. Keep four columns where the longest supported units and both transfer directions fit. Use
stacked rows at accessibility sizes. Ship the denser option only if participants still identify the warning
and units. Never sort on a tick. A card remains one VoiceOver stop and opens the machine. The actionable
recovery controls live on that machine.

### Reorder machines directly on Hosts

**Hold the Studio card on Hosts, drag it above MacBook Pro and release.** Studio becomes the first
machine in Hosts, the machine picker and swipe navigation. No visit to Settings or edit mode is required.
This changes the order of machines on this iPhone. Dragging Network inside Studio changes the module
order across machines. The two orders are independent.

Use the same 400 ms pickup, border, haptics, insertion space and edge auto-scroll as module cards.
The whole host card, including its chart, is a drag surface. Offline, disabled and unpaired rows can
move too. With fewer than two hosts, skip the pickup and hint.

- A tap opens the machine. Moving before pickup scrolls or pulls to refresh. After pickup, dragging to
  the top scrolls the list without triggering refresh. A stationary release settles the card without a
  menu, navigation or write. Only a changed drop saves.
- Keep the insertion target stable as live readings arrive. Defer geometry changes during a drag while
  still updating freshness and hiding invalid values. On cancellation, blur, lock, background or a
  roster membership or order change, abandon the move and show the latest roster. Ignore late drops.
- Keep one VoiceOver stop per machine with Move up, Move down and Move to top where applicable.
  Announce “Studio, 1 of 4” after a move and keep focus on Studio. Leave the existing Settings
  controls available as another path to the same order.

**Machine.** With multiple hosts, expose a native “Switch machine” action beside the title and a quiet “2 of
5” indicator. The action must remain reachable with the title collapsed. If native large-title behavior
prevents a tappable title, use a labeled header menu and keep the large title. With one host omit both. The
picker lists the same filtered names in the same order as Hosts, marks the current one and supports
VoiceOver. Show “Swipe to switch machines” once when eligible. Dismiss it on a successful switch or explicit
dismissal. Preserve the leading-edge back gesture. A middle swipe pages, a vertical drag scrolls, a lifted
card reorders.

A picker choice and a settled swipe take the same path through `HostPager`. Resolve the destination by host
ID against the latest roster. A removed destination returns to Hosts if the current host also disappeared.
Ignore cancelled swipes, rotation and layout corrections. Give one light selection haptic per user-committed
change. Preserve the shared range and each machine’s vertical offset, including a status-bar tap back to the
top. Back from a module restores its originating card. No preview page gains full demand.

**Optional shortcut.** Default to Hosts. Offer “Open last machine” under phone settings. Only a normal cold
launch after settings, unlock, native transport and roster readiness may use it. Remember the most recent
deliberately viewed real machine by ID. Explicit routes, pairing, handover, demo, lock and welcome win. An
absent, removed or unpaired destination falls back to Hosts or the existing first-launch flow. An offline
paired machine opens with its actual status. Keep Hosts underneath so Back always works. Resume preserves
the active route.

## 4. Show what can be trusted

| Situation | What the person sees | What they can do |
| --- | --- | --- |
| First read or connecting | One status line, stable summary and plot tracks, no fabricated points | Change range or go back |
| Connected and current | Live status, measured values, route and age where already shown | Open a module and inspect |
| Paused, display asleep or compact demand | The specific status from the host. Keep recorded history labeled. | See the existing explanation or recovery action |
| Stream stale or transient reconnect | “Reconnecting · last update 14:02” with a subdued, explicitly historical summary if eligible. Otherwise dashes and the applicable notice. | Wait, retry when offered or switch machines |
| Offline or connection off | Compact row with last seen when known. Distinguish a disabled connection from a failed one. | Open the machine. Show only actions supplied by the connection model. Connection off has no Enable command today. |
| Pairing, identity or authentication problem | Plain-language reason and the appropriate trusted action. Hide retained readings. | Follow the existing pairing or verification flow |
| Status read failed | Explain the failure separately from host availability. Preserve an already mounted page on refetch failure. | Retry the status read |
| Successful empty range | “No samples in this range” or “No events in this range” only after success | Offer another supported range, or explain that recording has just started only when known |
| Missing interval, unavailable metric or query failure | Hatching for a known gap, dash for missing, zero for measured zero, compact reason for unsupported, error with existing retry policy for failed reads | Inspect a gap, change range, retry or follow an update action as applicable |

**A narrow exception to the earlier stale-value rule.** Retain only the last measured CPU and memory summary
during a brief interruption on the same visible machine. This revises the earlier [stale row
rule](rfc-ios-polish.md) only for the explicitly labeled snapshot. Show “Last update” with the host frame
time and no live dot, active alarm or moving trace. Speak the qualifier before the values. Never silently
substitute older vitals for a missing summary field. A frame may contain held values. Its timestamp
describes the update. Individual measurements may be older. Carry the original frame timestamp, timeline and
local monotonic receipt time from the live callback. A vitals poll, backfill, duplicate, status update or
cached render never renews it. Suppress a field with a known read failure. Discard the snapshot on a
timeline reset or clock discontinuity. Proposed cap is 30 seconds from receipt, with one expiry timer.
Preserve the original receipt time through retries. If provenance or age is unknown, use dashes. A fresh
connection alone cannot relabel the old sample as live.

Keep this small presentation snapshot separate from query data. Clear it on expiry, host or session change,
removal, blur, lock, background, loss of trust or a terminal state. A newer fresh frame replaces it. Keep
offline cache clearing and subscription teardown intact. No disk persistence, chart backfill, process names
or addresses. This applies to a visible Hosts row and the machine summary only. Module charts continue to
obey history availability. If a surface cannot distinguish a retry from a terminal error, show the existing
unavailable state.

Use [phone connection](../packages/core/src/phone-connection.ts), the live watchdog and
[ProblemBanner](../apps/mobile/src/connection/problem-banner.tsx) for classification and recovery. Reuse
their allowed actions. Keep errors and actions outside dimmed data. Announce transitions once, never each
tick. Avoid duplicate status messages across the pill, banner and placeholder.

## 5. Inspect a spike without losing the page

Keep the module name, time window and one primary figure easy to scan. Group Avg and Peak with their period.
Distinguish the latest value from statistics for a selected range. Give the plot priority over secondary
rows at default text size. Allow vertical growth for larger text. Keep component-specific order such as the
per-core matrix, mirrored network directions and Battery’s charge fields. Place live processes and events
after their relevant charts. Preserve real empty, disabled, truncation and failure states.

- **Drag.** Use the existing scrub selection and a measured overlay inside the fixed plot bounds. Offset the
  readout away from the finger, clamp at both edges and flip sides only when necessary. Show sample time,
  resolution, matching swatches and units. A gap shows its reason. For large text or many series use a
  reserved readout area sized for the legend’s worst case before interaction. Never shrink text to fit or
  add rows as the finger moves.
- **Pin.** Keep the existing long press, one haptic and frozen frame. Show a distinct marker, time and
  “Clear pin”. VoiceOver adjustment, activation and Escape remain available. Clearing catches up to the
  latest frame. Preserve vertical scrolling until horizontal intent or a long press wins. Hide the teaching
  hint after successful inspection. Keep accessibility hints available. Empty or pending plots cannot be
  pinned.
- **Change range.** Update the selected control immediately, clear the pin and distinguish requested range
  from displayed range. Let `useSeriesView` choose the source. Draw a usable new live ring immediately even
  if history fails. Only the dependent facts and events wait for history. A matching cached frame can draw
  while it refreshes. For a same-host, same-module change with no drawable target yet, keep the complete
  prior plot, axes and legend labeled “Showing 15m · loading 1h”. Freeze interaction with it. Replace
  range-dependent statistics, events and annotations with their placeholders. Current readings retain their
  live label. On success swap the complete new frame once. A valid empty reply replaces the old frame too.
  On failure remove the prior-range preview and present the requested range’s error and allowed action. Keep
  usable target data and label a failed refresh separately. With no prior frame use the normal loading plot.
- **Rapid changes.** A 15m → 1h → 7d sequence may resolve in any order. Only the active selection and
  current query generation can publish. Test a cached 15m → 1h → 15m return and 7d → 15m with a healthy ring
  and failed history. The old preview retains its original time bounds. Clear it on host, transport, module,
  session, trust, focus or incompatible geometry changes. Respect chart gaps. Never rescale old points onto
  a new axis.

## 6. Pair and personalize

**Welcome.** Center the existing example preview and label it “Example”. Try “Check your Macs and servers
from your iPhone.” Use “Connect a machine” as the primary action and keep “Try demo hosts”. The [method
screen](../apps/mobile/src/pairing/screens/choose-method.tsx) already explains where to create the code.
Keep its Mac and Linux instructions visible before camera permission. Preserve paste, denied camera, expired
code, identity confirmation, cancellation and approval on the host.

**Success.** Offer “View Studio” using the confirmed name. Resolve the route by ID after the native roster
includes it and removal settings have reconciled. Keep Hosts as the back destination. If the controller
offers more machines, including unavailable ones, finish or skip that choice before opening the paired
machine. Use “Continue” while a choice remains. Both the no-offer path and [offer
completion](../apps/mobile/src/app/pair-hosts.tsx) must consume the same single-use destination. Clear it on
cancellation, missing offer, replacement session or host removal. On roster failure offer Hosts and Retry
without pairing again. Demo stays isolated. Never bypass
[afterPair](../apps/mobile/src/pairing/after-pair.ts) or the existing handover.

### Reorder modules directly on the machine

**Press and hold a card, drag it where you want it, then let go.** A person can move Network above CPU
without opening Settings, a menu or an editing mode. The new order applies to all machines on this iPhone,
as it does today. This works on the body of both compact and expanded cards, including their preview charts.
Keep the chevron and explicit action buttons separate. On a module detail chart the same hold still pins a
reading.

The module gesture already exists in
[ReorderList](../apps/mobile/src/ui/reorder-list.tsx). The [card
stack](../apps/mobile/src/host/card-stack.tsx) receives `isActive` but does not use it to style the lifted
card. Make pickup unmistakable. On the first eligible dashboard, show a dismissible “Touch and hold a card
to move it” near the stack. Retire the tip on a successful move. Avoid presenting it alongside the
host-switch tip.

| Input | Feedback and result |
| --- | --- |
| Tap and release before pickup | Open the module. Tapping the chevron changes density only. |
| Move before pickup | Ordinary vertical scrolling, horizontal paging or edge Back wins. No reorder or pickup haptic. |
| Hold still for the existing 400 ms | One pickup haptic. Emphasize the card’s existing border and raised surface, leave a same-size slot and keep the card under the finger. No sheet appears while the finger is down. |
| Drag after pickup | Give the lifted card exclusive control over paging and ordinary scrolling. Neighbors make room at insertion boundaries. Auto-scroll the outer screen near its top and bottom edges. No extra haptic per crossed row. |
| Release after moving | Settle once, save the changed order by module ID and give one drop haptic. Returning to the original slot changes nothing. Never follow a drag with a tap or menu. |
| Release without moving | Keep the existing quick actions on release only, including Move to top where applicable. Use the recognizer’s existing 6 pt movement tolerance. Don’t add a competing long press. |
| Cancel, lock, background, lose focus or change the set of movable slots | Restore the original order and gesture ownership. Ignore late callbacks. No save, sheet, navigation or success haptic. Ordinary value ticks must not cancel a drag. |

Every visible module card can move. Include unavailable rows in `canMoveSlot`, the persisted reorder and the
move actions on the non-pressable [unavailable row](../apps/mobile/src/cards/unavailable-card.tsx). Keep its
reason and info icon. Omit Open and density controls when they have no effect. Skeletons and connection
banners are never reorderable. When there is only one movable card, omit lift feedback and the tip.

Use the existing nested recognizers and pressed-state suppression. Wire pickup and release to the host
pager, including interruption paths. Restrict the cancellation feedback change to the appropriate
interaction and check other `ReorderList` consumers. Reduce Motion keeps the border, insertion space and
direct finger tracking without a scale effect. VoiceOver keeps Move up, Move down and Move to top on the
card, announces the new position and preserves focus. Test real finger motion on a phone. Invoking drag
callbacks in Jest cannot prove the pager yielded.

**Edit dashboard** remains a secondary sheet for visibility, density and Restore defaults. Offer it from the
machine stack footer and machine menu. It says “Applies to all machines on this iPhone”. Keep it reachable
even when all cards are hidden. List all six phone modules and explain unavailable ones. Keep the existing
inline density toggle. Cancel discards the draft. Done submits one settings update. The existing delayed
writer rolls back and explains failed saves. Restore defaults resets only order, visibility and density. A
failed or cancelled edit must not strand the user without an Edit action.

## 7. Implementation boundaries

Host timestamps place samples in history. Local elapsed time bounds how long the UI may retain a frame.
Navigation and user actions determine which host and window own the screen. A new selection invalidates a
pending presentation even if its transport request is still running.

| Owner | Change and invariant |
| --- | --- |
| `hosts/host-row.tsx`, `row-context.tsx`, `data/host-sparkline.ts` | Derive visible and spoken output from the same typed readings. Preserve visible-row demand, the compact stream and history budgets. Pass timestamps with samples only where available. |
| `host/host-page.tsx`, `host/card-stack.tsx`, `data/live.ts` | Keep freshness local to subscribed surfaces. Use existing frame and status selectors. No second subscription, global timer or per-tick navigation render. Gate retained data before painting, including recycled rows. |
| `module/module-frame.tsx`, `module/chart-scrub.ts`, `module/chart-readout.tsx` and Network’s mirrored chart | Share interaction rules across chart types. Preserve the real axes, pin lifecycle and per-series gaps. The overlay owns measurements. The underlying frame owns sample identity. |
| `data/history.ts`, `data/module-series.ts` | Keep query keys, focus, foreground, measured width, cancellation and retry behavior. A previous plot is render-only. Keep at most one prior frame per visible plot. Use the existing query identity plus session and actual displayed bounds. Never inject a placeholder as successful query data. |
| `host/index.tsx`, `app/index.tsx`, `pairing/`, `handover/` | Reuse the hosts stack, filtered roster, focus demand and completion paths. Resolve navigation once, after unlock. Preserve explicit intent and handle removal during a picker or pairing transition. |
| `data/phone-settings.tsx`, `settings/` | Add local hidden module IDs, launch preference and last machine ID, plus dismissed hints. Default to visible, Hosts, no ID and hints unseen. Validate fields independently. Ignore unknown IDs, deduplicate order and append missing known modules. A bad optional field must not reset existing settings. Use existing save, rollback and failure UI. |

**Host list implementation.** [HostsList](../apps/mobile/src/hosts/hosts-list.tsx) currently uses a
plain FlatList. Extend the existing reorder wrapper to pass through viewability, refresh, header,
empty state, separators and safe-area insets. Preserve virtualization and `RowVisibility` by host ID
as rows scroll. Dragging must never navigate, start full demand or subscribe the entire roster.

Use the same `hostOrder` update as [HostSettings](../apps/mobile/src/settings/host-settings.tsx).
Save all listed IDs, including offscreen machines, once per committed move. Never write `cardOrder`.
[useHosts and arrangeHosts](../apps/mobile/src/data/hosts-list.ts) remain the source of truth. New
machines follow ranked ones. Preserve selection and scroll offsets by ID, recompute the page index
without a switch haptic and roll back on save failure. Keep demo order isolated from real machines.

Apply visibility to a phone-local copy of the module states *before*
[popoverSlots](../packages/core/src/popover/card-order.ts) runs. Keep real capabilities for the editor and
detail routes. When both Power and Battery are available, showing both embeds Battery inside Power as on
Mac. Mark Battery “Shown in Power” in the sheet. The combined card uses Power’s order and density. Hiding
Battery removes its embedded meter and notice via `includeBattery`. Hiding only Power gives Battery its own
slot, saved order and density. Hiding both removes both. This applies to the machine stack only. Power
detail retains its regular breakdown. Test all four cases plus unavailable modules. Direct reordering
refills visible positions in the full order, including unavailable rows. Preserve positions for hidden,
absent and merged-away entries. Keep visibility independent of availability. Removal clears a matching
launch ID in every removal path. Keep demo writes away from real host identity. Store no pairing material.
Use the existing transport, query client, generated theme and Rust-derived semantics. No new dependency,
protocol, remote command, sampling, analytics or desktop UI change. A phone-only rule stays in the phone
until another consumer needs it.

**Reversal plan.** Keep the launch shortcut off by default. If the retained update fails the trust check,
fall back to dashes and a timestamp without changing caches. If the overlay obscures data, keep the fixed
readout area. Existing saved order and density work without the editor. No new server state is needed for
any of these changes.

## 8. Delivery and acceptance

Prototype dragging on both Hosts and the module stack first on a small phone. Then deliver in the order below with
behavioral tests and paired screenshots for each slice. A later slice may refine a control but must preserve
earlier accessibility and freshness guarantees.

| Slice | Deliver | Release evidence |
| --- | --- | --- |
| 1. Hosts and trust | Direct machine reordering, hierarchy, exceptions, connection states and recovery | Drag an offline machine above a live one across the fold. Verify pull-to-refresh, cancellation during removal, VoiceOver, save rollback, restart, Settings and pager order. Check picker order in slice 3. Demo fixtures for normal high use, actual pressure, low disk, Linux stall, silent stream, reconnect, disabled and unpaired. Verify expiry, late frames, no cross-host values and no duplicate actions. |
| 2. Module inspection | Summary hierarchy, stable readout, range previews, empty and error states | CPU, Memory, GPU, Power, Battery and Network. Delay and reverse replies, pin at both edges, inspect gaps, change range, rotate, background and reconnect. Plot and next section stay within one point during scrubbing at a fixed text size. |
| 3. Switching and launch | Direct module dragging, picker, page position, gesture arbitration, opt-in shortcut and feedback | One, two and many machines. Drag compact, expanded and unavailable cards across the fold. Cancel a lift, switch hosts, relaunch and verify the full order, including hidden positions. Test removal, rename, failed settings writes, lock, demo, deep link, Back and cold launch. Verify one focused full demand and no haptic on cancelled navigation. |
| 4. Pairing and editing | Welcome copy, direct destination, handover, editor, reset and shortcuts | Test QR and paste, permission denial, expiry, optional host offers, delayed roster, persistence across restart and unsupported modules. Verify Cancel and rollback with VoiceOver. |

Across slices, verify light and dark, long names and units, smallest supported width, regular and
accessibility text sizes, Reduce Motion, Reduce Transparency and VoiceOver. Use 44 pt minimum targets.
Preserve reading order, native Back, pressed feedback and focus after dismissing a sheet. Check haptics on
hardware. Compare simulator captures to the Mac popover, Hosts, module and gallery in the same state. Record
each intentional deviation. Run scoped jest-expo tests then `make mobile-check`. If shared code changes, run
the repository gates for both consumers. Use mock data for reproducible captures and a paired Mac for
latency, recovery and foreground checks.

**Usability check before calling this an improvement.** Run the same tasks on the current build and the
candidate with five people unfamiliar with the new controls. Alternate build order and equivalent fixtures.
Start the clock after the list has settled. At least four of five should identify the affected machine and
whether its reading is current within five seconds. Nobody should describe a historical reading as live. At
least four should switch to a named host and clear a pin without coaching. Ask “Put Studio first” on Hosts and “Put Network first” inside a machine.
Alternate which task comes first. At least four should complete each by dragging directly without
opening Settings or the editor. Record times, wrong
turns and misunderstandings locally. These are proposed acceptance targets, not results. If freshness fails,
remove the retained figures first. If scan time regresses, simplify the readings layout before adding more
emphasis.
