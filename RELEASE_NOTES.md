# StatGlass 0.18.3

StatGlass is a free, open-source system monitor for Apple Silicon Macs running macOS
26 or later.

This release shows what a disk space scan of a Linux host couldn't read, and fixes the
empty charts you saw the first time you opened a host.

## Changes

- A disk space report of a Linux host names the folders its account couldn't read, and
  who owns them. Their space used to be an unexplained part of **Other**.
- If that account has passwordless sudo, choose **Scan with sudo** to measure those
  folders too. The scan runs as root for that one report and leaves nothing privileged
  on the host. StatGlass never asks for a sudo password.
- Folders marked as caches, such as those from Cargo, uv and pytest, are labelled in the
  report.

On a Linux host these need the 0.18.3 agent, so they appear once the host updates.

## Fixes

- Charts show their loading animation the first time you open a host. They used to sit
  empty until its history arrived.
- Disk charts of a host that can't be reached no longer load forever.
- A cancelled or interrupted disk space scan no longer leaves an outdated report or an
  empty page on screen.
