---
title: Privacy and data
description: What StatGlass reads, where it stores history and settings, and what leaves your Mac.
group: Privacy
order: 40
---

StatGlass reads macOS data as your user, without a privileged helper, and stores history on your Mac. The app has no telemetry.

See the [StatGlass for iPhone privacy policy](/docs/iphone#privacy) or [get help with the iPhone app](/docs/iphone#support).

## Permissions

If you turn on an alert in Settings, macOS asks once whether StatGlass may send notifications. Monitoring another Mac requires Remote Login and SSH key access on that Mac; setup uses a bundled SSH helper and may require native macOS approval there. See [Monitor another Mac](/docs/remote-macs).

## Where data lives

History and settings are in `~/Library/Application Support/com.tryopendata.statglass/`, logs in `~/Library/Logs/com.tryopendata.statglass/`. [Uninstall](/docs/install#uninstall) removes both.

## What leaves your Mac

- **Public IP address.** When a view requests network addresses, each host may contact `api.ipify.org` over HTTPS to look up its own public IP address. This can happen in Overview, Network, Hosts or the menu bar popover, even when update checks are off. A remote host runs its own lookup and sends the result back over SSH. StatGlass caches the result for up to 24 hours and can refresh it sooner if the network changes.
- **Updates.** StatGlass contacts GitHub to [check for updates](/docs/updates). You can turn off automatic checks in Settings.
- **Remote monitoring.** If you enable remote monitoring, authorized clients can read that host's metrics and history directly over SSH. Your Mac keeps a separate local history mirror for each remote host it monitors.
- **Alerts.** If you set up delivery to an ntfy server or webhook, StatGlass sends alert messages to that destination. Webhooks also receive the host name, rule, alert type and time.

## This website

This documentation site is separate from the app, and nothing the app collects is involved. The star button in the header and footer shows the repository's star count, which your browser asks api.github.com for when the page is idle (at most once every six hours), so GitHub sees your IP address. For every visitor, without cookies until you accept the consent banner, the site sends PostHog page views and page leaves (time on the page and how far you scrolled), clicks, repeated rapid clicks, field changes and form submissions (which element you used and its text, never what you type into a field), and how fast pages load. Every page also loads PostHog's settings script and web vitals library from PostHog's servers.

The site records `download_clicked`, `demo_started` and `demo_dashboard_opened` for download and demo actions.
The `outbound_clicked` event records clicks on links to the StatGlass GitHub repository, including its star buttons.

Until you choose, and after you decline, PostHog stores nothing on your device and there are no heatmaps or session replays; declining stores only the `sf-consent` cookie set to `denied`, so the banner doesn't ask again. If you accept, PostHog sends `$opt_in`, stores its identity and consent cookies on .steamfield.io, shared with the other Steamfield sites, plus a copy of the identity in this site's localStorage and sessionStorage, and records heatmaps and a replay of your visit with browser console messages. Replays mask every input field, leave out the live demos, and record no network request bodies or headers. The [Steamfield privacy page](https://steamfield.io/privacy) has the details and lets you change your choice.
