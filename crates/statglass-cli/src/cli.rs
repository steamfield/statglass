//! The command tree. Every flag and argument carries help, because an agent reads
//! `--help` cold; every subcommand's help states its exit codes and ends with examples,
//! including the `--json` form an agent runs.

use clap::{ArgAction, Args, Parser, Subcommand, ValueEnum};

const ROOT_ABOUT: &str = "Ask StatGlass what happened on this Mac and the user's other machines: \
current readings, history with explicit gaps, detector events and per-app usage.";

pub(crate) const ROOT_LONG: &str =
    "Ask StatGlass what happened on this Mac and the user's other machines: \
current readings, history with explicit gaps, detector events and per-app usage. Answers come \
from the running StatGlass app over a private socket; this tool never reads storage and never \
changes anything. Run statglass with no arguments for the agent guide.

Output: text for agents and pipes, aligned text at a terminal, one JSON object with --json \
(schema: statglass schema <command>). On failure stdout is empty and stderr ends with a Next: \
line, or with one JSON error envelope under --json.

Exit codes: 0 success, 1 bug, 2 fix the input, 4 retry shortly, 5 the data is not available \
(don't retry), 6 ask the user (StatGlass not running or not installed, command-line access \
off, StatGlass could not open its socket, StatGlass older than this tool, or it does not \
support the request), 130 interrupted.";

const ROOT_AFTER: &str = "Start here (agents): statglass hosts, then statglass events --since 3h \
and statglass top --since 1h to find what happened.
Then statglass history '<series>' --since 3h for the trend; quote series arguments.
Run statglass guide for the full guide; add --json for one JSON object.";

const HOST_HELP: &str = "Host display name, host id, or local; case-insensitive. Default: local \
(this Mac). Run statglass hosts for names.";

#[derive(Debug, Parser)]
#[command(
    name = "statglass",
    // The PATH link's name, not the bundled executable's (`statglass-cli`).
    bin_name = "statglass",
    version,
    about = ROOT_ABOUT,
    long_about = ROOT_LONG,
    after_help = ROOT_AFTER,
    disable_help_flag = true
)]
pub struct Cli {
    #[command(subcommand)]
    pub command: Option<Command>,
    #[command(flatten)]
    pub global: Global,
}

#[derive(Debug, Args)]
pub struct Global {
    /// Write one JSON result object to stdout; a failure writes one JSON error envelope as
    /// the last stderr line and leaves stdout empty.
    #[arg(long, global = true)]
    pub json: bool,
    /// Print help: every flag, exit codes and examples.
    #[arg(short = 'h', long, global = true, action = ArgAction::HelpLong)]
    help: Option<bool>,
}

#[derive(Debug, Subcommand)]
pub enum Command {
    /// Print the agent guide, or one topic of it.
    #[command(
        long_about = "Print the agent guide (the same text statglass prints with no arguments), \
or one topic: series (series names and quoting), time (time flags and how times print), errors \
(exit codes, freshness and gaps). Exits 0, or 2 on an unknown topic.",
        after_help = "EXAMPLES
  # The guide
  statglass guide

  # How to write series arguments
  statglass guide series

  # As JSON: {\"guide\": \"...\"}
  statglass guide errors --json"
    )]
    Guide {
        /// series, time or errors. Omit for the whole guide.
        topic: Option<String>,
    },

    /// List every host StatGlass knows, with state and retained history.
    #[command(
        long_about = "List every host StatGlass knows: this Mac first, then remote Macs and Linux \
hosts by name. Each line shows the name, kind, state (local, connected, offline, disabled, \
error), when it was last seen if not now, how far its mirror is synced, and the span of \
history it retains. Offline and disabled hosts are listed and keep their history. Exits 0 \
with the list, 1 on a bug, 4 when StatGlass is busy, 6 when StatGlass is not running, not \
installed, outdated or has command-line access off (ask the user).",
        after_help = "EXAMPLES
  # Every host
  statglass hosts

  # One HostsAnswer object, as an agent would
  statglass hosts --json"
    )]
    Hosts,

    /// Current readings of one host, or every host.
    #[command(
        long_about = "Current readings from the newest frame StatGlass holds for a host, grouped \
by module, with the frame's age. By default every host reports the same headline set: \
cpu.total, mem.used, mem.pressure, gpu.util, thermal.hottest, net.rx and net.tx per interface, \
disk.read and disk.write per device; this Mac adds power.system, battery.charge (with a \
battery) and disk.used and disk.free for the / volume. --detail reports every series the frame \
holds; a remote host serves only its headline series unless a StatGlass window shows it, so \
for more detail there use statglass history '<series>' --since 2m. An offline host shows when \
it was last seen and no readings. With --all, every host is listed, and a host that fails shows \
its error while the command still exits 0. Exits 0 with the readings, 1 on a bug, 2 on bad \
arguments or an unknown host, 4 when StatGlass is busy, 6 when StatGlass is not running, not \
installed, outdated or has command-line access off (ask the user).",
        after_help = "EXAMPLES
  # This Mac now: the headline set
  statglass now

  # Every series this Mac's frame holds (cores, sensors, volumes)
  statglass now --detail

  # A remote host
  statglass now --host m1-linux

  # Every host, as one NowAnswer object
  statglass now --all --json"
    )]
    Now {
        #[arg(long, value_name = "HOST", help = HOST_HELP)]
        host: Option<String>,
        /// Every host, offline and disabled ones included.
        #[arg(long, conflicts_with = "host")]
        all: bool,
        /// Every series the frame holds instead of the headline set. Remote hosts still
        /// report only what they serve while no StatGlass window shows them.
        #[arg(long)]
        detail: bool,
    },

    /// The metric catalog, and the series one host has.
    #[command(
        long_about = "The metric catalog: each metric's id, label keys, unit, kind, sample period \
and whether it keeps history beyond the last hour, grouped by module. With --host, only the \
metrics that host has stored, each with its series (up to 6 in text; --json has every one), which \
are the names statglass history takes. Exits 0 with the \
catalog, 1 on a bug, 2 on bad arguments, an unknown module or an unknown host, 4 when StatGlass \
is busy, 5 when the host's history is not available, 6 when StatGlass is not running, not \
installed, outdated or has command-line access off (ask the user).",
        after_help = "EXAMPLES
  # The whole catalog
  statglass metrics

  # The disk series m1-linux has
  statglass metrics --host m1-linux --module disk

  # One MetricsAnswer object
  statglass metrics --module cpu --json"
    )]
    Metrics {
        #[arg(long, value_name = "HOST", help = HOST_HELP)]
        host: Option<String>,
        /// One module: cpu, gpu, memory, power, sensors, network, disk, battery, containers.
        #[arg(long, value_name = "MODULE")]
        module: Option<String>,
    },

    /// Summary, gaps and optional points for series over a time range.
    #[command(
        long_about = HISTORY_LONG,
        after_help = "EXAMPLES
  # CPU on this Mac over the last 3 hours
  statglass history cpu.total --since 3h

  # Every core this afternoon, with 12 points each
  statglass history cpu.load --from 13:00 --to 16:00 --points 12

  # Root volume use over a week, listing every gap
  statglass history 'disk.used{vol=/}' --host m1-linux --since 7d --all-gaps

  # Copy the series from statglass metrics --host m1-linux and single-quote it.
  # Use the stored name and kind (kind=docker or kind=podman).
  statglass history 'cgroup.cpu{kind=docker,name=postgres}' --host m1-linux --since 1d

  # One HistoryAnswer object (60 points per series by default)
  statglass history cpu.total mem.used --since 2h --json"
    )]
    History {
        /// Series in catalog form: cpu.total, 'cpu.load{core=3}'. A bare labelled metric
        /// (cpu.load) selects every series of it. Single-quote anything with braces.
        #[arg(required = true, value_name = "SERIES")]
        series: Vec<String>,
        #[arg(long, value_name = "HOST", help = HOST_HELP)]
        host: Option<String>,
        #[command(flatten)]
        range: RangeArgs,
        /// Downsampled points per series, 0 to 1000. Text output shows none unless given;
        /// --json defaults to 60. A slot with nothing measured has no point; text prints it
        /// as no data, and --json gives the slot width as point_slot_s.
        #[arg(long, value_name = "N", value_parser = clap::value_parser!(u32).range(0..=1000))]
        points: Option<u32>,
        /// Print every gap. Text output otherwise prints the 5 longest and one line
        /// summing up the rest; --json always has every gap.
        #[arg(long)]
        all_gaps: bool,
    },

    /// Detector and alert events over a time range, with the processes involved.
    #[command(
        long_about = "Detector and alert events over a time range in time order: fans ramping, \
thermal state changes, sustained heavy processes, power spikes and user alerts, each with the \
processes held responsible. Events are mirrored, so offline hosts have them too. Run this before \
history when asking what caused something. --summary counts readable events by kind, process and day. \
Unreadable rows are counted separately. Both views keep the requested range even before \
retained metric history (range.retained_from). Text lists the first five known host-wide \
gaps and counts the rest. Use --json for all gaps. Older replies without gaps leave coverage \
unknown. Remote events and gaps sync with minute buckets and can lag behind current readings. \
An empty result cannot establish full coverage. Check the relevant series with statglass \
history over the same range. Exits 0 even with no events, 1 on a bug, 2 on bad arguments, an unknown \
host or a bad range, 4 when StatGlass is busy, 5 when the host is disabled or history is not \
available, 6 when StatGlass is not running, not installed, outdated or has command-line access \
off (ask the user).",
        after_help = "EXAMPLES
  # Events on this Mac today since 9am
  statglass events --from 09:00

  # Thermal events on m1-linux over two days
  statglass events --host m1-linux --kind thermal_state --since 2d

  # How often each kind happened this week, and because of what
  statglass events --since 7d --summary

  # One EventsAnswer object
  statglass events --since 3h --json"
    )]
    Events {
        #[arg(long, value_name = "HOST", help = HOST_HELP)]
        host: Option<String>,
        #[command(flatten)]
        range: RangeArgs,
        /// One event kind: fans_ramped, thermal_state, sustained_process, power_spike, alert.
        #[arg(long, value_name = "KIND")]
        kind: Option<String>,
        /// Count the events instead of listing them: per kind, the processes named most
        /// often and the count per day. With --json, one EventsSummary object.
        #[arg(long)]
        summary: bool,
    },

    /// Apps and processes that used the most CPU, memory or energy over a range.
    #[command(
        long_about = "The apps that used the most over a time range, by value descending, each \
with its share of the host's total and its top processes. CPU is the average percent of one \
core over the range; memory is the peak footprint, where an app's peak is its processes' largest \
total at one moment, so it can be below the sum of their own peaks. This Mac answers from the last hour \
at full detail and from 30 days of durable usage beyond it. A remote host is asked live, so it \
must be connected; remote hosts serve at most 10 apps, and a larger --limit is reduced and \
says so. Exits 0 with the apps, 1 on a bug, 2 on bad arguments, an unknown host or a bad \
range, 4 when StatGlass or the host is busy, 5 when the host is offline or too old to answer \
(use statglass events or statglass history instead; don't retry), 6 when StatGlass is not \
running, not installed, outdated or has command-line access off (ask the user).",
        after_help = "EXAMPLES
  # What used the most CPU on this Mac in the last hour
  statglass top

  # Memory on m1-linux since 13:00, 5 apps
  statglass top --host m1-linux --by memory --from 13:00 --limit 5

  # One TopAnswer object
  statglass top --by energy --since 1d --json"
    )]
    Top {
        #[arg(long, value_name = "HOST", help = HOST_HELP)]
        host: Option<String>,
        #[command(flatten)]
        range: RangeArgs,
        /// What to rank by.
        #[arg(long, value_enum, default_value_t = By::Cpu)]
        by: By,
        /// How many apps, 1 to 100.
        #[arg(long, value_name = "N", default_value_t = 10,
              value_parser = clap::value_parser!(u32).range(1..=100))]
        limit: u32,
    },

    /// Check why statglass can or cannot reach StatGlass.
    #[command(
        long_about = "Report this tool's version, the StatGlass bundle id and data directory it \
resolved, the query socket and whether it exists, whether StatGlass is running, whether \
command-line access is on, this Mac's timezone, and, when StatGlass answers, its version, api \
and host count. Problems are reported with the step to fix each, not raised. Exits 0 with the \
findings, even when StatGlass is unreachable, or 1 when the check itself hits a bug.",
        after_help = "EXAMPLES
  # Why doesn't statglass work?
  statglass doctor

  # The same findings as one JSON object
  statglass doctor --json"
    )]
    Doctor,

    /// Print the JSON Schema of a --json result, or list them.
    #[command(
        long_about = "With no name, list every published JSON Schema: one per --json result, \
the error envelope and the socket request. With a name, print that schema. Exits 0, or 2 on an \
unknown name.",
        after_help = "EXAMPLES
  # What schemas exist
  statglass schema

  # The shape of statglass history --json
  statglass schema history

  # The error envelope on the last stderr line
  statglass schema error

  # The list as one JSON object
  statglass schema --json"
    )]
    Schema {
        /// A schema name from the list (hosts, now, history, error, ...).
        name: Option<String>,
    },

    /// Install the bundled agent skill.
    #[command(
        long_about = "Manage the bundled agent skill, which tells coding agents when and how to \
use statglass. Exits 2 without a subcommand; see statglass skill install --help.",
        after_help = "EXAMPLES
  # Install for every project of this user
  statglass skill install"
    )]
    Skill {
        #[command(subcommand)]
        action: SkillAction,
    },
}

const HISTORY_LONG: &str = "For each series over a time range: min, span-weighted mean, max with \
the bucket it fell in, last value, the share of the range that was measured, and every gap with \
its reason (sleep, host offline, not synced, no data recorded, ...). A gap is unknown data, \
never zero. Text prints the 5 longest gaps and one line summing up the rest (--all-gaps prints \
them all; --json has them all). The summary covers every stored bucket in the range, so it does \
not change with --points. StatGlass automatically selects 10 s (s10), 1 min (m1) or 15 min (m15) \
buckets based on the range and available coverage. Check tier and bucket_s in --json. \
The peak falls in the max_bucket_s seconds starting at max_at. Means over 15-minute \
buckets are approximate. For partial overlap, history moves range.from to range.retained_from \
when the start differs by more than one bucket. A wholly earlier range keeps its dates and \
reports before_retention. Exits 0 with the history, 1 on a bug, 2 on bad \
arguments, an unknown host or series (quote series with braces; a label value the host never \
stored is unknown, with the closest stored series suggested) or a bad range, 4 when \
StatGlass is busy, 5 when the host is disabled or history is not available, 6 when StatGlass \
is not running, not installed, outdated or has command-line access off (ask the user).";

#[derive(Debug, Subcommand)]
pub enum SkillAction {
    /// Write the skill to ~/.claude/skills/statglass/ or ./.claude/skills/statglass/.
    #[command(
        long_about = "Write the bundled skill (SKILL.md and reference/statglass.md) to \
~/.claude/skills/statglass/ (--user, the default) or ./.claude/skills/statglass/ (--project). \
Identical files are left alone and changed ones replaced; each path is reported as created, \
updated or unchanged. Exits 0 when written, 1 when a file cannot be written.",
        after_help = "EXAMPLES
  # For every project of this user
  statglass skill install

  # For this repository only
  statglass skill install --project

  # Report each file as JSON
  statglass skill install --json"
    )]
    Install {
        /// Install under ~/.claude/skills/statglass/ (the default).
        #[arg(long, conflicts_with = "project")]
        user: bool,
        /// Install under ./.claude/skills/statglass/ in the current directory.
        #[arg(long)]
        project: bool,
    },
}

/// `--since`, or `--from`/`--to`.
#[derive(Debug, Args)]
pub struct RangeArgs {
    /// How far back from now: 90s, 15m, 2h, 3d. Default 1h. Not combined with --from/--to.
    #[arg(long, value_name = "DURATION", conflicts_with_all = ["from", "to"])]
    pub since: Option<String>,
    /// Start: a date and time in this Mac's timezone (2026-11-03 15:00, or 2026-11-03 for
    /// midnight), a time today (15:00), a duration ago (3h), or RFC 3339 with an offset.
    #[arg(long, value_name = "TIME")]
    pub from: Option<String>,
    /// End, in the same forms as --from. Default now; with --to alone the range is the
    /// hour before it.
    #[arg(long, value_name = "TIME")]
    pub to: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, ValueEnum)]
pub enum By {
    Cpu,
    Memory,
    Energy,
}
