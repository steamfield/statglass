#![allow(clippy::too_many_lines)] // Integration scenarios keep setup and assertions together.
//! Engine lifecycle, module settings and the local source.

#![allow(clippy::unwrap_used)]

mod common;

use common::*;
use statglass_collect::{Cadence, Interest};
use statglass_engine::{Bus, BusMsg, LiveHub, Source, SourceSink};
use statglass_schema::{GapReason, Module, PowerSource, SyncKinds, Tier};
use statglass_store::CursorRead;
use std::sync::Arc;
use std::time::Duration;

#[test]
fn skipped_ticks_thin_a_bucket_without_a_gap() {
    let (collectors, _, _) = cpu_and_loadavg();
    let mut h = Harness::new("skipped", collectors, &settings_all_on());
    h.visible();
    h.ticks(3); // n 0..=2 at T0+1..3 s
    h.clock.skip();
    h.clock.skip(); // T0+4, T0+5 never delivered
    h.ticks(7); // n 3..=9 at T0+6..12 s
    let (rows, _) = s10_rows(&h);
    assert_eq!(rows.len(), 1);
    assert!(gaps(&h).is_empty(), "two skipped ticks are not a gap");
}

#[test]
fn pause_writes_a_paused_gap_and_keeps_the_bus() {
    let (collectors, fast, _) = cpu_and_loadavg();
    let mut h = Harness::new("pause", collectors, &settings_all_on());
    h.ticks(2);
    h.drain();
    h.ctl.set_paused(true);
    h.pump();
    let paused_at = h.clock.now().wall_ms;
    assert!(!h.clock.is_running(), "collectors stopped");
    assert!(!h.tick(), "no ticks while paused");
    let msgs = h.drain();
    assert!(
        msgs.iter()
            .any(|m| matches!(m, BusMsg::Status(s) if s.paused)),
        "status still published"
    );
    let samples = fast.samples();
    h.clock.advance(Duration::from_secs(30));
    h.ctl.set_paused(false);
    h.pump();
    let g = gaps(&h);
    assert_eq!(g.len(), 1);
    assert_eq!(g[0].reason, GapReason::Paused);
    assert_eq!(g[0].start_ms, paused_at);
    assert_eq!(g[0].end_ms, Some(paused_at + 30_000));
    assert_eq!(fast.samples(), samples, "nothing sampled while paused");
    h.ticks(1);
    assert_eq!(fast.samples(), samples + 1);
}

/// With 5-minute commits (D-070), a pause or resume left in the open batch would show a
/// reader no pause, then an open pause drawn over the samples after it.
#[test]
fn pause_and_resume_reach_readers_without_a_flush() {
    let (collectors, _, _) = cpu_and_loadavg();
    let mut h = Harness::new("pause-commit", collectors, &settings_all_on());
    h.ticks(2);
    h.ctl.set_paused(true);
    h.pump();
    let paused_at = h.clock.now().wall_ms;
    assert_eq!(
        committed_gaps(&h),
        [(GapReason::Paused, None, paused_at, None)]
    );
    h.clock.advance(Duration::from_secs(30));
    h.ctl.set_paused(false);
    h.pump();
    assert_eq!(
        committed_gaps(&h),
        [(GapReason::Paused, None, paused_at, Some(paused_at + 30_000))]
    );

    // Paused while asleep: the wake closes the sleep gap and opens the pause, both
    // committed with the wake.
    h.ticks(2);
    let slept_at = h.clock.now();
    let _ack = h.power.will_sleep(slept_at);
    h.pump();
    h.ctl.set_paused(true);
    h.pump();
    h.clock.advance(Duration::from_secs(60));
    h.power.did_wake(h.clock.now());
    h.pump();
    let woke_at = slept_at.wall_ms + 60_000;
    assert_eq!(
        committed_gaps(&h),
        [
            (GapReason::Paused, None, paused_at, Some(paused_at + 30_000)),
            (GapReason::Sleep, None, slept_at.wall_ms, Some(woke_at)),
            (GapReason::Paused, None, woke_at, None),
        ]
    );
}

/// The same for a module switched off and on again.
#[test]
fn module_switches_reach_readers_without_a_flush() {
    let (cpu, _) = fake("cpu", Cadence::EveryTick, &[Module::Cpu], &["cpu.total"]);
    let (pwr, _) = fake(
        "pwr",
        Cadence::EveryTick,
        &[Module::Power],
        &["power.system"],
    );
    let mut h = Harness::new("disable-commit", vec![cpu, pwr], &settings_all_on());
    h.ticks(2);
    let mut off = settings_all_on();
    off.modules.get_mut(&Module::Power).unwrap().enabled = false;
    h.ctl.apply_settings(&off);
    h.pump();
    let at = h.clock.now().wall_ms;
    assert_eq!(
        committed_gaps(&h),
        [
            (GapReason::ModuleDisabled, Some(Module::Power), at, None),
            (GapReason::ModuleDisabled, Some(Module::Sensors), at, None),
        ]
    );
    h.ticks(5);
    let back_at = h.clock.now().wall_ms;
    h.ctl.apply_settings(&settings_all_on());
    h.pump();
    assert_eq!(
        committed_gaps(&h),
        [
            (
                GapReason::ModuleDisabled,
                Some(Module::Power),
                at,
                Some(back_at)
            ),
            (
                GapReason::ModuleDisabled,
                Some(Module::Sensors),
                at,
                Some(back_at)
            ),
        ]
    );
}

#[test]
fn disabling_power_gaps_power_and_sensors_and_stops_their_collectors() {
    let (cpu, _) = fake("cpu", Cadence::EveryTick, &[Module::Cpu], &["cpu.total"]);
    let (pwr, ph) = fake(
        "pwr",
        Cadence::EveryTick,
        &[Module::Power],
        &["power.system"],
    );
    let (sens, sh) = fake(
        "sens",
        Cadence::Every(2_000),
        &[Module::Sensors],
        &["thermal.cpu"],
    );
    let mut h = Harness::new("disable", vec![cpu, pwr, sens], &settings_all_on());
    h.ticks(2);
    let mut off = settings_all_on();
    off.modules.get_mut(&Module::Power).unwrap().enabled = false;
    h.ctl.apply_settings(&off);
    h.pump();
    let at = h.clock.now().wall_ms;
    let (ps, ss) = (ph.samples(), sh.samples());
    h.ticks(4);
    assert_eq!(ph.samples(), ps, "power collector not sampled");
    assert_eq!(sh.samples(), ss, "sensors share the Power switch");
    let f = h.frames().pop().unwrap();
    let keys: Vec<String> = f.layout.series.iter().map(|k| k.to_string()).collect();
    assert_eq!(keys, vec!["cpu.total"]);

    let g = gaps(&h);
    let mut mods: Vec<_> = g
        .iter()
        .map(|g| (g.reason, g.module, g.start_ms, g.end_ms))
        .collect();
    mods.sort_by_key(|m| m.1);
    assert_eq!(
        mods,
        vec![
            (GapReason::ModuleDisabled, Some(Module::Power), at, None),
            (GapReason::ModuleDisabled, Some(Module::Sensors), at, None),
        ]
    );

    h.ticks(5);
    let back_at = h.clock.now().wall_ms;
    h.ctl.apply_settings(&settings_all_on());
    h.pump();
    h.ticks(2);
    assert!(ph.samples() > ps, "re-enabled");
    let g = gaps(&h);
    assert!(
        g.iter().all(|g| g.end_ms == Some(back_at)),
        "{g:?} {back_at}"
    );
    let f = h.frames().pop().unwrap();
    assert_eq!(f.layout.series.len(), 3);
}

#[test]
fn status_carries_the_power_source_and_primary_interface() {
    let (net, nh) = fake(
        "network",
        Cadence::EveryTick,
        &[Module::Network],
        &["net.rx{iface=en0}", "net.rx_total"],
    );
    let mut h = Harness::new("status-facts", vec![net], &settings_all_on());
    h.ticks(1);
    let st = h.ctl.status();
    assert_eq!(st.power_source, PowerSource::Adapter);
    assert_eq!(st.primary_iface, None);

    nh.set_primary_iface(Some("en0"));
    h.power.set(|p| p.charging = true);
    h.ticks(1);
    let st = h.ctl.status();
    assert_eq!(st.power_source, PowerSource::Charging);
    assert_eq!(st.primary_iface.as_deref(), Some("en0"));
    let published = h
        .drain()
        .into_iter()
        .filter_map(|m| match m {
            BusMsg::Status(s) => s.primary_iface,
            _ => None,
        })
        .count();
    assert!(published > 0, "the change is published, not only stored");

    // A tick without a reading keeps the last one; a VPN route clears it.
    h.ticks(1);
    assert_eq!(h.ctl.status().primary_iface.as_deref(), Some("en0"));
    nh.set_primary_iface(None);
    h.power.set(|p| p.on_battery = true);
    h.ticks(1);
    let st = h.ctl.status();
    assert_eq!(st.primary_iface, None);
    assert_eq!(st.power_source, PowerSource::Battery);

    // Switching the network module off clears it: nothing keeps it current.
    nh.set_primary_iface(Some("en0"));
    h.ticks(1);
    assert_eq!(h.ctl.status().primary_iface.as_deref(), Some("en0"));
    h.drain();
    let mut off = settings_all_on();
    off.modules.get_mut(&Module::Network).unwrap().enabled = false;
    h.ctl.apply_settings(&off);
    h.pump();
    assert_eq!(h.ctl.status().primary_iface, None);
    assert!(
        h.drain()
            .iter()
            .any(|m| matches!(m, BusMsg::Status(s) if s.primary_iface.is_none())),
        "the cleared interface is published"
    );
}

/// Outside Performance mode the GPU collector is held with nothing asking, and GPU time
/// joins the process samples for per-app GPU over a range (D-099).
#[test]
fn gpu_shares_join_every_process_sample_outside_performance_mode() {
    let (procs, ph) = fake(
        "processes",
        Cadence::Adaptive {
            idle_ms: 10_000,
            interest: Interest::Processes,
        },
        &[Module::Cpu],
        &["self.cpu"],
    );
    ph.0.lock().unwrap().processes = 3;
    let (gpu, gh) = fake_gpu();
    let mut h = Harness::new("gpu-always", vec![procs, gpu], &settings_all_on());
    h.ctl.set_network_history(false);
    // Tray-only, no view asks for rows or GPU: the processes collector runs at its
    // background idle period, and GPU time joins each of its samples for per-app GPU
    // over a range (D-099).
    h.ticks(120);
    let gpu_of: Vec<Vec<Option<f32>>> = h
        .drain()
        .into_iter()
        .filter_map(|m| match m {
            BusMsg::Processes(b) => Some(b.rows.iter().map(|p| p.gpu_pct).collect()),
            _ => None,
        })
        .collect();
    let (samples, releases) = {
        let g = gh.lock().unwrap();
        (g.samples, g.releases)
    };
    assert_eq!(samples, ph.samples(), "on every process sample");
    assert!(samples >= 3);
    assert_eq!(releases, 0, "held between samples");
    assert!(gpu_of.iter().skip(1).all(|b| b.iter().all(Option::is_some)));
}

#[test]
fn shutdown_flushes_and_closes_open_gaps() {
    let (collectors, _, _) = cpu_and_loadavg();
    let mut off = settings_all_on();
    off.modules.get_mut(&Module::Disk).unwrap().enabled = false;
    let mut h = Harness::new("shutdown", collectors, &off);
    h.ticks(3);
    h.ctl.set_paused(true);
    h.pump();
    h.clock.advance(Duration::from_secs(4));
    h.ctl.shutdown();
    assert!(!h.engine.pump(), "stopped");
    let end = h.clock.now().wall_ms;
    let g = gaps(&h);
    assert_eq!(g.len(), 2, "{g:?}");
    assert!(g.iter().all(|g| g.end_ms == Some(end)));
    let (rows, _) = s10_rows(&h);
    assert_eq!(rows.len(), 1, "partial bucket flushed");
}

/// The "Network history" setting (D-089) reaches the engine before its first tick, so
/// a user who turned it off never has a NetworkStatistics session opened at launch.
#[test]
fn local_source_starts_with_the_network_history_setting() {
    for on in [true, false] {
        let mut settings = settings_all_on();
        settings.history.network_history = on;
        let (ticker, _clock) = statglass_engine::FakeTicker::new();
        let (power, _) = statglass_engine::FakePowerSignals::new();
        let source = Arc::new(statglass_engine::LocalSource::new(
            host_record(),
            statglass_engine::EngineParts {
                collectors: Vec::new(),
                ticker: Box::new(ticker),
                power: Box::new(power),
                hints: None,
            },
            settings.clone(),
        ));
        let mut handle = Arc::clone(&source)
            .start(SourceSink {
                live: LiveHub::new(Bus::default()),
                store: None,
            })
            .unwrap();
        assert_eq!(
            source.engine().unwrap().network_history(),
            statglass_engine::network_history_enabled(&settings)
        );
        assert_eq!(
            statglass_engine::network_history_enabled(&settings),
            on && !cfg!(feature = "appstore")
        );
        handle.stop();
    }
}

#[test]
fn local_source_runs_the_engine_on_its_own_thread() {
    let dir = temp_dir("local-source");
    let store = statglass_store::Store::open(statglass_store::StoreConfig::new(
        dir.path().join("history.sqlite"),
    ))
    .unwrap();
    // The app shell registers the host; the source only writes history (D-064).
    store.writer().upsert_host(host_record()).unwrap();
    let (ticker, clock) = statglass_engine::FakeTicker::new();
    let (power, _) = statglass_engine::FakePowerSignals::new();
    let (cpu, _) = fake("cpu", Cadence::EveryTick, &[Module::Cpu], &["cpu.total"]);
    let source = Arc::new(statglass_engine::LocalSource::new(
        host_record(),
        statglass_engine::EngineParts {
            collectors: vec![cpu],
            ticker: Box::new(ticker),
            power: Box::new(power),
            hints: None,
        },
        settings_all_on(),
    ));
    assert_eq!(source.capabilities().revision, 0, "empty before start");
    let bus = Bus::default();
    let mut sub = bus.subscribe();
    let mut handle = Arc::clone(&source)
        .start(SourceSink {
            live: LiveHub::new(bus.clone()),
            store: Some(store.writer()),
        })
        .unwrap();
    assert!(
        Arc::clone(&source)
            .start(SourceSink {
                live: LiveHub::new(bus.clone()),
                store: None
            })
            .is_err(),
        "starts once"
    );
    // Wait for the engine thread to start the ticker, then tick it.
    common::eventually("the engine to start", Duration::from_secs(5), || {
        clock.is_running()
    });
    clock.tick();
    let frame = loop {
        match sub.blocking_recv() {
            Some(BusMsg::Frame(f)) => break f,
            Some(_) => {}
            None => panic!("bus closed"),
        }
    };
    assert_eq!(value(&frame, "cpu.total", false), 0.0);
    assert_eq!(source.capabilities().revision, 1);
    assert!(!handle.control().status().paused);
    handle.stop();
    store.writer().flush().unwrap();
    let CursorRead::Page(page) = store
        .reader()
        .unwrap()
        .read_after(host_record().id, Tier::S10, None, 10, SyncKinds::ALL)
        .unwrap()
    else {
        panic!("truncated");
    };
    assert_eq!(page.rows.len(), 1, "the engine wrote through the sink");
}

#[test]
fn live_only_engine_runs_without_a_store() {
    let (collectors, fast, _) = cpu_and_loadavg();
    let mut h = Harness::live_only("live-only", collectors, &settings_all_on());
    h.ticks(70);
    assert_eq!(h.frames().len(), 70);
    let ack = h.power.will_sleep(h.clock.now());
    h.pump();
    assert!(ack.recv_timeout(Duration::from_secs(1)).is_ok());
    h.clock.advance(Duration::from_secs(60));
    h.power.did_wake(h.clock.now());
    h.pump();
    h.ctl.set_paused(true);
    h.pump();
    h.ctl.set_paused(false);
    h.pump();
    h.ticks(2);
    assert_eq!(fast.samples(), 72);
    assert!(
        !h.live.backfill(i64::MIN).is_empty(),
        "the ring still backfills"
    );
    h.ctl.shutdown();
    assert!(!h.engine.pump());
}

#[test]
fn a_failing_store_never_stops_sampling() {
    let (collectors, _, _) = cpu_and_loadavg();
    let mut h = Harness::new("store-gone", collectors, &settings_all_on());
    h.ticks(5);
    // Every write from here on fails (the writer thread is gone).
    h.store.take().unwrap().close().unwrap();
    h.ticks(70); // closes buckets: queued writes fail
    let ack = h.power.will_sleep(h.clock.now());
    h.pump(); // the flush before sleep fails
    assert!(
        ack.recv_timeout(Duration::from_secs(1)).is_ok(),
        "sleep is still acknowledged"
    );
    h.power.did_wake(h.clock.now());
    h.pump();
    h.drain();
    h.ticks(3);
    assert_eq!(h.frames().len(), 3, "frames still flow");
    h.ctl.shutdown();
    assert!(!h.engine.pump());
}

#[test]
fn a_wake_without_a_sleep_reprobes_and_writes_no_gap() {
    let (collectors, fast, _) = cpu_and_loadavg();
    let mut h = Harness::new("wake-only", collectors, &settings_all_on());
    h.ticks(3);
    let probes = fast.probes();
    let starts = h.clock.starts_stops();
    h.power.did_wake(h.clock.now());
    h.pump();
    assert!(!h.ctl.status().asleep);
    assert_eq!(
        h.clock.starts_stops(),
        starts,
        "the ticker was not restarted"
    );
    h.ticks(1);
    assert_eq!(
        fast.probes(),
        probes + 1,
        "devices may have changed: re-probed"
    );
    assert!(gaps(&h).is_empty());
}

#[test]
fn settings_changed_while_asleep_apply_on_wake() {
    let (collectors, _, _) = cpu_and_loadavg();
    let mut h = Harness::new("settings-asleep", collectors, &settings_all_on());
    h.ticks(3);
    let slept = h.clock.now();
    let _ack = h.power.will_sleep(slept);
    h.pump();
    let mut next = at_interval(2_000);
    next.modules.get_mut(&Module::Disk).unwrap().enabled = false;
    h.ctl.apply_settings(&next);
    h.pump();
    assert!(
        !h.clock.is_running(),
        "a new interval does not wake the ticker"
    );
    h.clock.advance(Duration::from_secs(60));
    h.power.did_wake(h.clock.now());
    h.pump();
    assert_eq!(h.clock.period(), Some(Duration::from_secs(2)));
    assert_eq!(h.ctl.status().interval_ms, 2_000);
    let g = gaps(&h);
    let sleep = g.iter().find(|g| g.reason == GapReason::Sleep).unwrap();
    assert_eq!(sleep.end_ms, Some(slept.wall_ms + 60_000));
    let disk = g
        .iter()
        .find(|g| g.reason == GapReason::ModuleDisabled)
        .unwrap();
    assert_eq!((disk.module, disk.end_ms), (Some(Module::Disk), None));
}

/// Pause, sleep, resume and wake in either order leave one contiguous run of closed gaps
/// and a running ticker, never a gap left open or two gaps over the same span.
#[test]
fn pause_sleep_resume_wake_interleavings() {
    // Pause, sleep, resume while asleep, wake.
    let (collectors, _, _) = cpu_and_loadavg();
    let mut h = Harness::new("interleave-a", collectors, &settings_all_on());
    h.ticks(2);
    let p = h.clock.now().wall_ms;
    h.ctl.set_paused(true);
    h.pump();
    h.clock.advance(Duration::from_secs(10));
    let _ack = h.power.will_sleep(h.clock.now());
    h.pump();
    h.clock.advance(Duration::from_secs(10));
    let r = h.clock.now().wall_ms;
    h.ctl.set_paused(false);
    h.pump();
    assert!(!h.clock.is_running(), "still asleep");
    h.clock.advance(Duration::from_secs(10));
    let w = h.clock.now().wall_ms;
    h.power.did_wake(h.clock.now());
    h.pump();
    assert!(h.clock.is_running());
    let spans: Vec<_> = gaps(&h)
        .iter()
        .map(|g| (g.reason, g.start_ms, g.end_ms))
        .collect();
    assert_eq!(
        spans,
        [
            (GapReason::Paused, p, Some(r)),
            (GapReason::Sleep, r, Some(w))
        ]
    );

    // Sleep, pause while asleep, wake, resume.
    let (collectors, _, _) = cpu_and_loadavg();
    let mut h = Harness::new("interleave-b", collectors, &settings_all_on());
    h.ticks(2);
    let s = h.clock.now().wall_ms;
    let _ack = h.power.will_sleep(h.clock.now());
    h.pump();
    h.clock.advance(Duration::from_secs(10));
    h.ctl.set_paused(true);
    h.pump();
    h.clock.advance(Duration::from_secs(10));
    let w = h.clock.now().wall_ms;
    h.power.did_wake(h.clock.now());
    h.pump();
    assert!(!h.clock.is_running(), "still paused");
    assert!(h.ctl.status().paused && !h.ctl.status().asleep);
    h.clock.advance(Duration::from_secs(10));
    let r = h.clock.now().wall_ms;
    h.ctl.set_paused(false);
    h.pump();
    assert!(h.clock.is_running());
    let spans: Vec<_> = gaps(&h)
        .iter()
        .map(|g| (g.reason, g.start_ms, g.end_ms))
        .collect();
    assert_eq!(
        spans,
        [
            (GapReason::Sleep, s, Some(w)),
            (GapReason::Paused, w, Some(r))
        ]
    );
}

/// D-064: a prune runs in batches and handles queued work between them, so the flush
/// before sleep (which the system waits on) does not wait for a long prune. Batches of 7
/// make the prune 3,000 batches long, so it cannot end before the flush is queued, and
/// the rows deleted when the flush is answered are a whole number of batches.
#[test]
fn the_flush_before_sleep_does_not_wait_for_a_long_prune() {
    const DAY: i64 = 86_400_000;
    const BATCH: u64 = 7;
    const OLD: i64 = 21_000;
    let (collectors, _, _) = cpu_and_loadavg();
    let mut h = Harness::with_prune_batch("prune-yield", collectors, &settings_all_on(), BATCH);
    h.ticks(15);
    drop(h.reader()); // commits the layout and the first rows

    // 10 s rows from long ago, written straight into the file.
    let conn = rusqlite::Connection::open(h.dir.path().join("history.sqlite")).unwrap();
    conn.busy_timeout(Duration::from_secs(5)).unwrap();
    conn.execute(
        "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?2)
         INSERT INTO tier_10s (host_id, bucket_ts, layout_id, seq, blob)
         SELECT (SELECT min(id) FROM hosts), ?1 + i * 10000, (SELECT min(id) FROM layouts),
                -i, x'0000803f0000803f0000803f'
         FROM n",
        [T0 - 60 * DAY, OLD],
    )
    .unwrap();
    let old = |c: &rusqlite::Connection| -> i64 {
        c.query_row(
            "SELECT count(*) FROM tier_10s WHERE bucket_ts < ?1",
            [T0 - DAY],
            |r| r.get(0),
        )
        .unwrap()
    };
    assert_eq!(old(&conn), OLD);

    let writer = h.store.as_ref().unwrap().writer();
    let now = h.clock.now().wall_ms;
    let pruner = std::thread::spawn(move || {
        writer.prune(
            now,
            statglass_store::Retention {
                s10_ms: DAY,
                m1_ms: 7 * DAY,
                history_ms: 7 * DAY,
                proc_snap_ms: DAY,
                max_bytes: statglass_store::Retention::DEFAULT_MAX_BYTES,
            },
        )
    });
    // The first batch is gone: the prune is under way.
    common::eventually("the prune to start", Duration::from_secs(30), || {
        old(&conn) != OLD
    });
    let ack = h.power.will_sleep(h.clock.now());
    h.pump(); // flushes the store, then acks
    assert!(ack.recv_timeout(Duration::from_secs(1)).is_ok());
    let left = old(&conn);
    assert!(
        left > 0,
        "the flush ran between prune batches, not after the whole prune"
    );
    assert_eq!(
        (OLD - left) % BATCH as i64,
        0,
        "{} rows deleted: whole batches of {BATCH}",
        OLD - left
    );
    let report = pruner.join().unwrap().unwrap();
    assert_eq!(report.s10_rows, OLD as u64);
    assert_eq!(old(&conn), 0);
    let g = gaps(&h);
    assert_eq!(g.len(), 1);
    assert_eq!(g[0].reason, GapReason::Sleep, "the sleep gap was committed");
}

/// `reset_history` swaps the store under a running engine: the old file gets its open
/// gaps closed, the new one gets the gaps the current state needs, and sampling never
/// stops.
#[test]
fn swapping_the_store_closes_gaps_in_the_old_and_reopens_them_in_the_new() {
    let (collectors, _, _) = cpu_and_loadavg();
    let mut off = settings_all_on();
    off.modules.get_mut(&Module::Disk).unwrap().enabled = false;
    let mut h = Harness::new("swap-store", collectors, &off);
    h.ticks(3);
    h.ctl.set_paused(true);
    h.pump();
    h.clock.advance(Duration::from_secs(5));
    let detached_at = h.clock.now().wall_ms;
    let done = h.ctl.set_store(None);
    h.pump();
    assert!(done.recv_timeout(Duration::from_secs(1)).is_ok());
    let old = gaps(&h);
    assert_eq!(old.len(), 2, "{old:?}");
    assert!(
        old.iter().all(|g| g.end_ms == Some(detached_at)),
        "closed in the old file"
    );

    // A fresh file, as after a reset.
    let dir = temp_dir("swap-store-new");
    let fresh = open_store(&dir);
    fresh.writer().upsert_host(host_record()).unwrap();
    h.clock.advance(Duration::from_secs(5));
    let attached_at = h.clock.now().wall_ms;
    let done = h.ctl.set_store(Some(fresh.writer()));
    h.pump();
    assert!(done.recv_timeout(Duration::from_secs(1)).is_ok());
    h.ctl.set_paused(false);
    h.pump();
    h.ticks(2);
    h.ctl.shutdown();
    h.pump();
    fresh.writer().flush().unwrap();
    let new: Vec<_> = fresh
        .reader()
        .unwrap()
        .gaps(h.host, 0, i64::MAX)
        .unwrap()
        .into_iter()
        .map(|g| (g.reason, g.module, g.start_ms))
        .collect();
    assert!(
        new.contains(&(GapReason::Paused, None, attached_at)),
        "{new:?}"
    );
    assert!(new.contains(&(GapReason::ModuleDisabled, Some(Module::Disk), attached_at)));
    assert_eq!(gaps(&h).len(), 2, "nothing more went to the old file");
}
