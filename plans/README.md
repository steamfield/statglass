# Plans

## Proposed

**[Disk space delivery plan](deliver-disk-space.md)** — start here for the ordered
checklist covering navigation, Move to Trash, scan comparisons and folder safeguards.

[Developer monitoring](developer-monitoring/README.md) includes six product and engineering packs.
Start with [Disk space polish](developer-monitoring/disk-experience.md) and the
[Move to Trash feasibility check](developer-monitoring/cleanup.md#implementation-sequence).
The [implementation guide](developer-monitoring/implementation.md) maps dependencies,
first tests and integration points for all six proposals.
[See the workflow wireframes](developer-monitoring/wireframes.md). None of these proposals has started implementation.

## Delivered

All 12 plans below landed on `main` by 2026-12-12.
The briefs, branch names and setup instructions record the original work. The logs explain changes
to scope. A merged plan can still have device checks or release steps outstanding.

| Date | Delivered | Commit on main |
| --- | --- | --- |
| 2026-12-12 | [iPhone and Mac chart parity](deliver-ios-parity.md) | `c05c5d71` |
| 2026-11-27 | [One saved chart window on iPhone](sprint-global-chart-window.md) | `ef412007` |
| 2026-11-26 | [Settings tabs, search and history meter](settings-tabs.md) | `0d6c4504` |
| 2026-11-26 | [Sharing saved hosts with iPhone](deliver-iphone-host-handover.md) | `7fcfc7f3` |
| 2026-11-25 | [iPhone session, styling and test foundations](deliver-ios-foundations.md) | `145db2e4` |
| 2026-11-25 | [iPhone app and App Store preparation](deliver-ios-app.md) | `03c01590` |
| 2026-11-25 | [Utilities sidebar and Disk space](deliver-utilities.md) | `966135a1` |
| 2026-11-25 | [Threshold rules on Linux agents](sprint-remote-alerts.md) | `8cb02e5c` |
| 2026-11-23 | [Local rules, host offline alerts and delivery](deliver-alerts.md) | `4baba1b1` |
| 2026-11-23 | [Grouped process tables and quit actions](deliver-process-tables.md) | `38e7fed1` |
| 2026-11-22 | [Connection failures, retries and Docker launch](sprint-connection-states.md) | `45531601` |
| 2026-11-22 | [GitHub star prompt and feedback links](sprint-github-star-and-feedback.md) | `985bc2b8` |

## Follow-ups recorded at delivery

- **iPhone** — The [release handoff](../plan/handoff-ios-app-store.md) lists App Store Connect,
  upload, device testing and submission. The repository confirms release preparation only.
  Check pairing and host handover on a device, plus the [parity checks](deliver-ios-parity.md#follow-ups).
- **Hosts and alerts** — Verify Linux rules over SSH, offline and recovery notices, and delivery
  to a phone from a signed Mac build. Remote Mac threshold rules were outside the Linux sprint.
- **Mac interactions** — Check Quit and Force Quit from the process tables, connection recovery
  with Wi-Fi or Tailscale off, and launching Docker Desktop from its card.

See the [dated verification log](../plan/PROGRESS.md) for test results and other limitations.
The [product roadmap](../plan/README.md) also covers proposals without a delivery plan.
