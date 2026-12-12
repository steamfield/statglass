---
title: What StatGlass measures
description: Every module StatGlass shows, from CPU and GPU to battery, processes and containers.
group: Metrics
order: 20
featured: true
---

StatGlass groups its readings into modules. Each one has a popover card and a dashboard page.

| Module              | What you get                                                                                    |
| ------------------- | ----------------------------------------------------------------------------------------------- |
| CPU                 | Total and per-core load, efficiency and performance clusters, top processes                     |
| GPU                 | Utilization, frequency, GPU time per process                                                    |
| Memory              | App, wired, compressed and cached memory, pressure, swap                                        |
| Power & Sensors     | Power draw with per-app lines, thermal zone history, temperatures, fan speeds and thermal state |
| Network             | Rates per interface, download and upload per process                                            |
| Disk                | Read and write rates, free space, top processes and an on-demand space report with a treemap    |
| Battery             | Charge, health, cycle count, power in or out, time remaining                                    |
| Processes           | Every process, with CPU, memory, disk, network and GPU columns                                  |
| Containers (opt-in) | Local Docker CPU, memory and I/O, history, logs, storage inventory and reviewed cleanup         |

## Find a local server

On **This Mac**, open **Processes** and type a number such as `3000`. Choose **Show port 3000**
for an exact match, or select **Ports** to see TCP listeners visible to your account.
Expand the port to check the process, working directory and Git checkout when available.
Select **Refresh** to take another snapshot. **Show in All processes** follows the same
process and checks when it started in case macOS has reused its PID.

For a verified loopback address, choose **Copy address**, **Open as HTTP** or **Open as HTTPS**.
Choose the protocol your server uses. StatGlass does not probe the port. A wildcard
binding means the process listens on all interfaces. If Containers is enabled and the
proxy matches one published port, **View container** opens its details.

## Inspect build output

Scan a volume in **Disk space** on **This Mac**. After the scan finishes, open **Developer files**.
The table counts `node_modules` and `.next` beside a package manifest and `target` beside
a Cargo manifest. Expand a location to reveal the measured folders in Finder. A Git marker
groups outputs by checkout path, so two worktrees have separate rows. Shared hard links
are excluded. The sizes describe allocated space and can differ from what cleanup frees.

Choose **Scan again** to return to the same folder or its nearest visible parent. Comparable
measurements show how much changed during this dashboard session. A missing comparison
means StatGlass could not verify both measurements. From **Largest files** you can also
inspect the containing folder and return to your place in the list.

## Network per process

macOS only shows an app the network traffic of processes owned by the same user. System services run as other users, so their traffic counts toward the interface totals but isn't listed per process.

## Containers

Enable monitoring from Containers and choose one local Docker engine. StatGlass reads the Unix socket directly and needs no Docker CLI. Up to 128 containers are monitored at once; larger inventories show explicit partial coverage. Container memory and the macOS runtime footprint are separate measurements. Logs stay in memory while viewed.

Storage & cleanup scans images, writable layers, volumes and daemon build cache on demand, with a five-minute cache. Review stopped containers and unused resources by size and project, then confirm selected actions. Volumes require a separate data-loss acknowledgement, and bind-mounted host files are never removed.

Past readings for every module are kept as [history](/docs/history).
