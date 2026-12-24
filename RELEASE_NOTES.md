# StatGlass 0.18.2

StatGlass is a free, open-source system monitor for Apple Silicon Macs running macOS
26 or later.

This release makes StatGlass behave more like the other apps on your Mac, and stops
Docker history from being trimmed after a restart.

## Changes

- StatGlass has a Dock icon and a ⌘-Tab entry while the dashboard or setup window is
  open, so you can get back to it. Both go away when you close the window. **Show in
  Dock** still keeps the icon there all the time.
- The version number and updates are now at the top of Settings → General. You can also
  get there from the version in the sidebar, or with **Check for Updates…** in the
  StatGlass menu.
- The settings button in the popover opens Settings directly. Cards still collapse one
  at a time.
- The About tab in Settings is now called Feedback.

## Fixes

- Clicking the menu bar icon opens the popover on the display you clicked.
- The popover no longer opens with a blue outline around a button. Press Tab to move
  through its controls.
- Opening StatGlass again before setup is finished brings setup back.
- Docker history over 30 MB is no longer trimmed when StatGlass restarts. Your own
  history limit applies.
