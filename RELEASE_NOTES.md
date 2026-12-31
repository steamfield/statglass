# StatGlass 0.18.4

StatGlass is a free, open-source system monitor for Apple Silicon Macs running macOS
26 or later.

## Fixes

- The Mac mini no longer shows a battery with zero cycles. For a remote Mac mini,
  update StatGlass on the mini as well.
- When a Linux host has no GPU readings to share, the GPU page explains why the
  charts are unavailable.
- Timeline distinguishes missing network readings for one app from a host that
  cannot measure network traffic by app.
- Setup explains when StatGlass asks ipify for the host's public IP address.
  The lookup works independently of automatic updates.

## Command line

- `statglass events` and `statglass events --summary` identify known recording
  gaps, so you can tell when an empty result includes time StatGlass missed.
- Short time ranges show seconds when both ends would otherwise look identical.
  Queries that reach beyond retained history explain which dates are available.
- The guide uses Docker and Podman container labels and explains when history
  uses 10-second buckets. Run `statglass skill install` again to refresh a
  previously installed agent guide.
