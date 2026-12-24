use super::*;
use HistoricalUsageMetric::{Cpu, Energy, Gpu, Memory, Network};
use statglass_collect::{Interval, ProcessNet, UsageObservation};

/// Every resource supported, and enabled but for `disabled`.
fn all_but(disabled: Option<HistoricalUsageMetric>) -> RecordedResources {
    RecordedResources {
        enabled: PerMetric::from_fn(|metric| Some(metric) != disabled),
        supported: PerMetric::from_fn(|_| true),
    }
}
fn all() -> RecordedResources {
    all_but(None)
}

fn row(pid: i32, cpu: f32, mem: u64, secs: f32) -> ProcessSample {
    ProcessSample {
        pid,
        start_time_us: i64::from(pid),
        name: format!("p{pid}").into(),
        cpu_pct: cpu,
        mem_bytes: mem,
        compressed_bytes: None,
        threads: 1,
        idle_wakeups_per_s: 0.0,
        energy: 1.0,
        energy_j: secs,
        interval_s: secs,
        app: Some("App".into()),
        app_main: false,
        disk_read_bps: 0.0,
        disk_write_bps: 0.0,
        net_rx_bps: None,
        net_tx_bps: None,
        gpu_pct: Some(10.0),
        ports: None,
        user: "me".into(),
    }
}
fn tick(ts: i64) -> Tick {
    Tick {
        n: 0,
        wall_ms: ts,
        continuous_ns: ts as u64 * 1_000_000,
        interval_ms: 1000,
    }
}
fn buf(span: u64) -> SampleBuf {
    let mut buf = SampleBuf::new();
    for resource in [Cpu, Gpu, Memory, Energy] {
        buf.set_usage_observation(
            resource,
            UsageObservation {
                span_ms: span,
                causes: [None; 4],
            },
        );
    }
    buf
}

#[test]
fn concurrent_app_durations_are_a_union_and_ram_is_a_simultaneous_sum() {
    let mut recorder = UsageRecorder::default();
    let rows = [row(1, 10.0, 100, 10.0), row(2, 20.0, 200, 5.0)];
    recorder.record(tick(10_000), &rows, &buf(10_000), &all());
    let snapshots = recorder.snapshots();
    let b = &snapshots[0];
    let app = &b.apps[0].facts;
    assert_eq!(app.present_ms, 10_000);
    assert_eq!(app.coverage[Cpu].measured_ms, 10_000);
    assert_eq!(app.mem_peak_bytes, 300);
    assert_eq!(app.mem_byte_ms, 2_000_000.0);
    assert_eq!(app.cpu_seconds, 2.0);
    assert_eq!(app.energy_j, 15.0);
    assert_eq!(b.processes.len(), 2);
    // Another sample can have a larger helper after the other has left; maxima
    // across samples never add the departed helper's historical maximum.
    recorder.record(tick(15_000), &[row(2, 0.0, 400, 5.0)], &buf(5000), &all());
    let snapshots = recorder.snapshots();
    assert_eq!(snapshots[1].apps[0].facts.mem_peak_bytes, 400);
}

#[test]
fn gpu_uses_its_own_read_span_and_pid_reuse_retains_both_instances() {
    let mut recorder = UsageRecorder::default();
    let mut buf = buf(1000);
    buf.set_process_gpu_measured(30_000);
    recorder.record(tick(30_000), &[row(1, 10.0, 100, 1.0)], &buf, &all());
    let snapshots = recorder.snapshots();
    assert_eq!(snapshots.len(), 3);
    assert!(
        (snapshots
            .iter()
            .map(|b| b.apps[0].facts.gpu_seconds)
            .sum::<f64>()
            - 3.0)
            .abs()
            < 1e-9
    );
    assert!(
        (snapshots
            .iter()
            .map(|b| b.apps[0].facts.cpu_seconds)
            .sum::<f64>()
            - 0.1)
            .abs()
            < 1e-9
    );
    let mut reused = row(1, 10.0, 100, 1.0);
    reused.start_time_us = 999;
    recorder.record(tick(31_000), &[reused], &buf, &all());
    assert!(
        recorder
            .snapshots()
            .iter()
            .flat_map(|b| &b.processes)
            .any(|p| p.start_time_us == 999)
    );
    assert!(
        recorder
            .snapshots()
            .iter()
            .flat_map(|b| &b.processes)
            .any(|p| p.start_time_us == 1)
    );
}

#[test]
fn exact_network_bytes_are_conserved_and_late_bytes_stay_out_of_exact_totals() {
    let mut recorder = UsageRecorder::default();
    let mut buf = SampleBuf::new();
    buf.set_process_net_measured(Interval {
        prev_ns: 0,
        now_ns: 30_000_000_000,
    });
    buf.set_usage_observation(
        Network,
        UsageObservation {
            span_ms: 30_000,
            causes: [Some(UsageIncompleteCause::IdentityLimit), None, None, None],
        },
    );
    buf.set_net_session_from_ns(0);
    buf.push_process_net(ProcessNet {
        pid: 1,
        identity: Some("App".into()),
        rx_bytes: 10,
        tx_bytes: 7,
        rx_bps: 0.0,
        tx_bps: 0.0,
        late_rx_bytes: 100,
        late_tx_bytes: 70,
    });
    recorder.record(tick(30_000), &[], &buf, &all());
    let snapshots = recorder.snapshots();
    assert_eq!(
        snapshots
            .iter()
            .flat_map(|b| &b.apps)
            .map(|a| a.facts.network_rx_bytes)
            .sum::<u64>(),
        10
    );
    assert_eq!(
        snapshots
            .iter()
            .flat_map(|b| &b.apps)
            .map(|a| a.facts.network_tx_bytes)
            .sum::<u64>(),
        7
    );
    let mut ring = UsageRecent::default();
    ring.update_owned(
        snapshots.iter().cloned().map(|b| (None, Arc::new(b))),
        30_000,
        None,
    );
    assert_eq!(ring.snapshot(0, 30_000), snapshots);
    let selected = ring.snapshot(0, 10_000);
    assert!(
        selected.iter().any(|b| b.from_ms == 20_000),
        "discovery after the selected end still contributes uncertainty"
    );
    let uncertainty = selected
        .iter()
        .flat_map(|b| &b.uncertain_network)
        .next()
        .unwrap();
    assert_eq!(
        (uncertainty.possible_from_ms, uncertainty.possible_to_ms),
        (0, 30_000)
    );
    assert_eq!(uncertainty.rx_bytes, 100);
    assert!(
        snapshots.iter().all(|b| b.source[Network].causes
            & cause_mask(UsageIncompleteCause::IdentityLimit)
            != 0)
    );
    ring.clear();
    assert!(ring.snapshot(0, 30_000).is_empty());
}

#[test]
fn restarted_recorder_excludes_the_prior_partial_bucket_and_disabled_resources() {
    let mut recorder = UsageRecorder::default();
    recorder.restart(10_000);
    recorder.record(
        tick(15_000),
        &[row(1, 10.0, 100, 15.0)],
        &buf(15_000),
        &all_but(Some(Cpu)),
    );
    let snapshots = recorder.snapshots();
    assert_eq!(snapshots.len(), 1);
    let b = &snapshots[0];
    assert_eq!(b.from_ms, 10_000);
    assert_eq!(b.source[Cpu].measured_ms, 0);
    assert_eq!(b.apps[0].facts.cpu_seconds, 0.0);
    assert_eq!(b.apps[0].facts.present_ms, 5000);
    recorder.drop_after(12_000);
    assert!(recorder.snapshots().is_empty());
}

#[test]
fn a_partial_gpu_read_never_turns_an_unobserved_process_into_measured_zero() {
    let mut recorder = UsageRecorder::default();
    let mut buf = buf(10_000);
    buf.set_process_gpu_measured(10_000);
    buf.set_usage_observation(
        Gpu,
        UsageObservation {
            span_ms: 10_000,
            causes: [Some(UsageIncompleteCause::ReadFailed), None, None, None],
        },
    );
    let mut unknown = row(1, 10.0, 100, 10.0);
    unknown.gpu_pct = None;
    let measured = row(2, 10.0, 100, 10.0);
    recorder.record(tick(10_000), &[unknown, measured], &buf, &all());
    let b = recorder.snapshots().remove(0);
    let unknown = b.processes.iter().find(|p| p.pid == 1).unwrap();
    assert_eq!(unknown.facts.coverage[Gpu].measured_ms, 0);
    assert_eq!(b.apps[0].facts.gpu_seconds, 1.0);
    assert_ne!(
        b.apps[0].facts.coverage[Gpu].causes & cause_mask(UsageIncompleteCause::ReadFailed),
        0
    );
    assert_ne!(
        b.source[Gpu].causes & cause_mask(UsageIncompleteCause::ReadFailed),
        0
    );
}

#[test]
fn late_app_resolution_preserves_each_observed_membership_within_one_bucket() {
    let mut recorder = UsageRecorder::default();
    let mut unresolved = row(1, 10.0, 100, 5.0);
    unresolved.app = None;
    recorder.record(tick(5_000), &[unresolved], &buf(5_000), &all());
    recorder.record(tick(10_000), &[row(1, 10.0, 100, 5.0)], &buf(5_000), &all());
    let snapshots = recorder.snapshots();
    assert_eq!(snapshots.len(), 1);
    let bucket = &snapshots[0];
    assert_eq!(bucket.processes.len(), 2);
    for name in ["p1", "App"] {
        let app = bucket
            .apps
            .iter()
            .find(|app| app.name.as_ref() == name)
            .unwrap();
        let process = bucket
            .processes
            .iter()
            .find(|process| process.app_name.as_ref() == name)
            .unwrap();
        assert_eq!((process.pid, process.start_time_us), (1, 1));
        assert_eq!(process.facts.cpu_seconds, 0.5);
        assert_eq!(app.facts.cpu_seconds, process.facts.cpu_seconds);
        assert_eq!(process.facts.coverage[Cpu].measured_ms, 5_000);
    }
}

fn closed_bucket(from_ms: i64) -> Arc<UsageBucket> {
    Arc::new(UsageBucket {
        from_ms,
        to_ms: from_ms + 10_000,
        source: PerMetric::default(),
        apps: Vec::new(),
        processes: Vec::new(),
        uncertain_network: Vec::new(),
    })
}

fn kept(ring: &UsageRecent) -> Vec<i64> {
    ring.snapshot(0, i64::MAX)
        .iter()
        .map(|b| b.from_ms)
        .collect()
}

#[test]
fn recent_buckets_drop_one_update_after_their_commit() {
    use statglass_store::usage::UsageCommits;
    let mut ring = UsageRecent::default();
    let none = UsageCommits::default();
    ring.update_owned(
        [
            (Some(1), closed_bucket(0)),
            (Some(2), closed_bucket(10_000)),
        ],
        20_000,
        Some(none),
    );
    let first = UsageCommits {
        committed: 1,
        failed_through: 0,
    };
    ring.update_owned([], 21_000, Some(first));
    assert_eq!(
        kept(&ring),
        [0, 10_000],
        "a reader may still hold the pre-commit disk snapshot"
    );
    ring.update_owned([], 22_000, Some(first));
    assert_eq!(kept(&ring), [10_000], "committed one update ago");
}

#[test]
fn recent_buckets_of_a_failed_batch_stay_until_they_age_out() {
    use statglass_store::usage::UsageCommits;
    let mut ring = UsageRecent::default();
    let failed = UsageCommits {
        committed: 2,
        failed_through: 1,
    };
    ring.update_owned(
        [
            (Some(1), closed_bucket(0)),
            (Some(2), closed_bucket(10_000)),
        ],
        20_000,
        Some(failed),
    );
    ring.update_owned([], 21_000, Some(failed));
    assert_eq!(
        kept(&ring),
        [0],
        "only the bucket that reached disk is dropped"
    );
    ring.update_owned([], 10_000 + 900_001, Some(failed));
    assert!(
        kept(&ring).is_empty(),
        "the failed bucket ages out after 15 min"
    );
}

#[test]
fn recent_buckets_without_a_store_keep_fifteen_minutes() {
    let mut ring = UsageRecent::default();
    ring.update_owned([(None, closed_bucket(0))], 20_000, None);
    ring.update_owned([], 910_000, None);
    assert_eq!(kept(&ring), [0]);
    ring.update_owned([], 910_001, None);
    assert!(kept(&ring).is_empty());
}
