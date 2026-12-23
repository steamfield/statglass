# StatGlass 0.18.0

StatGlass is a free, open-source system monitor for Apple Silicon Macs running macOS
26 or later.

This release makes remote hosts dependable over slow, long-distance connections, stops
the Linux agent's memory from growing, and gives charts one smooth path from loading to
data. The dashboard also stays still while it loads and connects.

## Hosts that are far away

- A slow connection no longer makes a host drop out and reconnect every minute. Slow
  viewers skip stale process rows instead of being disconnected.
- A host's last hour of history arrives first, and older history follows. On a link with
  a 250 ms round trip, an hour of CPU history now fills in about 8 seconds at 1 MB/s and
  about 55 seconds at 60 KB/s, down from about 110.
- StatGlass connects over any address that works. A sign-in or host key problem on one
  no longer blocks the other.
- When a host drops, its last readings stay on screen with their age while StatGlass
  reconnects.

## The Linux agent

- The agent's memory stays level however many viewers read its history. It used to grow
  until the system throttled it, which left "Sampling stalled" gaps.
- Installing or updating a user agent keeps it running after you log out, where the host
  allows that without sudo. Otherwise the installer gives you the command to run.

**Update the agent on each Linux host to get these fixes.** Hosts with automatic updates
on pick them up within a day.

## Charts

- Charts draw their frame at once and fill in from now toward the past.
- History that is still being copied shows as loading. Hatching now only means that the
  data is missing, and says why.

## Dashboard

- Overview returns to where you had scrolled, separately for each host, when you come
  back from a module page or switch hosts.
- Overview and the CPU, GPU, Memory, Power, Disk and Network pages reserve room for
  their figures and lists while connecting, so cards no longer shift when the first
  readings arrive.
- Pages finish opening sooner: the cards settle in 280 ms instead of 400.

## Security

- Updated `serde_json`, which reads JSON throughout the app, to a version that fixes
  published security advisories (RUSTSEC-2026-0649, 0650 and 0659).
