# StatGlass 0.16.2

StatGlass is a free, open-source system monitor for Apple Silicon Macs running macOS
26 or later.

This release fixes Linux hosts that kept dropping out of history and reporting sleep
they never did, and puts CPU first on the Hosts page.

## Fixes

- The Linux agent no longer stalls for seconds to minutes at a time on busy servers.
  Its systemd unit held it to 128 MB, and with swap off the kernel throttled it rather
  than reclaiming memory, so sampling stopped and the agent was eventually killed. The
  unit now allows 256 MB before throttling and 512 MB in all. Existing Linux hosts get
  the new unit on their next agent update.
- A gap where the agent stopped sampling while the host stayed awake is labeled
  "Sampling stalled" (`stalled` in the CLI and history answers) instead of "Asleep".
  Linux has no sleep notifications, so every stall there was reported as sleep.
- Processes that rewrite their title, such as Chrome renderers, are named by their
  program instead of their whole command line. Those names ran to kilobytes and made
  per-app usage history fail to save for the time they were running.

## Changes

- Host cards show CPU as a full-width chart, memory as a meter on its own row, and
  the host's LAN and Tailscale addresses, which copy when clicked.
