# Plans

## Developer monitoring

[Developer utilities](deliver-developer-utilities.md) implements the Mac Ports view,
Developer files and [Disk space navigation and comparison](deliver-disk-space.md).
The feature packs retain the original rationale, acceptance criteria and wireframes.

## Proposed

[Move to Trash](developer-monitoring/cleanup.md) needs a native identity and safety check before
file operations can ship. [Compare hosts](developer-monitoring/compare.md) and
[Projects](developer-monitoring/projects.md) remain proposals. See the
[engineering guide](developer-monitoring/implementation.md) for integration points.

## Delivered

All 17 plans below landed on `main` by 2026-12-25.
The briefs, branch names and setup instructions record the original work. The logs explain changes
to scope. A merged plan can still have device checks or release steps outstanding.

| Date | Delivered | Commit on main |
| --- | --- | --- |
| 2026-12-25 | [Disk space names what it can't read, and Scan with sudo](deliver-disk-space-hidden.md) | `f5b3942e` |
| 2026-12-23 | [Mac performance and architecture audit](deliver-perf-audit.md) | `47057aa7` |
| 2026-12-23 | [Remote hosts from far away, and chart loading](deliver-remote-reliability.md) | `a560c7ce` |
| 2026-12-23 | [Test quality, reliability and speed](deliver-test-quality.md) | `0099b517` |
| 2026-12-13 | [iPhone at a glance](deliver-ios-at-a-glance.md) | `213efab8` |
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
