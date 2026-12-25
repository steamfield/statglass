# Plan: Disk space shows what it can't read

Skill: deliver. Profile: deliver. On resume, re-read shared/lane-dag.md before anything else.
plan_graph: /Users/riley/.claude/plugins/cache/claude-essentials/ce/6.3.2/shared/scripts/plan_graph.py
Status: done (2026-12-25).
Started: 2026-12-25. Timebox: none. Landing branch: deliver/disk-space-hidden.
Gate: `make check` then `make bindings-check`, `make mobile-rust-check`, `make rust-linux-check`. Filtered tests: `cargo test -p <crate> <name filter>`, `bun run test -- <path>`. Typecheck: `cargo check --workspace --all-targets`, `bun run typecheck`.
Runner: plain commands. Rust commands are prefixed with `CARGO_TARGET_DIR=/private/tmp/claude-501/-Users-riley-Projects-statglass/c69ba0e1-f9c2-406a-9bd3-0c11446f4bcb/scratchpad/target` so lanes share one build cache.
Worktree setup: `bun install --frozen-lockfile && make stub-dist`.
Suppressions: biome-ignore, #[allow(, #[expect(
Manifests: Cargo.toml, package.json

## Spec

On a Linux host where the agent runs as an ordinary user, the disk space report puts every folder that user can't read into "Other" and says only how many there were. On one host that hid 60 GB of Rust build output in another account's home: 96 GB of "Other" on a 118 GB disk. This change names those folders, marks caches as caches, and lets a user with passwordless sudo rescan the volume as root so nothing is hidden.

### What was found (2026-12-24)

- The agent runs as the SSH login user under a systemd user unit with `NoNewPrivileges=yes`, so the daemon can never use sudo. A new SSH session for the same login can.
- 35 folders were unreadable. 34 were small system folders and one was `/home/rr` (`rr:rr`, mode 750), which held nearly all of the space. The report keeps the first 50 unreadable folders in walk order, unranked and without owners, behind a closed "Skipped folders" disclosure.
- The space inside `/home/rr` was Cargo target folders. Cargo writes a `CACHEDIR.TAG` file (https://bford.info/cachedir/) in each one, as do uv, pytest, ruff, mypy and others. StatGlass doesn't look for it: `developer.rs` recognizes `target` only beside a `Cargo.toml`, and only on this Mac.
- Over `ssh -T`, `sudo -n` (sudo-rs 0.2.13) passed 200 KB of binary through unchanged and the child saw stdin close when the SSH client went away.

In scope:

1. A Linux host's report says which account the scan ran as and names the unreadable folders with their owners, likeliest to be large first. "Other" shows the first of them in the tile's tooltip, the table row and the summary note.
2. A folder holding a `CACHEDIR.TAG` file is marked as a cache on every host, this Mac included, in the table and the tile's tooltip.
3. "Scan with sudo" on a Linux host's report that has unreadable folders. It opens a second SSH session that runs the installed agent through `sudo -n`, scans as root, and answers the same space queries. The process exits when the session closes. Nothing is installed, and no sudo rule or setting changes.

Out of scope: deleting anything on any host, from StatGlass or through a copied command (D-132); asking for or storing a sudo password; a persistent root helper; the phone; sizes or estimates for folders that weren't read; a list of all caches; changes to rr; naming hidden folders on a Mac, whose unreadable folders are mostly system-protected.

Assumptions (the user can override):

- `CACHEDIR.TAG` is matched by name on a regular file. The walk is metadata only and opens no file (D-114), so the tag's signature line isn't checked.
- The sudo process keeps full root for its life. It could drop to the login user plus `CAP_DAC_READ_SEARCH`, but the login user already has passwordless sudo, so that guards only against bugs in code that calls stat and readdir, and costs a page of unsafe FFI that has to run before any thread starts.
- "Scan again" on a sudo report scans with sudo again. A scan from the volume list never does.
- The sudo report lives only as long as its SSH session, like every remote report (D-117).
- The sudo process runs outside the agent's systemd unit, so it gets no memory limit. It starts under `nice -n 10` like the unit, which also lowers its best-effort I/O priority, and walks on two threads as the agent does.

Error model:

| What fails | Where it is detected | What the user sees |
| --- | --- | --- |
| sudo wants a password | sudo's stderr, checked only when the endpoint's command is `SudoSpace`; `RemoteError::Refused` | "sudo on prod asks for a password. A sudo scan needs passwordless sudo for this login." The old report stays. |
| sudo refuses for another reason | same | "sudo on prod refused: <sudo's text>" |
| sudo isn't installed | the agent's own marker line, same check; `Refused` | "sudo isn't installed on prod." |
| The agent's host id is missing, unreadable or malformed | `identity::saved` returns an error for each; the agent prints a marker line with the reason and exits before sudo; `Refused` | "The agent on prod couldn't read its host id: <reason>" |
| sudo is installed but this account can't start it | the agent prints `SUDO_NOT_STARTED` and the reason; `Refused` | "The agent on prod couldn't start sudo: Permission denied (os error 13)" |
| The host can't be reached, or answers as another host | the existing handshake | the existing connection errors |
| One route is refused by sudo and the other times out | `connect()`, which picks the cause the user has to act on, not `connect_routes()` | the refusal |
| The sudo session drops while scanning, or while its report is open | the session's own loop: the stream ends, or the heartbeat rule every other session uses (`policy::heartbeat_lost`) says the host stopped answering | Status reads as failed until the next start or clear: "The sudo scan's connection to prod ended, so its report is gone." A folder or file read of that report is `Refused` with the same text, which makes the view read status again. The agent's own report shows if there is one. |
| The agent or the sudo session is already scanning | the source asks the agent's status before it connects; the service itself on a live session | "a scan is already running" |
| The dashboard closes, the Mac sleeps, the host is removed, or a normal scan or cancel arrives while sudo is still connecting | a generation number in the source, raised by each of those | the start returns `Refused("The scan was cancelled")`; the new session is dropped and no scan starts |
| The connection dies without a close, so the root process hears nothing | the agent, when no bytes arrive on stdin for 90 s (the client pings every 15 s) | nothing; the process exits |
| The host's agent is too old | `visibility` is absent | no button and today's wording |

## Contracts (scaffold commit)

Decision entry D-170 in `plan/decisions.md`, written before the types change, since the report crosses the wire.

`crates/statglass-schema/src/disk_space.rs` (added fields only, `Option` so an older host decodes as `None`):

    pub struct SpaceNode { ..., /// The folder holds a CACHEDIR.TAG file. None: the host is too old to say.
        pub cache: Option<bool> }
    pub struct SpaceReport { ..., /// Who scanned and what they couldn't read. None on a Mac or an older host.
        pub visibility: Option<SpaceVisibility> }
    pub struct SpaceVisibility {
        pub account: String,                 // "riley"
        pub hidden: Vec<SpaceHiddenFolder>,  // permission denied only, likeliest to be large first, at most 50
        pub sudo: SpaceSudo,
        /// How many folders the account had no permission to read.
        pub denied: u32,
    }
    pub struct SpaceHiddenFolder { pub path: String /* absolute */, pub owner: Option<String> /* None: gone since */ }
    pub enum SpaceSudo { Unneeded, Available, Used }   // snake_case
    pub const SUDO_REPORT_IDS: u32 = 1 << 31;          // report ids at or above this belong to a sudo scan

`SpaceReport::unreadable` and `unreadable_paths` keep their meaning and stay relative to the volume root. They still count folders that vanished or failed to read for another reason; `visibility` doesn't.

`ScanPlan` gains `accounts: Option<Accounts>`, the host's accounts and the one scanning. Linux fills it; `None` leaves `visibility` out of the report, so no code is gated by platform inside `report()` and the tests run on a Mac. `ListError` gains `Denied`, which `StdLister` returns for a permission error.

Phases 2 and 3 each open with a small scaffold of their own, which owns the files a new variant or command touches elsewhere: the match in `src-tauri/src/handover/worker.rs`, the command list in `src-tauri/src/lib.rs`, `src/desktop-transport/native-disk-space.ts` and the generated bindings.

Layout:

    crates/statglass-collect/src/disk_space/
      hidden.rs          NEW: Accounts (parses passwd) and Denied, the 50 best denied folders so far.
                         A better one evicts the worst, so order found doesn't matter
      walk.rs            records denied folders in Denied; flags a folder whose listing has the tag
      tree.rs            Node carries `cache`
      portable.rs        a permission error is ListError::Denied
      mod.rs             report() fills visibility when the plan has accounts
    crates/statglass-collect/src/linux/space.rs   plan() fills accounts from /etc/passwd and geteuid()
    crates/statglass-engine/src/
      disk_space.rs      SpaceService::with_sudo(): ids start at SUDO_REPORT_IDS | epoch seconds, reports say Used
      identity.rs        saved(dir) -> Result<HostId, SavedIdError>: reads host-id and never writes
    crates/statglass-remote/src/
      space_server.rs    NEW: serve_space(stream, host, service): a ServerProvider that answers space queries only
    crates/statglass-agent/src/
      cli.rs             `space --stdio (--sudo | --host-id ID)`
      space.rs           NEW: --sudo reads the host id and execs sudo on itself; --host-id serves the scan on stdio
                         and exits when stdin closes or stays silent for 90 s
    crates/statglass-session/src/
      command.rs         RemoteCommand::SudoSpace { bin }, #[serde(skip)], never saved
      sudo_refusal.rs    NEW: turns a sudo run's stderr into Refused
      connect.rs         asks sudo_refusal first, only when the endpoint's command is SudoSpace
      calls.rs           serve_queries(): the request/reply loop, with pings, for a session that carries nothing else;
                         accept() turns an Answer into a Result for both callers
      sudo_space.rs      NEW: SudoSpace, one sudo session: open(), call(), and close on drop
      source/queries.rs  loses the space_* methods
      source/space.rs    NEW: the space_* methods, sending each call to the agent's session or the sudo one
      source.rs, source/control.rs   sleep() and stop() end the sudo session
    src-tauri/src/disk_space.rs   disk_space_start_sudo(host, volume)
    packages/core/src/
      transport/contracts.ts      diskSpaceStartSudo(host, volume)
      mock/disk-space*.ts         visibility, cache and sudo in the mock, behind the `disk-space-hidden` scenario
    src/app/routes/dashboard/disk-space/_lib/hidden.ts   NEW: the wording for hidden folders

How a sudo report's calls find it: `source/space.rs` sends a call that names a report by its id (at or above `SUDO_REPORT_IDS` goes to the sudo session). Status goes to the sudo session while there is one. Report asks the sudo session first and falls back to the agent's. Volumes always go to the agent. Cancel goes to whichever is scanning. Clear, a normal start, sleep and stop end the sudo session. The shell's other commands don't change.

## Phases

### Phase 1: hidden folders are named and caches are marked (MVP)

Demo: `bun run dev:fast`, open `/?scenario=linux-host,disk-space-hidden`, pick linux-tailscale, Disk space, scan `/`. Other names `/home/ci`.
Scaffold: 627e6b0d
Tag: deliver-disk-space-hidden-phase-1
Test cases:

- hidden.rs ranking: a folder that is an account's home comes first (`/home/ci`, `/var/lib/postgresql`), then fewer path components, then path order. Accounts whose home is `/` or `/nonexistent` don't count.
- hidden.rs: with 5,000 small folders found before `/home/ci`, `/home/ci` is still first and 50 are listed.
- portable: a folder removed between its parent's listing and its own counts in `unreadable` but not in `denied` or `hidden`.
- hidden.rs owners: the passwd name, the number when passwd has no such uid, `None` when the folder is gone. Garbled passwd lines are skipped.
- hidden.rs: a volume mounted at `/data` gives absolute paths under `/data`, and homes are matched on the absolute path.
- walk: every unreadable folder counts. `unreadable_paths` stays at 50 in walk order.
- report on Linux as a normal user: `account` is the effective user and `sudo` is `available`. As root it is `unneeded`. On a Mac `visibility` is `None`.
- cache: a folder with a regular file `CACHEDIR.TAG` has `cache: Some(true)`. Its parent and a folder with a subfolder of that name have `Some(false)`. A cache inside a preview keeps the flag. Files and synthetic entries have `None`.
- skew: a report and a node encoded without the new fields decode with `None`, and new ones decode with the old struct shapes.
- UI: with hidden folders the note reads "Other is used space no file accounts for: snapshots, filesystem metadata and 35 folders riley can't read, including /home/ci." The disclosure lists "/home/ci, owned by ci". The Other row's note and tile tooltip name the first folders.
- UI: a report with `visibility: null`, or a Mac's, reads as it does today.
- UI: a cache row's note is "Cache: its app can rebuild it", and its tooltip says "Cache folder".

| Lane | Size | Owns files | Reads | Tests | Model | Status | Branch | Done when |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| a | M | crates/statglass-collect/src/disk_space/hidden.rs, crates/statglass-collect/src/disk_space/walk.rs, crates/statglass-collect/src/disk_space/tree.rs, crates/statglass-collect/src/disk_space/portable.rs, crates/statglass-collect/src/disk_space/mod.rs, crates/statglass-collect/src/disk_space/tests.rs, crates/statglass-collect/src/linux/space.rs | contracts, crates/statglass-collect/src/linux/procfs.rs | crates/statglass-collect/src/disk_space/hidden_tests.rs | sonnet | merged | deliver/disk-space-hidden-1a | hidden and disk_space tests pass |
| b | M | packages/core/src/mock/disk-space.ts, packages/core/src/mock/disk-space-tree.ts, packages/core/src/mock/disk-space-regressions.test.ts, packages/core/src/mock/disk-space-fixture.ts, packages/core/src/mock/disk-space-volumes.ts, src/app/routes/dashboard/disk-space/_lib/, src/app/routes/dashboard/disk-space/_components/space-summary.tsx, src/app/routes/dashboard/disk-space/_components/space-map.tsx, src/app/routes/dashboard/disk-space/_components/space-table.tsx, src/app/routes/dashboard/disk-space/_components/space-report.tsx, src/app/routes/dashboard/disk-space/hidden-regressions.test.tsx | contracts, plan/design-system.md | src/app/routes/dashboard/disk-space/hidden-folders.test.tsx, packages/core/src/mock/disk-space.test.ts | opus | merged | deliver/disk-space-hidden-1b | hidden-folders tests pass |

#### Lane a brief

- Goal: the collector says who scanned, names the unreadable folders with owners in a useful order, and marks cache folders.
- Interface: as stubbed in `hidden.rs`: `Accounts::parse(passwd, uid)`, `Denied::new(root, accounts)`, `add(&rel)`, `visibility()`. The scaffold already wires them: the walk holds an `Option<Denied>` made from `ScanPlan::accounts`, `visit` adds to it on `ListError::Denied`, and `report()` reads it. `tree::Node.cache: bool`, set through `Tree::mark_cache(id)`. `Scan::report` keeps its signature. `linux::space::plan_in` fills `accounts` from `/etc/passwd` under its `SysRoot` and `geteuid()`.
- Behavior: the phase 1 cases for hidden.rs, walk, report and cache. The passwd text comes from `/etc/passwd`; when it can't be read, homes rank nothing and owners are numbers.
- Entry points: `Walk::visit` (both the unreadable branch and the listing), `Tree::record_listing` and the prune and fold paths (a kept node keeps its flag), `Node::view` (used by `subtree`, `breakdown` and previews), `synthetic()`, `Scan::report`. `highlights` and `projection` don't read the flag and stay unchanged.
- Invalid inputs: an empty passwd, lines with too few fields, a non-numeric uid, a relative or empty home, a path that isn't UTF-8 (shown lossily, as `display` does), no unreadable folders (an empty list).
- Mutations: keep the first 50 denied folders instead of the best 50; count a vanished folder as denied; match homes on the root-relative path; mark the parent instead of the folder; accept a directory named `CACHEDIR.TAG`.
- Decisions already made: match by name only; homes and paths are absolute under `ScanPlan::root`; at most 50 folders are held in memory whatever the count; owners read with `symlink_metadata` when the report is built, for the listed 50 only.
- Out of scope: opening any file in the walk; sizes for hidden folders; macOS visibility; a new `SpaceKind` or `SpaceCategory`.
- Done when: `cargo test -p statglass-collect disk_space` passes and `make rust-linux-check` compiles.

#### Lane b brief

- Goal: the report's Other tile, row and note name the hidden folders, caches are labelled, and the mock reproduces both.
- Interface: `_lib/hidden.ts` exports `hiddenNote(report): string | null` ("35 folders riley can't read, including /home/ci", counted by `denied`; for one folder, "/home/ci, which riley can't read") and `otherHint(report): string | null` ("Includes /home/ci, /root and 33 more folders riley can't read"; for two, "Includes /home/ci and /root, which riley can't read"). Unreadable folders beyond `denied` keep today's wording as one more part of the note. `SpaceMap` and `SpaceTable` take `otherHint: string | null`. `MockVolume.visibility: SpaceVisibility | null`, and the mock tree's `Node` carries `cache`.
- Behavior: the phase 1 UI cases. The scenario `disk-space-hidden` moves linux-tailscale's 38.6 GB `/home/riley/media` into `/home/ci/.cache/sg-target` (a cache), which the normal scan can't read, so used space still matches the `disk.*` series.
  Without `visibility` or with `denied: 0`, every sentence stays as it is today. In the disclosure the hidden folders replace the "Could not read" lines, and the count of the rest keeps its sentence. The Other row shows the hint in place of its note, the tile's tooltip shows it on its own line, and `kindLabel` says "Cache folder" for a finished cache. The Mac tree's `Projects/statglass/target` is a cache too.
- Entry points: `SpaceNotes`, `TileTip`, `NameCell`, `kindLabel`, the mock's `view`, `synthetic` and `report`.
- Invalid inputs: `denied: 0` with `unreadable > 0` (today's "folders that could not be read" wording); `owner: null` (no "owned by"); a very long path (truncated with a title, as the list does now).
- Mutations: name folders on a report without `visibility`; drop the note when only one folder is hidden; show the cache note on every folder.
- Decisions already made: no per-folder size claims; no change to the tile's own label; no new card, badge or color.
- Out of scope: the sudo button; Mac wording; the phone.
- Done when: `bun run test -- src/app/routes/dashboard/disk-space packages/core/src/mock` passes and `bun run typecheck` is clean.

### Phase 2: a sudo session answers space queries

Demo: a built agent in a temp folder on prod, driven by an ignored test in `crates/statglass-remote/tests/` over real SSH. It scans `/` through `sudo -n` and prints the size of `/home/rr`.
Depends on: phase 1
Scaffold: a68ec026
Tag: deliver-disk-space-hidden-phase-2
Test cases:

- agent CLI: `space --stdio --sudo` and `space --stdio --host-id ID` parse. Both flags, neither, a bad id or a missing `--stdio` is a usage error.
- agent `--sudo`: with a fake `sudo` first on PATH, it runs `sudo -n -- <self> space --stdio --host-id <saved id>` with `LC_ALL=C`, and the stdio session works through it. With no sudo, or no usable host id, it prints that marker and exits non-zero.
- agent `--host-id`: greets with that id, answers `SpaceVolumes`, refuses `History`, `AlertRules` and `SetAlertRules` as unsupported, answers pings, exits when stdin closes (also mid-scan) and after 90 s of silence.
- `identity::saved`: a missing, unreadable and malformed file are three errors, and none creates or changes a file.
- service: ids from `with_sudo` are at or above `SUDO_REPORT_IDS`, two services started a second apart don't share one, and reports say `used`.
- command: `SudoSpace` runs under `nice -n 10`, quotes its path like `Agent`, and can't be serialized into a saved host.
- refusals: classic sudo and sudo-rs password texts, "not allowed to execute", a sudo line after a login banner. An `Agent` session whose stderr holds the same text keeps its ordinary retryable error.
- session: replies reach their callers, a peer that stops answering pings ends the session by the shared heartbeat rule, and dropping it closes the stream.

| Lane | Size | Owns files | Reads | Tests | Model | Status | Branch | Done when |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| a | M | crates/statglass-agent/src/space.rs, crates/statglass-agent/src/cli.rs, crates/statglass-agent/src/lib.rs, crates/statglass-remote/src/space_server.rs, crates/statglass-remote/src/host_queries.rs, crates/statglass-engine/src/disk_space.rs, crates/statglass-engine/src/identity.rs | contracts, crates/statglass-remote/src/host_server.rs, crates/statglass-remote/src/server.rs | crates/statglass-agent/tests/space.rs | opus | merged | deliver/disk-space-hidden-2a | space tests pass |
| b | M | crates/statglass-session/src/command.rs, crates/statglass-session/src/sudo_refusal.rs, crates/statglass-session/src/connect.rs, crates/statglass-session/src/calls.rs, crates/statglass-session/src/sudo_space.rs, crates/statglass-session/src/source/queries.rs | contracts, crates/statglass-session/src/source/policy.rs, crates/statglass-session/src/session.rs | crates/statglass-session/src/sudo_space_tests.rs | opus | merged | deliver/disk-space-hidden-2b | sudo_space tests pass |

Scaffold for this phase: module registrations in the agent's, session's and remote's `lib.rs`; the `SudoSpace` command variant and its arm in `src-tauri/src/handover/worker.rs` (refused, as `Restricted` is); the marker lines both sides share; `policy` visible to the crate; the stubs below; the tests; and `crates/statglass-remote/tests/sudo_space_host.rs`, the ignored test the demo runs.

#### Lane a brief (review: lane)

- Goal: the installed agent can serve disk space queries, and nothing else, on its own stdin and stdout, and can start itself that way through sudo.
- Interface, as the scaffold stubs it (the CLI parsing, its tests and the dispatch in `lib.rs` are already done): `SpaceCommand::Sudo` and `SpaceCommand::Serve { host: HostId }`. `space::through_sudo() -> ExitCode` replaces the process with `sudo -n -- <current_exe> space --stdio --host-id <id>` and only returns when it can't. `space::serve(host) -> anyhow::Result<ExitCode>` runs the session. `statglass_remote::serve_space(stream, host, service, silence)` serves one session on any stream. `SpaceService::with_sudo()`. `identity::saved(dir) -> Result<HostId, SavedIdError>`.
- Behavior: the phase 2 agent, identity and service cases. `--sudo` runs before the async runtime starts, like the device commands. Its failures print one marker line on stderr (`SUDO_MISSING`, or `HOST_ID_UNREADABLE` followed by the reason) and exit 1. The Hello carries the given id and this machine's host info.
- Entry points: `SpaceAccess` (made usable by the new module), every place `SpaceService` hands out a report or an id. The user layout's data directory comes from `AgentEnv::from_process()`; there is no `--system` or `--data-dir`, since a system agent is already root.
- Tests beyond `tests/space.rs` go in `#[cfg(test)]` modules of the owned files: the 90 s silence with paused time over an in-memory stream, a scan stopping when the stream closes, `with_sudo`'s ids and `used`, and the three `saved` errors.
- Invalid inputs: both flags, neither, an id that isn't a UUID, no `--stdio`, stray arguments; a `host-id` file that is missing, empty, unreadable or not a UUID; a client that sends live interest, history sync, or alert rule edits.
- Mutations: answer `History`; leave the walk running after stdin closes; drop the silence limit; give a sudo report an ordinary id.
- Decisions already made: full root for the process's life; no files written, no locks taken, no socket, no engine.
- Out of scope: the controller; memory limits; changing the daemon's own `serve`.

#### Lane b brief

- Goal: the controller can open one sudo session to a host, ask it space queries, learn why sudo refused, and notice when it ends.
- Interface: `SudoSpace::open(dialer, endpoint, local, host) -> Result<SudoSpace>`, `ask(query, pick) -> Result<T>`, `is_open()`; dropping it closes the stream. `calls::accept(answer, pick)` holds what `RemoteSource::ask` does with an `Answer` today, and both use it. `sudo_refusal::recognize(host, stderr) -> Option<RemoteError>`.
- Behavior: the phase 2 command, refusal and session cases. `open` takes the source's own endpoint, whose command is an `Agent`, and swaps in `SudoSpace { bin }`; any other command, or a system agent (already root), is `Unsupported`. The command line is `exec nice -n 10 "<bin>" space --stdio --sudo` inside `sh_c`. A ping goes out every 15 s.
- Entry points: `RemoteCommand::serve_command`, `RemoteSource::ask`. `classify_greeting_failure` already asks `recognize` first, only for `SudoSpace`.
- `policy::heartbeat_lost` is visible to the crate and is the only rule for a silent host.
- Invalid inputs: a banner before sudo's line; sudo's harmless "unable to resolve host" warning before the real reason; a path that can't be quoted; a stream that ends mid-query; messages the loop doesn't use (live frames, status) are ignored.
- Mutations: read sudo's text on an `Agent` session; treat the resolve warning as the refusal; keep the task alive after drop; never ping.
- Decisions already made: `Refused` for every sudo refusal, so nothing retries it; the text shown for an unknown reason is sudo's own line.
- Out of scope: when to open or drop a session, and routing by report id (phase 3).

### Phase 3: Scan with sudo in the app

Demo: the phase 1 mock page, press "Scan with sudo", and `/home/ci` appears with its size.
Depends on: phase 2
Scaffold: 5d05772f
Tag: deliver-disk-space-hidden-phase-3
Test cases:

- source: calls route by report id. Status and report prefer the sudo session. A dropped session reads as failed until the next start or clear, and the agent's report comes back. A second sudo scan reuses a live session. Cancel reaches the session that is scanning.
- source: clear, sleep, stop, cancel and a normal start each end a live sudo session or abandon one still connecting (cancel leaves a finished one alone). A sudo start while the agent scans is refused before any connection.
- UI: the button shows only when `sudo` is `available` and `denied` is above 0. A refusal shows its message and keeps the report. "Scan again" on a sudo report uses sudo. A sudo report says "with sudo" beside its scan time.

| Lane | Size | Owns files | Reads | Tests | Model | Status | Branch | Done when |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| a | M | crates/statglass-session/src/source/space.rs, crates/statglass-session/src/source/queries.rs, crates/statglass-session/src/source.rs, crates/statglass-session/src/source/control.rs, crates/statglass-session/src/source/space_tests.rs, crates/statglass-session/src/source/sudo_slot.rs, src-tauri/src/disk_space.rs | contracts, crates/statglass-session/src/sudo_space.rs | crates/statglass-session/src/source/space_tests.rs | opus | merged | deliver/disk-space-hidden-3a | source::space tests pass |
| b | S | packages/core/src/mock/disk-space.ts, packages/core/src/mock/disk-space-hosts.ts, packages/core/src/mock/disk-space-volumes.ts, src/app/hooks/use-disk-space.ts, src/app/routes/dashboard/disk-space/_components/space-view.tsx, src/app/routes/dashboard/disk-space/_components/space-report.tsx, src/app/routes/dashboard/disk-space/_components/space-summary.tsx | contracts, plan/design-system.md | src/app/routes/dashboard/disk-space/sudo-scan.test.tsx | opus | merged | deliver/disk-space-hidden-3b | sudo-scan tests pass |

Scaffold for this phase: `source/space.rs` with the `space_*` methods moved out of `queries.rs` unchanged and `space_start_sudo(volume)` stubbed; the command `disk_space_start_sudo(host, volume)` with its registration and bindings; `diskSpaceStartSudo` in the contracts, the native transport, the mock's host routing and a mock stub that refuses; both test files.

#### Lane a brief

- Goal: a remote source runs a sudo scan beside its agent, sends each disk space call to the right one, and never leaves the root process running after it's no longer wanted.
- Interface: `RemoteSource::space_start_sudo(volume) -> Result<SpaceScanStatus>`; the other `space_*` signatures don't change. The source holds one slot for the sudo session: none, connecting, open or lost, with a generation number.
- Behavior: the phase 3 source cases. Status and report ask the open session first. A report id at or above `SUDO_REPORT_IDS` goes only to the session; lower ids and volumes go only to the agent. Report falls back to the agent's when the session has none or is lost. While connecting, status and report are the agent's.
  A lost session (it closed, or a call to it fails with `Transport`) is dropped at once and remembered with its volume: status is `Failed` for that volume with "The sudo scan's connection to <host's display name> ended, so its report is gone.", and a read of a sudo report is `Refused` with the same text, until the next start or clear.
  `space_start_sudo` refuses with "a scan is already running" when the agent is scanning (asked before any connection) or another sudo start is connecting. It reuses an open session. A session whose first start fails is dropped.
- Entry points: `space_start`, `space_clear`, `space_cancel`, `RemoteSource::sleep`, `Control::stop`. Clear, a normal start, sleep and stop raise the generation and end the session with `SudoSpace::close`, since a query in flight holds its own `Arc`; cancel raises it only while connecting. A start waits for its connection or for its generation to pass, whichever comes first, so an abandoned dial ends at once and doesn't refuse the next start; it then returns `Refused("The scan was cancelled")`. Sleep with a sudo report open leaves it lost, not forgotten.
- Invalid inputs: a volume the root scan refuses; a host id that doesn't match (the existing handshake error); a sudo report id with no session.
- Mutations: route a sudo report id to the agent; keep the session on clear; start the scan after a cancel that came while connecting; forget the lost state after one status read; dial while the agent scans.
- Decisions already made: no lock is held across an await that dials or asks; the desktop command maps errors with `remote_error`; a local host refuses with "Only a Linux host can be scanned with sudo".
- Out of scope: retrying or reopening a lost session; the phone; quiesce and backgrounding.

#### Lane b brief

- Goal: a Linux host's report offers "Scan with sudo" when folders were denied, and the mock reproduces the whole flow.
- Interface: `useSpaceScan()` gains `startSudo(volume)` and `connecting` (true while a sudo start is waiting). `SpaceSummary` takes `onSudo` and `connecting`. The mock's `diskSpaceStartSudo` answers as Rust does.
- Behavior: the phase 3 UI cases. The button sits left of "Scan again", same size and variant, only when `visibility.sudo` is `available` and `denied` is above 0. Its `title` says "Runs StatGlass's agent once as root over SSH. It reads file sizes and changes nothing on the host." While it connects its label is "Connecting…" and both buttons are disabled. "Scan again" on a report whose `sudo` is `used` scans with sudo; the volume list never does. The "Scanned" figure of such a report ends in " · with sudo". Both buttons keep the reader's folder, as "Scan again" does.
  The mock: a sudo scan leaves out nothing, its report ids start at `SUDO_REPORT_IDS`, and its visibility is `{ account: "root", denied: 0, hidden: [], sudo: "used" }`. It is kept beside the ordinary report and shown first; an ordinary start or `endSpaceSession` drops it. This Mac refuses with Rust's text.
- Entry points: `useSpaceScan`, `useRescan`, `HostSpace`, `SpaceReportView`, `SpaceSummary`; in the mock `status`, `find`, `settle`, `endSpaceSession`.
- Invalid inputs: `visibility: null`; a refusal; a second press while connecting.
- Mutations: offer the button with `denied: 0`; use the ordinary start from a sudo report; keep the sudo report after an ordinary scan.
- Decisions already made: no confirmation dialog, no password field, no new color or badge.
- Out of scope: the phone; a sudo choice in the volume list.

After phase 3, inline: `docs-site/src/content/docs/linux-hosts.md`, `plan/PROGRESS.md`, `plans/README.md`.

## Log

- 2026-12-25: the user chose the sudo scan over naming alone, and asked whether rr should clean these folders up. Answered: rr manages only the folder it syncs into, and these were written outside it by a `CARGO_TARGET_DIR` in a worktree's `.rr.yaml`, so no rr change is planned.
- 2026-12-25, plan critique (opus, 8 findings). Applied: sudo text is read only for a `SudoSpace` command; sleep, stop and a silent connection end the root process; a dropped session stays failed until the next start; refusals are `Refused` through `connect()`; `identity::saved` returns typed errors; `nice` and the one-scan rule; denied folders are ranked as they are found and kept apart from vanished ones; the scaffold owns the handover match, command list and native transport; the controller work is split across phases 2 and 3; the root lane gets its own review. Not applied: `review: lane` on the controller lane, because the new `RemoteCommand` variant is `#[serde(skip)]` and a test proves it never reaches a saved host.
- Lane 1/a merged. Accepted: `/nonexistent` never counts as a home; the first passwd line for a uid names it; an unreadable passwd is an empty one; `Accounts::name()` is public. `make rust-linux-check` can't run on this Mac without a Linux C compiler (it fails before reaching this code), so the Linux checks run in Docker.
- Lane 1/b merged. Accepted: with folders denied but none listed, the note gives only the count; the mock's kept report hides the same folders as a new scan.
- Phase 1 gate: `make test-layout` rejects files named `*-regressions`, so lane 1/b's extra tests moved into `disk-space.test.ts` and `hidden-folders.test.tsx`; later briefs name extra test files after what they cover. Docker's disk filled up during the Linux tests, so they run on prod through `rr`, with `target/` inside the synced folder.
- Phase 1 review (opus, 4 findings, all applied). Block: `/root` outranked every account's home, so a real host would have named it instead of the large folder; root's home now ranks after the others. Follow-ups fixed too: a folder that can be listed but not entered is denied (only when none of its entries could be read, since one refused entry can be another user's FUSE mount); a denied volume root has no trailing slash; a test covers the count and the cap of 50 through the walk.

- Phase 1 gate on 447ba2ed: `make check`, `make bindings-check`, `make mobile-rust-check` and `make mobile-check` on the Mac, 2071 Rust tests on prod. One Vitest failure in the first run is the flake under Follow-ups; the whole frontend suite passed on the rerun.
- Lane 2/a merged after its lane review (opus: sound, one follow-up, applied: the process test now starts a scan, checks its report id is in the sudo range, and closes stdin with the walk running). Accepted: the Hello offers only `rows.stable-ids` and `query.v1`; a hang-up exits 0, silence or a protocol error exits 1; any other failure to start sudo prints `statglass-agent: starting sudo: <error>`; two sudo processes could share an id only if one started several scans within seconds of the next one's start.
- Lane 2/b merged. Accepted: a host's Ping gets no Pong, as in source sessions; `ANSWER_WITHIN` moved to `calls.rs`; a wanted password wins over sudo's other lines, otherwise its first line that isn't the resolve warning is shown. `SudoSpace::open` starts its task on the caller's Tokio runtime, so phase 3 opens it on the app's.
- Phase 2 gate on 96b28dc9: all Mac checks (3394 frontend tests, mobile, bindings), 2098 Rust tests on prod. Demo on prod with a stripped test build in a temporary folder, since removed: root read 999,012 items on `/` in 30.8 s with nothing denied, `/home/rr` 52.2 GB, Other 7.2 GB. Killing the client mid-scan ended both root processes within about 0.2 s.
- Phase 2 review (opus: sound, 2 follow-ups, both applied before phase 3's scaffold). A sudo this account can't start would have read as an SSH login failure, so it has its own marker. `SudoSpace::close` ends a session while a query on it waits; phase 3 holds the session in an `Arc`, so dropping the slot alone would not.
- Lane 3/b merged; I added the test it couldn't (the button's `title`, and "Connecting…" on a sudo report). Accepted: `packages/core/src/mock/disk-space-sudo.ts` holds the mock's scan bookkeeping; the mock's `linux` scenario decides who can use sudo; a sudo start that is connecting can't be cancelled from the page; on a remote host "Scan again" reopens the report at its root, as it does on main, so the sudo button does too.
- Lane 3/a merged. Accepted: `source/sudo_slot.rs` holds the slot's state apart from the I/O; a sudo start counts as connecting until its first scan answers; a start asks the agent's status first, so an unreachable agent fails it; a sudo start forgets a lost session even when it is then refused; a cancel that arrives while a reused session's start is still asking the agent doesn't stop that scan, a second one does. The mock now drops the sudo report on a refused ordinary start, as Rust does.
- Final review (opus, 5 findings, all applied). Block: the report wasn't read again after a cancelled or lost scan, so a dead sudo report or an empty page could stay up (a cancelled ordinary rescan had the same fault on main); a first sudo scan that was cancelled or failed left the root process idle, so its session now ends and the slot keeps the status; the fallback to the agent's report had no test. Follow-ups fixed too: a refused Copy path reads the status again, and `_lib/hidden.ts` alone decides what counts as a sudo report.
- Fix review (opus): all five fixed, one regression, applied: a sudo report could come back from the cache when its session was lost within half a minute of the scan, so a report read without a finished scan's id is never taken from the cache. Gate on d5419066: all Mac checks (3412 frontend tests), 2121 Rust tests on prod; the frontend checks ran again after this last change.
- Prod with the final code: the login account's scan reports 58.9 GB in Other and 35 hidden folders, `/home/rr` (owner rr) first. The root scan read 1,013,228 items in 11.1 s with none denied: `/home/rr` 51.7 GB, Other 7.2 GB. A test drove the same session the app uses, with a temporary agent copy, since removed; the installed agent was not changed.

## Follow-ups

- `src/app/hooks/use-remote-hosts.test.tsx`, "refetches recent history once when the selected remote clock steps", failed once in a full run (2 reads instead of 1) while Rust was compiling. It passed 9 runs alone, 6 of them under CPU load. This branch changes nothing it uses except the mock's `disk-space-hidden` scenario list. Cause unknown.
