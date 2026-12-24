# Plan: macOS UX sweep

Status: reviewed by devil's advocate and implemented; the native checks at the end are open.
Started: 2026-12-24. Branch: `feat/macos-ux-sweep`.
Gate: `make check bindings-check`. Filtered: `bun run test -- <path>`, `cargo test -p statglass <filter>`.

## What was checked, and what could not be

- The popover, dashboard, Settings and onboarding in WebKit on the mock transport.
- The native code paths: tray clicks, panel, windows, app menu, activation policy.
- AppKit's macOS 27 status item code (SDK headers and disassembly), and a small harness that shows
  the real popover page in a non-activating panel.
- **Not checked:** clicking the real menu bar. The Mac was locked with its lid closed, one display was
  attached, and the agent has no Screen Recording or Accessibility permission. Everything marked
  "native check" below needs a person at the Mac.

## Reported

### R1. The menu bar item opens the popover on every display

Evidence: on macOS 27 Control Center draws the item on each display and forwards the click to the
app as an event for the item's one window (`-[NSSceneStatusItem scene:handleActions:]` calls
`createEventRelativeToView:` then `postEvent:atStart:`), so `mouseDown:` fires for any display.
After that our code has two weak points:

1. `popover/panel.rs::anchor` places the panel with `button.window.screen`, the screen of that one
   window, not the display that was clicked. The panel can open on another display.
2. `lib.rs` hides the popover on any `Focused(false)`. A click on an inactive display's menu bar also
   makes that display active, which can take key status from the panel just shown. The popover would
   close before it is seen, and `REOPEN_GUARD` then swallows a quick second click.

Neither is confirmed as the cause; both are fixed.

Changes:
- Find the screen under the pointer at click time (`NSEvent.mouseLocation`). If the item's window is
  on it, anchor as now. Otherwise anchor on the pointer's x at the top of that screen's visible frame.
  Pure function `anchor_on(item, item_screen, pointer, screens)`, unit tested.
- Remember the anchor for later height changes, so a resize cannot move the panel to another display.
- Losing key within 400 ms of opening, with the pointer still where the click was, takes key back
  once instead of hiding. Pure decision, unit tested. A second click on the item still closes.
- Log each open (display, whether the item's window was on it) and each hide reason at info, so a
  remaining failure can be read from the log.

Not doing: `NSStatusItem.expandedInterfaceDelegate`, which the macOS 27 SDK recommends for this. It
replaces the click path, needs a macOS 26 fallback, and a mistake leaves the menu bar item dead. It
should be built with someone at the Mac.

### R2. No focus ring when the popover opens

The panel becomes key, WebKit gives focus to a control (the first one, or the last one clicked, which
stays the active element while the panel is hidden), and `:focus-visible` draws the ring.

Change: a `useRestingFocus` hook on the popover root. The root gets `tabIndex={-1}` and no outline;
on window `focus` (now and in the next frame) and on `blur`, focus moves to the root. Tab still goes to
the first control and shows its ring.

### R3. A Dock icon while a window is open

`show_in_dock` is off by default, so an open dashboard has no Dock icon and is missing from ⌘-Tab.

Change: the activation policy is Regular while the dashboard or onboarding window is open (shown,
minimized or on another Space) or `show_in_dock` is on, and Accessory otherwise. The open windows are
tracked explicitly, because `isVisible` is false for a minimized window. One function owns the
decision, called when a window opens, closes or is destroyed, and when the setting changes. Login and
`--background` launches open no window, so they still show no Dock icon.

The setting stays: "Show in Dock" gains "Off shows it only while a window is open."

Assumption: the icon leaves the Dock when the window closes, as in other menu bar apps. Users who
want it permanently turn the setting on.

### R4. The popover's settings button opens Settings

Remove the menu with Collapse all / Expand all. The button calls `openDashboard("/dashboard/settings")`.
Each card keeps its own collapse control. Delete `PopoverOptions` and `setAll`; update the docs.

### R5. Version and updates come first in Settings

Move the Updates panel to the top of General. About is left with Feedback, so that tab is renamed
Feedback (id `feedback`). Links to `about` go to General and its version row. Update the docs.

## Found in the sweep

| # | Finding | Change |
| --- | --- | --- |
| F1 | The popover's "Activity" button opens a page called Processes | Label it "Processes" |
| F2 | The version in the sidebar footer looks like the place to update but does nothing | Make it a link to the version row; when an update is waiting it reads "Update" |
| F3 | The app menu has no "Check for Updates…" under About, where Mac apps put it | Add it to the app menu and the tray menu; it opens the version row and starts a check |
| F4 | Opening the app again during first-run setup shows the dashboard on top of setup | Reopen and second launch show the setup window until it is finished |
| F5 | Closing the dashboard in full screen hides it without leaving full screen, which leaves an empty black Space on macOS | Leave full screen first, then hide |
| F6 | The Window menu does not list the open window, there is no View > Enter Full Screen, and Help has no search field | Register the Window and Help menus with AppKit; add the item |
| F7 | "Open Dashboard" from the menu bar jumps to whichever Space the window was last on | Bring the window to the active Space (`moveToActiveSpace`) |
| F8 | "Open StatGlass from Finder to show its dashboard when hidden." is hard to parse | "When it's hidden, open StatGlass from Finder or Spotlight to see the dashboard." |
| F9 | The popover footer reads "statglass 0.4% cpu" | "StatGlass 0.4% CPU" |

## Devil's-advocate outcome

The review changed the plan as follows; where this section and the text above differ, this is what was built.

- R1: taking focus back must not reopen a popover the user closed. Escape, a second click and any other
  click or key press within the 400 ms all leave it closed.
- R3: the update gate treats a minimized dashboard as open, a second launch is handled on the main thread,
  the launch policy is chosen once, and the Dock icon leaves one second after the last window closes.
- F2: the version number stays and "Update" is added after it.
- F3: app menu only, not the menu bar item's menu. No new check starts when an update is already held.
- F5: deferred. It needs reproducing at the Mac, and an asynchronous exit from full screen.
- F6: done with Tauri's window and help submenu ids.
- F7: dropped. Going to the Space the window is on is normal macOS behaviour.
- R1's delegate alternative, F1, F4, F8 and F9: as planned.

## Checks run

`make check bindings-check` passes. Playwright: 583 of 584; the failure, the disk-space treemap hover, also
fails 2 times in 20 on the unchanged base. An isolated native build (its own identifier, Mac locked) showed the
Dock state follow the dashboard, the icon wait for an open popover, setup shown on first and second launch, and
no icon with `--background`.

## Native checks for a person at the Mac

1. With two displays, click the item on each one. The popover opens under the item on that display,
   also over a full-screen app on the second display.
2. Click the item, then press Escape or click it again at once. It stays closed.
3. Open the popover ten times, sometimes after clicking Pause. No ring. Press Tab: a ring appears.
4. Open the dashboard: Dock icon and ⌘-Tab entry. Minimize: still there. Close: gone after a second.
5. Close the dashboard and open the popover at once. The popover stays open.
