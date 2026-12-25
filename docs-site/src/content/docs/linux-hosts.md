---
title: Monitor a Linux host
description: Install the bundled StatGlass agent on a Linux server and monitor it from your Mac.
group: Remote hosts
order: 31
---

In Hosts, add the Linux server using its SSH alias or `user@address`, then choose Check connection. The same SSH key and host verification requirements apply as for [another Mac](/docs/remote-macs#set-up-access). StatGlass bundles static agents for x86_64 and aarch64 Linux; the Mac app remains the controller. Linux setup requires systemd.

## Installing the agent

Review the detected system, installation path, service account and history budget before installing. A normal account uses a systemd user service; a root SSH account uses a system service. If lingering is off, setup shows the command needed to keep a user service running after logout.

To add this host directly to an iPhone, connect over SSH and run `~/.local/bin/statglass-agent pair` as the installing user or `sudo /usr/local/bin/statglass-agent pair` for a system install. See the [iPhone pairing steps](/docs/iphone#pair-a-host).

## What you see

Select the host to view live metrics, stored history, per-app usage and disk space reports. Linux memory charts show used and cached memory. Containers show cgroup services and containers where available. Sensor, power and container details depend on the host's hardware and read permissions.

## Disk space

A disk space report shows what the agent's account can read. Folders that belong to other accounts are counted in **Other**, and the report names them. If that account has passwordless sudo, choose **Scan with sudo** to measure them too. StatGlass connects a second time over SSH and runs the installed agent as root for that report. It reads file sizes, changes nothing on the server, and ends when you close the dashboard, start a normal scan or lose the connection.

StatGlass never asks for or stores a sudo password. If sudo wants one, the scan stops and says so.

## Agent updates

Older agents need one Update agent action to gain automatic updates. After that, each Linux host checks and installs signed compatible releases independently through systemd. Host settings show its update preferences and results.

If a server is reinstalled or replaced, Re-pair adds its new identity and keeps the old mirrored history as an offline host. Host settings also provide agent removal.
