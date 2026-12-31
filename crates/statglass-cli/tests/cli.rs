//! The real binary against a fake query socket: every exit path, the stdout/stderr
//! contract, `--json` decoding and the agent text shapes.
// Test helpers outside #[test] functions are not covered by clippy.toml's test allowance.
#![allow(clippy::unwrap_used)]

mod support;

use statglass_query::{
    Answer, ErrorDetails, ErrorTag, EventDto, EventsAnswer, Freshness, GapDto, HistoryAnswer,
    HostDto, HostKind, HostRef, HostState, HostsAnswer, MetricDto, MetricsAnswer, NowAnswer,
    NowHost, Op, QueryError, Range, Reading, SeriesHistory, Summary, TopAnswer, TopApp, UsageBy,
    time::rfc3339_local,
};
use support::{Fake, Reply, err, ok, run_with};

/// `HH:MM` today as RFC 3339 in this Mac's offset, as the app would write it.
fn today(hhmm: &str) -> String {
    let now_s = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs() as i64;
    let now = rfc3339_local(now_s * 1000);
    format!("{}T{hhmm}:00{}", &now[..10], &now[19..])
}

fn host_ref(name: &str) -> HostRef {
    HostRef {
        id: format!("id-{name}"),
        name: name.into(),
    }
}

fn range() -> Range {
    Range {
        from: today("13:00"),
        to: today("16:00"),
        retained_from: None,
    }
}

fn hosts_answer() -> HostsAnswer {
    HostsAnswer {
        hosts: vec![
            HostDto {
                id: "local".into(),
                name: "studio".into(),
                kind: HostKind::ThisMac,
                state: HostState::Local,
                last_seen: None,
                sync: None,
                synced_through: None,
                retained_from: Some(today("01:00")),
                retained_to: Some(today("16:00")),
                os_version: None,
                model: None,
                chip: None,
            },
            HostDto {
                id: "id-m1".into(),
                name: "m1-linux".into(),
                kind: HostKind::Linux,
                state: HostState::Offline,
                last_seen: Some(today("09:12")),
                sync: None,
                synced_through: Some(today("09:12")),
                retained_from: Some(today("02:00")),
                retained_to: Some(today("09:12")),
                os_version: None,
                model: None,
                chip: None,
            },
        ],
    }
}

fn history_answer() -> HistoryAnswer {
    HistoryAnswer {
        host: host_ref("m1-linux"),
        freshness: Some(Freshness {
            state: HostState::Connected,
            last_seen: None,
            synced_through: Some(today("16:00")),
        }),
        range: range(),
        tier: "m1".into(),
        bucket_s: 60,
        point_slot_s: None,
        series: vec![SeriesHistory {
            key: "cpu.total".into(),
            unit: "percent".into(),
            summary: Summary {
                min: Some(2.1),
                max: Some(97.0),
                max_at: Some(today("15:12")),
                max_bucket_s: Some(60),
                mean: Some(18.4),
                mean_approximate: true,
                last: Some(6.3),
                last_at: Some(today("16:00")),
                measured_fraction: 0.98,
            },
            points: Vec::new(),
        }],
        gaps: vec![GapDto {
            from: today("14:31"),
            to: Some(today("14:37")),
            reason: "source_offline".into(),
            module: None,
        }],
    }
}

fn now_answer() -> NowAnswer {
    NowAnswer {
        hosts: vec![NowHost {
            host: host_ref("studio"),
            freshness: None,
            frame_at: Some(today("15:59")),
            age_ms: Some(800),
            readings: vec![Reading {
                series: "cpu.total".into(),
                value: 12.5,
                unit: "percent".into(),
                module: "cpu".into(),
            }],
            error: None,
        }],
    }
}

fn metrics_answer() -> MetricsAnswer {
    MetricsAnswer {
        host: None,
        metrics: vec![MetricDto {
            id: "cpu.load".into(),
            unit: "percent".into(),
            kind: "mean".into(),
            labels: vec!["core".into()],
            module: "cpu".into(),
            persisted: true,
            period_s: 1,
            max_cardinality: Some(64),
        }],
        series: None,
    }
}

fn events_answer() -> EventsAnswer {
    EventsAnswer {
        host: host_ref("studio"),
        freshness: None,
        range: range(),
        gaps: None,
        events: vec![EventDto {
            at: today("15:12"),
            started: None,
            kind: "thermal_state".into(),
            detail: serde_json::json!({ "state": "serious" }),
            processes: vec![statglass_query::EventProcess {
                name: "clang".into(),
                pid: None,
                value: None,
                unit: None,
            }],
        }],
        unreadable: 2,
    }
}

fn top_answer() -> TopAnswer {
    TopAnswer {
        host: host_ref("studio"),
        freshness: None,
        range: range(),
        by: UsageBy::Cpu,
        limit: 10,
        limit_reduced: false,
        apps: vec![TopApp {
            name: "Xcode".into(),
            value: 212.0,
            unit: "percent".into(),
            share: Some(0.41),
            processes: Vec::new(),
        }],
    }
}

fn assert_failure(run: &support::Run, code: i32, tag: ErrorTag) -> statglass_query::CliError {
    assert_eq!(run.code, code, "stderr: {}", run.stderr);
    assert!(run.stdout.is_empty(), "stdout on failure: {}", run.stdout);
    let env = run.envelope();
    assert_eq!(env.error.tag, tag);
    assert_eq!(env.error.retryable, tag == ErrorTag::Busy);
    assert!(env.error.next.is_some());
    env.error
}

#[test]
fn root_prints_the_guide() {
    let run = run_with(&[], |_| {});
    assert_eq!(run.code, 0);
    assert!(
        run.stdout.starts_with("statglass asks StatGlass"),
        "{}",
        run.stdout
    );
    assert!(run.stdout.contains("Rules:"));
    let run = run_with(&["--json"], |_| {});
    let v: serde_json::Value = run.json();
    assert!(v["guide"].as_str().unwrap().contains("The loop:"));
    let run = run_with(&["--help"], |_| {});
    assert_eq!(run.code, 0);
    assert!(run.stdout.contains("Start here (agents):"));
    assert!(run.stdout.contains("Usage: statglass "), "{}", run.stdout);
}

#[test]
fn every_subcommand_help_has_exits_and_examples() {
    let commands: [&[&str]; 11] = [
        &["guide"],
        &["hosts"],
        &["now"],
        &["metrics"],
        &["history"],
        &["events"],
        &["top"],
        &["doctor"],
        &["schema"],
        &["skill"],
        &["skill", "install"],
    ];
    for cmd in commands {
        let mut args = cmd.to_vec();
        args.push("--help");
        let run = run_with(&args, |_| {});
        assert_eq!(run.code, 0, "{cmd:?}");
        assert!(run.stdout.contains("EXAMPLES"), "{cmd:?}: {}", run.stdout);
        assert!(run.stdout.contains("Exits "), "{cmd:?}: {}", run.stdout);
        if cmd != ["skill"] {
            assert!(
                run.stdout.contains("--json\n"),
                "{cmd:?} has no --json example"
            );
        }
    }
}

#[test]
fn typo_is_usage_with_suggestions_in_text_and_json() {
    let run = run_with(&["hostz"], |_| {});
    assert_eq!(run.code, 2);
    assert!(run.stdout.is_empty());
    assert!(
        run.stderr.contains("  Did you mean: hosts?\n"),
        "{}",
        run.stderr
    );
    assert!(
        run.stderr
            .lines()
            .last()
            .unwrap()
            .starts_with("  Next: run statglass --help")
    );
    let run = run_with(&["hostz", "--json"], |_| {});
    let e = assert_failure(&run, 2, ErrorTag::Usage);
    assert_eq!(e.details.unwrap().suggestions, vec!["hosts"]);
}

#[test]
fn every_query_answer_decodes_from_json_stdout() {
    let fake = Fake::serving(ok(Answer::Hosts(hosts_answer())));
    let run = fake.run(&["hosts", "--json"]);
    assert_eq!(run.code, 0, "{}", run.stderr);
    assert_eq!(run.json::<HostsAnswer>(), hosts_answer());
    assert_eq!(fake.request().op, Op::Hosts);

    let fake = Fake::serving(ok(Answer::Now(now_answer())));
    assert_eq!(
        fake.run(&["now", "--json"]).json::<NowAnswer>(),
        now_answer()
    );
    let fake = Fake::serving(ok(Answer::Metrics(metrics_answer())));
    assert_eq!(
        fake.run(&["metrics", "--json"]).json::<MetricsAnswer>(),
        metrics_answer()
    );
    let fake = Fake::serving(ok(Answer::Events(events_answer())));
    assert_eq!(
        fake.run(&["events", "--json"]).json::<EventsAnswer>(),
        events_answer()
    );
    let fake = Fake::serving(ok(Answer::Top(top_answer())));
    let run = fake.run(&["top", "--by", "memory", "--limit", "5", "--json"]);
    assert_eq!(run.json::<TopAnswer>(), top_answer());
    match fake.request().op {
        Op::Top { by, limit, .. } => assert_eq!((by, limit), (UsageBy::Memory, 5)),
        other => panic!("{other:?}"),
    }

    let fake = Fake::serving(ok(Answer::History(history_answer())));
    let run = fake.run(&["history", "cpu.total", "--json"]);
    assert_eq!(run.json::<HistoryAnswer>(), history_answer());
    match fake.request().op {
        Op::History {
            series,
            points,
            from_ms,
            to_ms,
            host,
        } => {
            assert_eq!(series, vec!["cpu.total"]);
            assert_eq!(points, Some(60));
            assert_eq!(to_ms - from_ms, 3_600_000);
            assert_eq!(host, None);
        }
        other => panic!("{other:?}"),
    }
}

#[test]
fn history_agent_text_matches_the_rfc_shape() {
    let fake = Fake::serving(ok(Answer::History(history_answer())));
    let run = fake.run(&[
        "history",
        "cpu.total",
        "--host",
        "m1-linux",
        "--from",
        "13:00",
        "--to",
        "16:00",
    ]);
    assert_eq!(run.code, 0, "{}", run.stderr);
    assert_eq!(
        run.stdout,
        "cpu.total on m1-linux, 13:00 to 16:00 (1 min buckets, 98% measured)\n\
         min 2.1%  mean 18.4%  max 97.0% in the minute from 15:12  last 6.3% at 16:00  (mean approximate)\n\
         gap 14:31 to 14:37: host offline\n"
    );
    assert!(!run.stdout.contains('\x1b'));
    match fake.request().op {
        Op::History { points, host, .. } => {
            assert_eq!(points, Some(0), "text asks for no points by default");
            assert_eq!(host.as_deref(), Some("m1-linux"));
        }
        other => panic!("{other:?}"),
    }
}

#[test]
fn other_agent_text_shapes() {
    let fake = Fake::serving(ok(Answer::Hosts(hosts_answer())));
    let out = fake.run(&["hosts"]).stdout;
    assert!(
        out.contains("studio  this Mac  local  history 01:00 to 16:00\n"),
        "{out}"
    );
    assert!(
        out.contains("m1-linux  Linux  offline  last seen 09:12, synced through 09:12"),
        "{out}"
    );

    let fake = Fake::serving(ok(Answer::Events(events_answer())));
    let out = fake.run(&["events"]).stdout;
    assert!(
        out.contains("15:12 thermal_state state=serious; processes: clang\n"),
        "{out}"
    );
    assert!(
        out.contains("2 events from a newer StatGlass could not be read"),
        "{out}"
    );

    let fake = Fake::serving(ok(Answer::Top(top_answer())));
    let out = fake.run(&["top"]).stdout;
    assert!(
        out.contains("top 1 apps by average CPU on studio, 13:00 to 16:00\n"),
        "{out}"
    );
    assert!(out.contains("Xcode  212.0%  41% of host\n"), "{out}");
    let mut memory = top_answer();
    memory.by = UsageBy::Memory;
    let fake = Fake::serving(ok(Answer::Top(memory)));
    let out = fake.run(&["top", "--by", "memory"]).stdout;
    assert!(
        out.starts_with("top 1 apps by peak memory on studio"),
        "{out}"
    );

    let fake = Fake::serving(ok(Answer::Now(now_answer())));
    let out = fake.run(&["now"]).stdout;
    assert!(
        out.starts_with("studio at 15:59:00 (0.8s old)\ncpu\n  cpu.total  12.5%\n"),
        "{out}"
    );
}

#[test]
fn a_range_reaching_past_today_dates_every_time() {
    // The week before today: a bare 15:12 next to dated times would read as an earlier day.
    let week_ago = rfc3339_local(
        (std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_millis() as i64)
            - 7 * 86_400_000,
    );
    let mut answer = events_answer();
    answer.range.from = week_ago;
    let fake = Fake::serving(ok(Answer::Events(answer)));
    let out = fake.run(&["events", "--since", "7d"]).stdout;
    let event = out.lines().nth(1).unwrap_or_default();
    assert!(
        event.contains(" 15:12 thermal_state") && !event.starts_with("15:12"),
        "{out}"
    );
}

#[test]
fn metrics_for_a_host_lists_only_stored_metrics_with_capped_series() {
    let mut answer = metrics_answer();
    answer.host = Some(host_ref("m1-linux"));
    answer.metrics.push(MetricDto {
        id: "battery.charge".into(),
        unit: "percent".into(),
        kind: "gauge".into(),
        labels: Vec::new(),
        module: "battery".into(),
        persisted: true,
        period_s: 10,
        max_cardinality: None,
    });
    answer.series = Some((0..9).map(|c| format!("cpu.load{{core={c}}}")).collect());
    let fake = Fake::serving(ok(Answer::Metrics(answer)));
    let out = fake.run(&["metrics", "--host", "m1-linux"]).stdout;
    assert!(
        out.starts_with("9 series of 1 metrics stored on m1-linux\ncpu\n  cpu.load{core}"),
        "{out}"
    );
    assert!(out.contains("    cpu.load{core=5}\n"), "{out}");
    assert!(!out.contains("cpu.load{core=6}"), "{out}");
    assert!(
        out.contains("    and 3 more (--json lists every one)\n"),
        "{out}"
    );
    assert!(!out.contains("battery.charge"), "{out}");
    assert!(
        out.ends_with("1 catalog metrics have no stored series on m1-linux; statglass metrics lists the catalog\n"),
        "{out}"
    );
}

#[test]
fn a_gap_within_one_minute_prints_seconds() {
    let mut answer = history_answer();
    answer.gaps[0].from = today("14:31")
        .replace(":00-", ":05-")
        .replace(":00+", ":05+");
    answer.gaps[0].to = Some(
        today("14:31")
            .replace(":00-", ":40-")
            .replace(":00+", ":40+"),
    );
    let fake = Fake::serving(ok(Answer::History(answer)));
    let out = fake.run(&["history", "cpu.total"]).stdout;
    assert!(
        out.contains("gap 14:31:05 to 14:31:40: host offline\n"),
        "{out}"
    );
}

#[test]
fn empty_point_slots_print_as_no_data() {
    // 13:00 to 16:00 in 30-minute slots: 13:00 and 13:30 empty, 14:00, 14:30 empty,
    // 15:00, then 15:30 empty to the end.
    let point = |hhmm: &str| statglass_query::PointDto {
        t: today(hhmm),
        min: 1.0,
        max: 3.0,
        avg: 2.0,
    };
    let mut answer = history_answer();
    answer.point_slot_s = Some(1_800);
    answer.series[0].points = vec![point("14:00"), point("15:00")];
    let fake = Fake::serving(ok(Answer::History(answer)));
    let out = fake.run(&["history", "cpu.total", "--points", "6"]).stdout;
    let rows: Vec<&str> = out.lines().skip(2).take(5).collect();
    assert_eq!(
        rows,
        [
            "  13:00  no data (2 points)",
            "  14:00  avg 2.0%  min 1.0%  max 3.0%",
            "  14:30  no data",
            "  15:00  avg 2.0%  min 1.0%  max 3.0%",
            "  15:30  no data",
        ],
        "{out}"
    );
}

fn fans_event(at: String, processes: &[&str]) -> statglass_query::EventDto {
    statglass_query::EventDto {
        at,
        started: None,
        kind: "fans_ramped".into(),
        detail: serde_json::json!({ "to_rpm": 2400 }),
        processes: processes
            .iter()
            .map(|n| statglass_query::EventProcess {
                name: (*n).into(),
                pid: None,
                value: None,
                unit: None,
            })
            .collect(),
    }
}

#[test]
fn events_summary_counts_kinds_processes_and_days() {
    let mut answer = events_answer();
    answer
        .events
        .push(fans_event(today("14:00"), &["node", "Chrome"]));
    answer.events.push(fans_event(today("15:00"), &["node"]));
    let fake = Fake::serving(ok(Answer::Events(answer.clone())));
    let run = fake.run(&["events", "--summary"]);
    assert_eq!(run.code, 0, "{}", run.stderr);
    let day = &today("00:00")[..10];
    let lines: Vec<&str> = run.stdout.lines().collect();
    assert_eq!(
        lines[0], "3 events on studio, 13:00 to 16:00",
        "{}",
        run.stdout
    );
    assert_eq!(lines[1], "fans_ramped 2, 14:00 to 15:00");
    assert_eq!(lines[2], "  processes: node 2, Chrome 1");
    assert!(
        lines[3].starts_with("  per day: ") && lines[3].ends_with(" 2"),
        "{}",
        lines[3]
    );
    assert_eq!(lines[4], "thermal_state 1, 15:12 to 15:12");
    assert_eq!(
        lines.last().copied(),
        Some("2 events from a newer StatGlass could not be read and are not counted")
    );

    // --json is one EventsSummary, the shape statglass schema events-summary describes.
    let fake = Fake::serving(ok(Answer::Events(answer)));
    let s: statglass_query::EventsSummary = fake.run(&["events", "--summary", "--json"]).json();
    assert_eq!((s.total, s.unreadable), (3, 2));
    assert_eq!(s.kinds[0].kind, "fans_ramped");
    assert_eq!(s.kinds[0].days[0].day, day);
    let schema = run_with(&["schema", "events-summary"], |_| {});
    let v: serde_json::Value = serde_json::from_str(&schema.stdout).unwrap();
    assert_eq!(v["title"], "EventsSummary");
}

#[test]
fn a_local_date_and_time_is_sent_as_that_instant() {
    let fake = Fake::serving(ok(Answer::Events(events_answer())));
    let run = fake.run(&[
        "events",
        "--from",
        "2026-11-02 07:15",
        "--to",
        "2026-11-02T08:00",
    ]);
    assert_eq!(run.code, 0, "{}", run.stderr);
    let expect = |arg: &str| statglass_query::time::parse_instant(arg, 0).unwrap();
    match fake.request().op {
        Op::Events { from_ms, to_ms, .. } => {
            assert_eq!(from_ms, expect("2026-11-02 07:15"));
            assert_eq!(to_ms, from_ms + 45 * 60_000);
        }
        other => panic!("{other:?}"),
    }

    let fake = Fake::empty();
    let run = fake.run(&["events", "--from", "11/02 07:15", "--json"]);
    let e = assert_failure(&run, 2, ErrorTag::BadRange);
    assert!(e.next.unwrap().contains("2026-11-03 15:00"));
}

#[test]
fn an_empty_history_says_no_data_and_a_typo_points_at_stored_series() {
    let mut answer = history_answer();
    answer.series.clear();
    let fake = Fake::serving(ok(Answer::History(answer)));
    let out = fake.run(&["history", "gpu.util"]).stdout;
    assert!(
        out.starts_with("no data for these series on m1-linux, 13:00 to 16:00\n"),
        "{out}"
    );

    let error = QueryError::new(ErrorTag::UnknownMetric).with_details(ErrorDetails {
        series: Some("disk.read{dev=disk9}".into()),
        suggestions: vec!["disk.read{dev=disk0}".into()],
        ..ErrorDetails::default()
    });
    let fake = Fake::serving(err(error));
    let run = fake.run(&["history", "disk.read{dev=disk9}"]);
    assert_eq!(run.code, 2);
    assert!(
        run.stderr.contains("Did you mean: disk.read{dev=disk0}?"),
        "{}",
        run.stderr
    );
    assert!(
        run.stderr.contains("statglass metrics --host <host>"),
        "{}",
        run.stderr
    );
}

#[test]
fn history_over_several_days_dates_its_gaps() {
    let mut answer = history_answer();
    answer.range.from = statglass_query::time::rfc3339_local(
        statglass_query::time::parse_instant(&today("13:00"), 0).unwrap() - 2 * 86_400_000,
    );
    let fake = Fake::serving(ok(Answer::History(answer)));
    let out = fake.run(&["history", "cpu.total", "--since", "3d"]).stdout;
    let gap = out
        .lines()
        .find(|l| l.starts_with("gap "))
        .unwrap_or_default();
    assert!(
        !gap.starts_with("gap 14:31"),
        "a gap today is dated too: {out}"
    );
    assert!(gap.ends_with(" 14:37: host offline"), "{out}");
}

#[test]
fn unknown_host_from_the_app_is_exit_2_with_details() {
    let error = QueryError::new(ErrorTag::UnknownHost).with_details(ErrorDetails {
        host: Some("m1-linx".into()),
        suggestions: vec!["m1-linux".into()],
        ..ErrorDetails::default()
    });
    let fake = Fake::serving(err(error.clone()));
    let run = fake.run(&["now", "--host", "m1-linx"]);
    assert_eq!(run.code, 2);
    assert!(run.stdout.is_empty());
    assert!(run.stderr.contains("  Host: m1-linx\n"), "{}", run.stderr);
    assert!(run.stderr.contains("  Did you mean: m1-linux?\n"));
    assert!(
        run.stderr
            .ends_with("  Next: run statglass hosts to see host names\n")
    );

    let fake = Fake::serving(err(error));
    let e = assert_failure(
        &fake.run(&["now", "--host", "m1-linx", "--json"]),
        2,
        ErrorTag::UnknownHost,
    );
    assert_eq!(e.details.unwrap().suggestions, vec!["m1-linux"]);
}

#[test]
fn busy_is_exit_4_and_retryable() {
    let fake = Fake::serving(err(QueryError::new(ErrorTag::Busy)));
    assert_failure(&fake.run(&["hosts", "--json"]), 4, ErrorTag::Busy);
}

#[test]
fn app_states_without_a_query_socket_are_exit_6() {
    let fake = Fake::empty();
    assert_failure(&fake.run(&["hosts", "--json"]), 6, ErrorTag::AppNotRunning);
    let run = fake.run(&["hosts"]);
    assert!(run.stderr.contains("open -a StatGlass"), "{}", run.stderr);

    let fake = Fake::control_only();
    assert_failure(&fake.run(&["hosts", "--json"]), 6, ErrorTag::AccessDisabled);

    let missing = run_with(&["hosts", "--json"], |c| {
        c.env("STATGLASS_APP_DATA", "/nonexistent/statglass-test");
    });
    assert_failure(&missing, 6, ErrorTag::AppNotInstalled);
}

#[test]
fn garbage_frame_is_a_defect() {
    let fake = Fake::serving(Reply::Garbage);
    assert_failure(&fake.run(&["hosts", "--json"]), 1, ErrorTag::Defect);
}

#[test]
fn client_side_input_errors_never_connect() {
    let fake = Fake::empty();
    assert_failure(
        &fake.run(&["history", "cpu.total", "--since", "2w", "--json"]),
        2,
        ErrorTag::BadRange,
    );
    let e = assert_failure(
        &fake.run(&["history", "cgroup.cpukind=container", "--json"]),
        2,
        ErrorTag::UnknownMetric,
    );
    assert!(e.details.unwrap().hint.unwrap().contains("single-quote"));
    let next = e.next.unwrap();
    assert!(
        next.contains("'cgroup.cpu{kind=docker,name=postgres}'"),
        "{next}"
    );
    assert_failure(
        &fake.run(&["history", "cpu.total", "--points", "5000", "--json"]),
        2,
        ErrorTag::Usage,
    );
    assert_failure(
        &fake.run(&["metrics", "--module", "dsk", "--json"]),
        2,
        ErrorTag::Usage,
    );
}

#[test]
fn doctor_reports_problems_with_exit_0() {
    let fake = Fake::control_only();
    let run = fake.run(&["doctor", "--json"]);
    assert_eq!(run.code, 0, "{}", run.stderr);
    let report: statglass_query::DoctorReport = run.json();
    assert_eq!(report.access, statglass_query::AccessState::Off);
    assert!(report.app_running);
    assert_eq!(report.problems[0].tag, ErrorTag::AccessDisabled);
    assert!(
        report.problems[0]
            .next
            .as_deref()
            .unwrap()
            .contains("Allow command-line access")
    );
    let run = fake.run(&["doctor"]);
    assert!(
        run.stdout.contains("problem AccessDisabled"),
        "{}",
        run.stdout
    );

    let fake = Fake::serving(Reply::Garbage);
    let run = fake.run(&["doctor", "--json"]);
    assert_failure(&run, 1, ErrorTag::Defect);
}

#[test]
fn doctor_reports_access_on_when_the_app_could_not_bind() {
    let fake = Fake::control_only();
    let cli = fake.app_data().join("cli");
    std::fs::remove_file(cli.join("access-disabled")).unwrap();
    std::fs::write(cli.join("bind-failed"), "socket already serving").unwrap();
    let run = fake.run(&["doctor", "--json"]);
    assert_eq!(run.code, 0, "{}", run.stderr);
    let report: statglass_query::DoctorReport = run.json();
    assert_eq!(report.problems[0].tag, ErrorTag::AccessUnavailable);
    assert_eq!(report.access, statglass_query::AccessState::On);
}

#[test]
fn doctor_reports_an_unsafe_socket_as_a_problem() {
    use std::os::unix::fs::PermissionsExt;
    let fake = Fake::serving(Reply::Garbage);
    let socket = fake.app_data().join("cli/query.sock");
    std::fs::set_permissions(&socket, std::fs::Permissions::from_mode(0o666)).unwrap();
    let run = fake.run(&["doctor", "--json"]);
    assert_eq!(run.code, 0, "{}", run.stderr);
    let report: statglass_query::DoctorReport = run.json();
    let [problem] = report.problems.as_slice() else {
        panic!("{:?}", report.problems)
    };
    assert_eq!(problem.tag, ErrorTag::AccessUnavailable);
    // Nothing says whether access is on.
    assert_eq!(report.access, statglass_query::AccessState::Unknown);
    let detail = problem.detail.as_deref().unwrap();
    assert!(detail.contains("socket mode is not 0600"), "{detail}");
    assert!(detail.contains("query.sock"), "{detail}");
    assert_failure(
        &fake.run(&["hosts", "--json"]),
        6,
        ErrorTag::AccessUnavailable,
    );
}

#[test]
fn schema_lists_prints_and_suggests() {
    let run = run_with(&["schema"], |_| {});
    assert_eq!(run.code, 0);
    // Column padding follows the longest name; compare words, not spaces.
    let listed: Vec<String> = run
        .stdout
        .lines()
        .map(|l| l.split_whitespace().collect::<Vec<_>>().join(" "))
        .collect();
    for line in [
        "history statglass history --json",
        "events-summary statglass events --summary --json",
        "doctor statglass doctor --json",
    ] {
        assert!(listed.iter().any(|l| l == line), "{line}: {}", run.stdout);
    }
    let run = run_with(&["schema", "doctor"], |_| {});
    let v: serde_json::Value = serde_json::from_str(&run.stdout).unwrap();
    assert_eq!(v["title"], "DoctorReport");
    let run = run_with(&["schema", "history"], |_| {});
    let v: serde_json::Value = serde_json::from_str(&run.stdout).unwrap();
    assert_eq!(v["title"], "HistoryAnswer");
    let e = assert_failure(
        &run_with(&["schema", "histroy", "--json"], |_| {}),
        2,
        ErrorTag::Usage,
    );
    assert_eq!(e.details.unwrap().suggestions, vec!["history"]);
}

#[test]
fn skill_install_creates_then_leaves_unchanged() {
    let home = tempfile::tempdir().unwrap();
    let install = || {
        run_with(&["skill", "install"], |c| {
            c.env("HOME", home.path());
        })
    };
    let first = install();
    assert_eq!(first.code, 0, "{}", first.stderr);
    assert_eq!(
        first.stdout.matches("created ").count(),
        2,
        "{}",
        first.stdout
    );
    let skill = home.path().join(".claude/skills/statglass/SKILL.md");
    assert!(
        std::fs::read_to_string(&skill)
            .unwrap()
            .contains("name: statglass")
    );
    assert!(
        home.path()
            .join(".claude/skills/statglass/reference/statglass.md")
            .is_file()
    );
    let second = install();
    assert_eq!(
        second.stdout.matches("unchanged ").count(),
        2,
        "{}",
        second.stdout
    );
    std::fs::write(&skill, "old").unwrap();
    assert!(
        install()
            .stdout
            .contains(&format!("updated {}", skill.display()))
    );

    let project = tempfile::tempdir().unwrap();
    let install_project = || {
        run_with(&["skill", "install", "--project", "--json"], |c| {
            c.current_dir(project.path());
        })
    };
    let reference = project
        .path()
        .join(".claude/skills/statglass/reference/statglass.md");
    for status in ["created", "updated"] {
        let files: serde_json::Value = install_project().json();
        assert_eq!(files["files"][1]["status"], status);
        let guide = std::fs::read_to_string(&reference).unwrap();
        assert!(guide.contains("kind=docker") && !guide.contains("kind=container"));
        assert!(guide.contains("max_bucket_s") && guide.contains("10 s"));
        assert!(guide.contains("retained_from") && guide.contains("coverage"));
        if status == "created" {
            std::fs::write(&reference, "old").unwrap();
        }
    }
    assert!(
        project
            .path()
            .join(".claude/skills/statglass/SKILL.md")
            .is_file()
    );
}

#[cfg(unix)]
#[test]
fn skill_install_into_an_unwritable_directory_is_a_usage_error_naming_the_path() {
    use std::os::unix::fs::PermissionsExt;
    let home = tempfile::tempdir().unwrap();
    std::fs::set_permissions(home.path(), std::fs::Permissions::from_mode(0o500)).unwrap();
    let run = run_with(&["skill", "install", "--json"], |c| {
        c.env("HOME", home.path());
    });
    std::fs::set_permissions(home.path(), std::fs::Permissions::from_mode(0o700)).unwrap();
    let e = assert_failure(&run, 2, ErrorTag::Usage);
    let skill = home.path().join(".claude/skills/statglass/SKILL.md");
    let details = e.details.unwrap();
    assert_eq!(
        details.input.as_deref(),
        Some(&*skill.display().to_string())
    );
    let hint = details.hint.unwrap();
    assert!(hint.contains("check permissions"), "{hint}");
}

#[test]
fn now_asks_for_the_headline_set_unless_detail_is_given() {
    for (args, want) in [(&["now"][..], false), (&["now", "--detail"][..], true)] {
        let fake = Fake::serving(ok(Answer::Now(now_answer())));
        assert_eq!(fake.run(args).code, 0);
        match fake.request().op {
            Op::Now { detail, .. } => assert_eq!(detail, want, "{args:?}"),
            other => panic!("{other:?}"),
        }
    }
}

fn gap(from: &str, to: &str, reason: &str) -> GapDto {
    GapDto {
        from: today(from),
        to: Some(today(to)),
        reason: reason.into(),
        module: None,
    }
}

/// Eight gaps: five long ones and three short sleeps, the 15:50 one still open.
fn gappy_history() -> HistoryAnswer {
    let mut a = history_answer();
    a.gaps = vec![
        gap("13:00", "13:20", "no_data"),
        gap("13:30", "13:31", "sleep"),
        gap("13:40", "14:00", "sleep"),
        gap("14:10", "14:12", "sleep"),
        gap("14:20", "14:40", "source_offline"),
        gap("14:50", "14:53", "sleep"),
        gap("15:00", "15:30", "sleep"),
        GapDto {
            to: None,
            ..gap("15:50", "15:50", "not_synced")
        },
    ];
    a
}

#[test]
fn history_prints_the_longest_gaps_and_sums_up_the_rest() {
    let fake = Fake::serving(ok(Answer::History(gappy_history())));
    let run = fake.run(&["history", "cpu.total", "--from", "13:00", "--to", "16:00"]);
    assert_eq!(run.code, 0, "{}", run.stderr);
    let gaps: Vec<&str> = run.stdout.lines().skip(2).collect();
    assert_eq!(
        gaps,
        [
            "gap 13:00 to 13:20: no data recorded",
            "gap 13:40 to 14:00: sleep",
            "gap 14:20 to 14:40: host offline",
            "gap 15:00 to 15:30: sleep",
            "gap 15:50 to now (open): not synced yet",
            "3 more gaps, 6 min total (sleep: 3); --all-gaps lists every one",
        ]
    );

    let fake = Fake::serving(ok(Answer::History(gappy_history())));
    let run = fake.run(&["history", "cpu.total", "--all-gaps"]);
    assert_eq!(run.stdout.matches("\ngap ").count(), 8, "{}", run.stdout);
    assert!(!run.stdout.contains("more gaps"));

    let fake = Fake::serving(ok(Answer::History(gappy_history())));
    let run = fake.run(&["history", "cpu.total", "--json"]);
    assert_eq!(
        run.json::<HistoryAnswer>().gaps.len(),
        8,
        "JSON keeps every gap"
    );
}

#[test]
fn top_text_caps_processes_per_app_and_says_where_usage_starts() {
    let mut answer = top_answer();
    answer.range.retained_from = Some(today("13:20"));
    answer.apps[0].processes = (1..=5)
        .map(|n| statglass_query::TopProcess {
            name: format!("node{n}"),
            pid: Some(100 + n),
            value: 40.0 - f64::from(n),
        })
        .collect();
    let fake = Fake::serving(ok(Answer::Top(answer.clone())));
    let out = fake.run(&["top"]).stdout;
    assert!(
        out.starts_with(
            "usage data starts 13:20 (StatGlass started then, or the host's usage history begins then)\n"
        ),
        "{out}"
    );
    assert!(out.contains("  node3 (pid 103)  37.0%\n"), "{out}");
    assert!(!out.contains("node4"), "{out}");
    assert!(out.ends_with("  and 2 more\n"), "{out}");
    assert!(!out.contains("clamped"), "{out}");

    let fake = Fake::serving(ok(Answer::Top(answer.clone())));
    let json: TopAnswer = fake.run(&["top", "--json"]).json();
    assert_eq!(json.apps[0].processes.len(), 5, "JSON keeps every process");

    answer.range.retained_from = None;
    let fake = Fake::serving(ok(Answer::Top(answer)));
    assert!(!fake.run(&["top"]).stdout.contains("usage data starts"));
}

#[test]
fn a_short_event_range_preserves_both_endpoints() {
    let mut answer = events_answer();
    answer.range.from = today("15:12").replacen("15:12:00", "15:12:10", 1);
    answer.range.to = today("15:12").replacen("15:12:00", "15:12:40", 1);
    answer.events.clear();
    answer.unreadable = 0;
    let fake = Fake::serving(ok(Answer::Events(answer)));
    let out = fake.run(&["events"]).stdout;
    assert!(out.contains("15:12:10 to 15:12:40"), "{out}");
}

#[test]
fn subsecond_event_gaps_keep_the_same_endpoints_as_the_header() {
    let mut answer = events_answer();
    let from = "2020-11-03T15:12:10.100-08:00";
    let to = "2020-11-03T15:12:10.900-08:00";
    answer.range.from = from.into();
    answer.range.to = to.into();
    answer.events.clear();
    answer.unreadable = 0;
    answer.gaps = Some(vec![GapDto {
        from: from.into(),
        to: Some(to.into()),
        reason: "sleep".into(),
        module: None,
    }]);
    for args in [&["events"][..], &["events", "--summary"][..]] {
        let out = Fake::serving(ok(Answer::Events(answer.clone())))
            .run(args)
            .stdout;
        assert!(out.contains(&format!(", {from} to {to}\n")), "{out}");
        assert!(out.contains(&format!("gap {from} to {to}: sleep")), "{out}");
    }
}

#[test]
fn guides_and_help_use_stored_container_kinds_and_actual_bucket_widths() {
    let history = run_with(&["history", "--help"], |_| {}).stdout;
    for text in [
        run_with(&[], |_| {}).stdout,
        run_with(&["guide", "series"], |_| {}).stdout,
        history.clone(),
    ] {
        assert!(
            text.contains("'cgroup.cpu{kind=docker,name=postgres}'"),
            "{text}"
        );
        assert!(!text.contains("kind=container"));
        assert!(text.contains("metrics --host"));
    }
    for text in [history, run_with(&["guide", "time"], |_| {}).stdout] {
        for term in ["10 s", "1 min", "15 min", "max_bucket_s", "retained_from"] {
            assert!(text.contains(term), "{term} missing in {text}");
        }
    }
    let events = run_with(&["events", "--help"], |_| {}).stdout;
    assert!(
        events.contains("gaps") && events.contains("coverage") && events.contains("history"),
        "{events}"
    );
}

#[test]
fn short_history_and_top_headers_date_both_seconds() {
    let range = Range {
        from: "2020-11-03T15:12:10-08:00".into(),
        to: "2020-11-03T15:12:40-08:00".into(),
        retained_from: None,
    };
    let mut history = history_answer();
    history.range = range.clone();
    let mut top = top_answer();
    top.range = range;
    for (answer, args) in [
        (Answer::History(history), &["history", "cpu.total"][..]),
        (Answer::Top(top), &["top"][..]),
    ] {
        let run = Fake::serving(ok(answer)).run(args);
        assert!(
            run.stdout
                .contains("Nov 3 2020 15:12:10 to Nov 3 2020 15:12:40"),
            "{}",
            run.stdout
        );
    }
}

#[test]
fn only_partially_retained_history_moves_the_displayed_start() {
    for (start, expired) in [("16:00", true), ("14:00", false)] {
        let mut events = events_answer();
        events.range.retained_from = Some(today(start));
        let mut history = history_answer();
        history.range = events.range.clone();
        if !expired {
            history.range.from = today(start);
        }
        let out = Fake::serving(ok(Answer::History(history)))
            .run(&["history", "cpu.total"])
            .stdout;
        assert_eq!(out.contains("entire range predates"), expired, "{out}");
        assert_eq!(out.contains("clamped"), !expired, "{out}");
        for args in [&["events"][..], &["events", "--summary"][..]] {
            let out = Fake::serving(ok(Answer::Events(events.clone())))
                .run(args)
                .stdout;
            assert!(
                out.contains("13:00 to 16:00") && !out.contains("clamped"),
                "{out}"
            );
            assert_eq!(out.contains("entire range predates"), expired, "{out}");
            assert!(out.contains(&format!("history starts {start}")), "{out}");
        }
    }
}

#[test]
fn event_views_distinguish_unknown_quiet_and_gappy_ranges() {
    for args in [&["events"][..], &["events", "--summary"][..]] {
        let mut answer = events_answer();
        answer.events.clear();
        answer.unreadable = 0;

        for (gaps, expected) in [
            (None, "coverage unknown"),
            (Some(vec![]), "no known host gaps"),
            (
                Some(vec![gap("13:00", "16:00", "app_not_running")]),
                "gap 13:00 to 16:00: StatGlass not running",
            ),
        ] {
            answer.gaps = gaps;
            let run = Fake::serving(ok(Answer::Events(answer.clone()))).run(args);
            assert_eq!((run.code, run.stderr.as_str()), (0, ""));
            assert!(
                run.stdout.contains("no events returned") && run.stdout.contains(expected),
                "{}",
                run.stdout
            );
        }
    }
}

#[test]
fn event_views_bound_gap_text_and_keep_every_gap_in_json() {
    let mut answer = events_answer();
    answer.gaps = Some(gappy_history().gaps);
    for (args, schema) in [
        (&["events"][..], "events"),
        (&["events", "--summary"][..], "events-summary"),
    ] {
        let fake = || Fake::serving(ok(Answer::Events(answer.clone())));
        let out = fake().run(args).stdout;
        assert!(
            out.contains("thermal_state") && out.contains("2 events from a newer"),
            "{out}"
        );
        assert_eq!(out.matches("gap ").count(), 5, "{out}");
        assert!(
            out.contains("3 more gaps") && !out.contains("--all-gaps"),
            "{out}"
        );
        let json: serde_json::Value = fake().run(&[args, &["--json"]].concat()).json();
        assert_eq!(json["gaps"], serde_json::json!(answer.gaps));
        let shape: serde_json::Value = run_with(&["schema", schema], |_| {}).json();
        assert!(shape["properties"]["gaps"].is_object(), "{shape}");
    }
}

#[test]
fn a_connected_host_without_a_minute_sync_point_warns_even_when_quiet() {
    let mut answer = events_answer();
    answer.events.clear();
    answer.unreadable = 0;
    answer.gaps = Some(vec![]);
    answer.freshness = Some(Freshness {
        state: HostState::Connected,
        last_seen: None,
        synced_through: None,
    });
    let run = Fake::serving(ok(Answer::Events(answer))).run(&["events"]);
    assert!(
        run.stdout.contains("event sync point unknown"),
        "{}",
        run.stdout
    );
}
