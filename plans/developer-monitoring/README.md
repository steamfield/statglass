# Developer monitoring on Mac

[Developer utilities](../deliver-developer-utilities.md) implements Ports, Developer files and
Disk space navigation and comparisons on Mac. Move to Trash, Compare hosts and Projects
remain proposals. The original planning baseline was `4b043685`. Each pack contains a PRD, an RFC and a delivery plan. [Workflow wireframes](wireframes.md) illustrate actions and sample states. Follow the actual screens and component sources for presentation.

**Start here** — read the [implementation guide](implementation.md), then the selected
pack's implementation sequence. Two changes to the existing scanner take priority
given how often inspection leads to cleanup. The four developer features below retain
their relative order.

| Disk space first | First useful release | Dependency |
| --- | --- | --- |
| [Keep your place](disk-experience.md) | Restore the folder after Scan again, jump to a file’s siblings and keep copy feedback in view. | U1–U3 use the retained report. U4 depends on S3. |
| [Move to Trash](cleanup.md) | Review one eligible local file and locate it in Trash. | Prove identity and native move safety first. Folders have a separate gate. |

If the native handoff cannot guarantee the reviewed target, ship the navigation polish
and continue with Ports. Keep the existing Finder action available throughout.

| Order | Decision a developer can make | First useful release | Cost and confidence |
| --- | --- | --- | --- |
| 1 · [Ports](ports.md) | Which checkout am I about to open or restart? | Find an exact TCP listener and inspect its directory | Medium. Port search exists. Directory coverage is the risk. |
| 2 · [Developer storage](storage.md) | Which checkout should I investigate for disk growth? | Rank build output across checkouts in one scan | Medium. The scanner sees more than the retained tree. |
| 3 · [Compare hosts](compare.md) | Which worker warrants investigation at the slow point? | Compare recorded CPU across a fixed interval | Medium. Strong fit for distributed work, narrower audience. |
| 4 · [Projects](projects.md) | Which checkout is using memory even without a server? | Group current process readings by checkout | Larger. Depends on Ports proving ownership is useful at scale. |

Both forgotten worktrees and distributed test monitoring came up in the maintainer’s own workflow. Public reports in the packs illustrate failure modes. They cannot establish prevalence. The order estimates user value per engineering effort. If checkout identification proves unreliable, ship the useful parts of Ports, move storage and comparison ahead and hold Projects. Storage and comparison can proceed independently.

## One place for each question

Use Processes, Disk space and Hosts. Keep the existing sidebar, menu bar, defaults and shortcuts. Ports and Projects share a view picker in PageHeader actions before the search field. The current card title stays hidden. The header search stays put. The CPU, Memory and other column sets return unchanged when switching back to All processes. Keep each view's search, sort, scroll and expanded rows within the current host visit. A drill-down carries its own explicit filter and Back restores the source. Never carry a PID or path across hosts.

Open or copy a known web address before considering an HTTP client. A listener proves neither the protocol nor service health. Wait for evidence of repeat health checks before adding probes or saved credentials. Likewise, leave automatic cleanup, idle-process warnings and build verdicts out until the app has trustworthy evidence for each action. Start on Mac. A read-only comparison on iPhone depends on testing the Mac workflow and measuring simultaneous phone session costs.

## Shared acceptance criteria

- Compare the existing screen and the proposal with five developers who use parallel checkouts or workers. Alternate task order with different fixtures. Time from the named page to the correct answer, record incorrect actions and ask what evidence they used. Targets below are proposals. If the baseline is just as fast and accurate, keep the simpler screen. No production telemetry.
- Use the [design system](../../plan/design-system.md), PageHeader, SectionCard, DataTable and chart primitives. Keep numeric columns stable, show full truncated names on focus, preserve row position during interaction and give every pointer action a keyboard equivalent. At narrow widths move secondary facts into detail. Show gaps and uncertainty in text as well as color. The wireframes specify no colors, typography, dimensions or custom controls. Use the gallery and neighboring screens for those decisions.
- Each release needs a real route through mock transport, typed failures, empty and partial data, dark and light screenshots against its neighbor and gallery, keyboard and narrow-window checks. Test invalid inputs, host changes, late replies, hide, reopen and teardown. Verify each regression test fails with the behavior removed.
- Rust owns measurement and attribution. New desktop operations go through the transport contract, mock and Tauri adapter. Regenerate bindings from Rust. Keep private metadata out of remote messages, URLs, logs, telemetry and history. No schema migration or new background poll. Cancel work and drop sensitive results when the owning view closes. The Disk space baseline follows the existing dashboard report lifetime described in its RFC. For Back, retain only the minimum navigation state in memory and revalidate it on return.
- Run scoped tests first, then `bun run test:e2e` for affected journeys, `make check`, `make bindings-check` and applicable architecture and performance gates. Compare measured visible cost and menu-bar-only CPU against the same build without the feature. The combined idle budget stays below 0.5%. Record hardware, coverage and unresolved risks in [Progress](../../plan/PROGRESS.md) before marking a phase complete.

## Review decisions · 2026-12-12

The ce:devils-advocate review of the original four proposals found five issues. The two additional Disk space packs and later implementation sequences have not had that independent review.

| Risk | Decision |
| --- | --- |
| Port enumeration hides unreadable processes and merges address families | Return typed results before the existing numeric projection. |
| Shared hard links can change checkout totals with traversal order | Exclude multi-link files and propagate failed listings before folding the tree. |
| An unmeasured remote offset can look like zero | Validate observation age in Rust. Hide unaligned rows and buckets overlapping gaps. |
| A Git pointer can escape the intended directory | Storage reads names only. Ports and Projects leave unsafe metadata unresolved. |
| The process detail route shows disk I/O and cannot perform the proposed quit workflow | Use inline disclosure and focus the exact member in All processes. Keep existing confirmation and refusal rules. |

The wireframes replace the styled prototype after design feedback. Validate the implementation
against the linked app components and the gallery before release. The reviewer checked the
proposals before these revisions. The proposed performance and usability targets remain untested.
