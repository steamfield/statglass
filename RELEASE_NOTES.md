# StatGlass 0.18.1

StatGlass is a free, open-source system monitor for Apple Silicon Macs running macOS
26 or later.

This release makes StatGlass lighter to run in the background and corrects per-app
network totals, which were too low.

## Performance

- StatGlass's monitoring engine uses about 40% less CPU in ordinary use, and over 60%
  less while apps open many connections. On an M3 Max that is 0.27% of one core, down
  from 0.45%, and 0.28%, down from 0.76%. These figures leave out drawing the menu bar
  and windows.

## Fixes

- Per-app network totals now count everything an app transfers. Data sent or received
  before StatGlass knew which app owned a connection used to be left out: three
  downloads of 4 MB each could be recorded as 1.3 MB in all. **Expect higher per-app
  figures from this version on.** History recorded earlier keeps its lower totals.
- A window hidden just as it opened no longer keeps updating in the background.
