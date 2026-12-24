#![allow(clippy::too_many_lines)] // Integration scenarios keep setup and assertions together.
//! Sampling cadence, power backoff and dashboard interest.

#![allow(clippy::unwrap_used)]

mod common;

use common::*;
use statglass_collect::{Cadence, Interest};
use statglass_engine::BusMsg;
use statglass_schema::Module;
use std::sync::Arc;
use std::time::Duration;

#[test]
fn backs_off_on_battery_and_low_power_mode() {
    let (collectors, _, _) = cpu_and_loadavg();
    let mut h = Harness::new("backoff", collectors, &settings_all_on());
    h.visible();
    h.ticks(1);
    assert_eq!(h.clock.period(), Some(Duration::from_secs(1)));
    h.power.set(|p| p.on_battery = true);
    h.ticks(1);
    assert_eq!(h.clock.period(), Some(Duration::from_secs(2)));
    let st = h.ctl.status();
    assert!(st.backed_off && st.on_battery);
    assert_eq!(st.interval_ms, 2_000);

    // Battery slowdown off: back to the user's interval; Low Power Mode still backs off.
    let mut s = settings_all_on();
    s.sampling.slow_on_battery = false;
    h.ctl.apply_settings(&s);
    h.pump();
    assert_eq!(h.clock.period(), Some(Duration::from_secs(1)));
    h.power.set(|p| p.low_power_mode = true);
    h.ticks(1);
    assert_eq!(h.clock.period(), Some(Duration::from_secs(2)));

    // The back-off doubles the user's interval, up to the longest one offered.
    for (user, backed_off) in [(5_000, 10_000), (30_000, 60_000), (60_000, 60_000)] {
        s.sampling.interval_ms = user;
        h.ctl.apply_settings(&s);
        h.pump();
        assert_eq!(h.clock.period(), Some(Duration::from_millis(backed_off)));
        assert_eq!(u64::from(h.ctl.status().interval_ms), backed_off);
    }

    // Display sleep is a flag, not a back-off.
    h.power.set(|p| {
        p.low_power_mode = false;
        p.display_asleep = true;
    });
    h.ticks(1);
    let st = h.ctl.status();
    assert!(st.display_idle && !st.backed_off);
}

/// The tick the engine runs at is `effective_interval_ms` for every setting and power
/// state, the function the generated sampling plans are built from (D-092).
#[test]
fn engine_ticks_at_effective_interval_ms() {
    let (collectors, _, _) = cpu_and_loadavg();
    let mut h = Harness::new("plans", collectors, &settings_all_on());
    h.visible();
    h.ticks(1);
    for interval in statglass_schema::settings::SamplingSettings::INTERVALS_MS {
        for bits in 0..16u8 {
            let [slow, perf, battery, lpm] = [0, 1, 2, 3].map(|b| bits & (1 << b) != 0);
            let mut s = settings_all_on();
            s.sampling.interval_ms = interval;
            s.sampling.slow_on_battery = slow;
            s.sampling.performance_mode = perf;
            h.ctl.apply_settings(&s);
            h.power.set(|p| {
                p.on_battery = battery;
                p.low_power_mode = lpm;
            });
            h.ticks(1);
            let power = statglass_engine::PowerState {
                on_battery: battery,
                low_power_mode: lpm,
                ..Default::default()
            };
            let want = statglass_engine::effective_interval_ms(interval, slow, perf, power);
            assert_eq!(
                h.ctl.status().interval_ms,
                want,
                "{interval} slow {slow} perf {perf} battery {battery} lpm {lpm}"
            );
            assert_eq!(
                h.clock.period(),
                Some(Duration::from_millis(u64::from(want)))
            );
        }
    }
}

#[test]
fn process_interest_switches_adaptive_cadence() {
    let (procs, ph) = fake(
        "processes",
        Cadence::Adaptive {
            idle_ms: 10_000,
            interest: Interest::Processes,
        },
        &[Module::Cpu],
        &["self.cpu"],
    );
    ph.0.lock().unwrap().processes = 40;
    let mut h = Harness::new("interest", vec![procs], &settings_all_on());
    h.visible();
    h.ticks(20);
    assert_eq!(ph.samples(), 2, "every 10 ticks when nobody looks");
    h.ctl.set_process_interest(Some(0));
    assert_eq!(h.ctl.process_interest(), Some(0));
    h.drain();
    h.ticks(5);
    assert_eq!(
        ph.samples(),
        7,
        "every tick while a window wants every sample"
    );
    let batches = h
        .drain()
        .into_iter()
        .filter(|m| matches!(m, BusMsg::Processes(_)))
        .count();
    assert_eq!(batches, 5);
    // The Overview asks for a batch every 3 s: the collector runs at that period.
    h.ctl.set_process_interest(Some(3_000));
    h.ticks(9);
    assert_eq!(ph.samples(), 10, "every third tick");
    h.ctl.set_process_interest(None);
    assert_eq!(h.ctl.process_interest(), None);

    // Store snapshots stay at one per 10 s with the top 30.
    let mut r = h.reader();
    let at = r.processes_at(h.host, T0 + 21_000).unwrap().unwrap();
    assert_eq!(at.rows.len(), 30);
    assert_eq!(&*at.rows[0].name, "proc39", "sorted by CPU");
}

/// Performance mode (D-088) with a window showing detail: processes run every 30 s
/// while no window wants them, temperatures keep their 5 s period (the window shows
/// them), a window gets process rows at most every 2 s, the battery back-off applies
/// even with the setting off, and Low Power Mode turns it all on without the setting,
/// and the status says why. With nothing on screen the background slows the same
/// cadences without the mode (D-094).
#[test]
fn performance_mode_slows_cadences_and_follows_low_power_mode() {
    use statglass_schema::PerformanceReason;
    let (procs, ph) = fake(
        "processes",
        Cadence::Adaptive {
            idle_ms: 10_000,
            interest: Interest::Processes,
        },
        &[Module::Cpu],
        &["self.cpu"],
    );
    let (temps, th) = fake(
        "hid.thermal",
        Cadence::Every(5_000),
        &[Module::Sensors],
        &["thermal.cpu"],
    );
    let mut s = settings_all_on();
    s.sampling.slow_on_battery = false;
    // The menu bar shows watts, not a temperature.
    s.menu_bar.readouts.temperature = false;
    s.menu_bar.readouts.power = true;
    let mut h = Harness::new("performance", vec![procs, temps], &s);
    h.visible();
    h.ticks(60);
    assert_eq!(
        (ph.samples(), th.samples()),
        (6, 12),
        "10 s and 5 s when off"
    );
    assert_eq!(h.ctl.status().performance, PerformanceReason::Off);

    s.sampling.performance_mode = true;
    h.ctl.apply_settings(&s);
    h.pump();
    assert_eq!(h.ctl.status().performance, PerformanceReason::Setting);
    let (p0, t0) = (ph.samples(), th.samples());
    h.ticks(60);
    assert_eq!(ph.samples() - p0, 2, "every 30 s");
    assert_eq!(
        th.samples() - t0,
        12,
        "a window shows temperatures: every 5 s"
    );

    // A window asking for every tick gets every other one.
    h.ctl.set_process_interest(Some(0));
    let p1 = ph.samples();
    h.ticks(10);
    assert_eq!(ph.samples() - p1, 5, "every 2 s");
    h.ctl.set_process_interest(None);

    // The battery back-off applies although `slow_on_battery` is off.
    h.power.set(|p| p.on_battery = true);
    h.ticks(1);
    assert_eq!(h.clock.period(), Some(Duration::from_secs(2)));

    // Low Power Mode alone: on, and the status says why.
    s.sampling.performance_mode = false;
    h.ctl.apply_settings(&s);
    h.pump();
    assert_eq!(h.clock.period(), Some(Duration::from_secs(1)));
    assert_eq!(h.ctl.status().performance, PerformanceReason::Off);
    h.power.set(|p| p.low_power_mode = true);
    h.ticks(1);
    assert_eq!(h.ctl.status().performance, PerformanceReason::LowPowerMode);
    h.power.set(|p| p.low_power_mode = false);
    h.ticks(1);
    assert_eq!(h.ctl.status().performance, PerformanceReason::Off);
}

/// The background (D-094): with no window showing detail the base tick is 2 s,
/// processes run every 30 s and the temperature collectors every 10 s, a temperature in
/// the menu bar included, without Performance mode. The battery back-off does not stack
/// on it, the status says backgrounded and not backed off, and a window gets the 1 s
/// tick and the normal periods as soon as its detail interest is acknowledged.
#[test]
fn the_background_slows_the_tick_processes_and_temperatures() {
    let (procs, ph) = fake(
        "processes",
        Cadence::Adaptive {
            idle_ms: 10_000,
            interest: Interest::Processes,
        },
        &[Module::Cpu],
        &["self.cpu"],
    );
    let (temps, th) = fake(
        "hid.thermal",
        Cadence::Every(5_000),
        &[Module::Sensors],
        &["thermal.cpu"],
    );
    let mut s = settings_all_on();
    s.menu_bar.readouts.temperature = true;
    let mut h = Harness::new("background", vec![procs, temps], &s);
    assert_eq!(h.clock.period(), Some(Duration::from_secs(2)));
    let st = h.ctl.status();
    assert_eq!(st.interval_ms, 2_000);
    assert!(st.backgrounded && !st.backed_off, "{st:?}");
    h.ticks(30);
    assert_eq!(
        (ph.samples(), th.samples()),
        (2, 6),
        "60 s: processes every 30 s, temperatures every 10 s"
    );

    // On battery the back-off's 2 s is the background tick: they do not stack.
    h.power.set(|p| p.on_battery = true);
    h.ticks(1);
    assert_eq!(h.clock.period(), Some(Duration::from_secs(2)));
    assert!(h.ctl.status().backed_off);
    h.power.set(|p| p.on_battery = false);
    h.ticks(1);
    assert!(!h.ctl.status().backed_off);

    // A window opens: the status has the 1 s tick before the ack.
    let ack = h.ctl.set_detail_interest(true).expect("crossed from zero");
    h.pump();
    assert!(ack.try_recv().is_ok(), "acknowledged once applied");
    let st = h.ctl.status();
    assert_eq!(st.interval_ms, 1_000);
    assert!(!st.backgrounded, "{st:?}");
    assert_eq!(h.clock.period(), Some(Duration::from_secs(1)));
    assert!(
        h.ctl.set_detail_interest(true).is_none(),
        "a second window does not cross"
    );
    let (p0, t0) = (ph.samples(), th.samples());
    h.ticks(20);
    assert_eq!(
        (ph.samples() - p0, th.samples() - t0),
        (2, 4),
        "processes every 10 s, temperatures every 5 s"
    );

    // Both windows close: back to the background.
    assert!(h.ctl.set_detail_interest(false).is_none());
    assert!(
        h.ctl.set_detail_interest(false).is_some(),
        "crossed to zero"
    );
    h.pump();
    assert!(h.ctl.status().backgrounded);
    assert_eq!(h.clock.period(), Some(Duration::from_secs(2)));
}

/// A window opening while paused re-chooses the tick without starting the ticker;
/// resuming starts it at the visible tick.
#[test]
fn a_window_opening_while_paused_resumes_on_the_visible_tick() {
    let (c, _) = fake("c", Cadence::EveryTick, &[Module::Cpu], &["cpu.total"]);
    let mut h = Harness::new("detail-paused", vec![c], &settings_all_on());
    h.ticks(2);
    h.ctl.set_paused(true);
    h.pump();
    assert_eq!(h.clock.period(), None, "paused");
    let ack = h.ctl.set_detail_interest(true).expect("crossed from zero");
    h.pump();
    assert!(ack.try_recv().is_ok());
    assert_eq!(h.ctl.status().interval_ms, 1_000);
    assert_eq!(h.clock.period(), None, "still paused");
    h.ctl.set_paused(false);
    h.pump();
    assert_eq!(h.clock.period(), Some(Duration::from_secs(1)));
}

/// At an interval the background does not slow, a window opening changes only
/// `backgrounded`; the status still goes out so the tray paces for a window.
#[test]
fn a_window_opening_publishes_the_status_when_the_tick_stays() {
    let (c, _) = fake("c", Cadence::EveryTick, &[Module::Cpu], &["cpu.total"]);
    let mut s = settings_all_on();
    s.sampling.interval_ms = 5_000;
    let mut h = Harness::new("detail-same-tick", vec![c], &s);
    h.ticks(2);
    h.drain();
    let _ack = h.ctl.set_detail_interest(true).expect("crossed from zero");
    h.pump();
    let statuses: Vec<_> = h
        .drain()
        .into_iter()
        .filter_map(|m| match m {
            BusMsg::Status(st) => Some((st.interval_ms, st.backgrounded)),
            _ => None,
        })
        .collect();
    assert_eq!(statuses.last(), Some(&(5_000, false)), "{statuses:?}");
    assert_eq!(h.clock.period(), Some(Duration::from_secs(5)));
}

/// A window that opens more than a second after the last background tick, with the
/// next 1 s boundary more than half a second away, gets a sample at once. Right after
/// a tick, close to the next boundary, or with a tick already queued, it waits.
#[test]
fn a_window_opening_on_a_stale_frame_samples_at_once() {
    let (cpu, ch) = fake("cpu", Cadence::EveryTick, &[Module::Cpu], &["cpu.total"]);
    let mut h = Harness::new("open-sample", vec![cpu], &settings_all_on());
    let open = |h: &mut Harness| {
        let before = ch.samples();
        drop(h.ctl.set_detail_interest(true));
        h.pump();
        let sampled = ch.samples() - before;
        drop(h.ctl.set_detail_interest(false));
        h.pump();
        sampled
    };
    h.ticks(2);
    assert_eq!(open(&mut h), 0, "the last sample is fresh");
    h.clock.advance(Duration::from_millis(1_200));
    assert_eq!(open(&mut h), 1, "1.2 s old, the next boundary 0.8 s away");
    h.ticks(1);
    h.clock.advance(Duration::from_millis(1_700));
    assert_eq!(open(&mut h), 0, "the next boundary is 0.3 s away");
    h.ticks(1);
    h.clock.advance(Duration::from_millis(1_200));
    // The ticker's tick is queued behind the command: it is the fresh sample.
    drop(h.ctl.set_detail_interest(true));
    let before = ch.samples();
    assert!(h.clock.tick());
    h.pump();
    assert_eq!(ch.samples() - before, 1, "one sample, the queued tick");
    let frames = h.frames();
    assert!(
        frames.windows(2).all(|w| w[0].ts_ms < w[1].ts_ms),
        "no frame out of order"
    );
}

/// History holds (D-092) cover the slowest base tick the series was sampled at: the
/// background's 2 s, or the battery back-off when that is slower (D-094).
#[test]
fn history_holds_cover_the_background_tick() {
    let (collectors, _) = three_periods();
    let mut h = Harness::new("history-holds-bg", collectors, &at_interval(500));
    h.ticks(2);
    let now = h.clock.now().wall_ms;
    let hold = |h: &Harness, bucket: i64| {
        h.live
            .history_hold_ms(&key("cpu.total"), bucket, now - 3_600_000)
    };
    assert_eq!(hold(&h, 1_000), 5_000, "0.5 s, but 2 s in the background");
    h.ctl.apply_settings(&at_interval(5_000));
    h.pump();
    h.ticks(2);
    let now = h.clock.now().wall_ms;
    let hold = |bucket: i64| {
        h.live
            .history_hold_ms(&key("cpu.total"), bucket, now - 1_000)
    };
    assert_eq!(hold(1_000), 25_000, "5 s backed off to 10 s");
}

/// Pause and sleep release the on-demand collectors (D-082) even though the window that
/// wants them stays open: no tick comes while paused or asleep, so the tick loop's own
/// release never runs. After resuming the first sample is a fresh baseline.
#[test]
fn pause_and_sleep_release_on_demand_collectors() {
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
    let (net, nh) = fake_net();
    let (gpu, gh) = fake_gpu();
    let mut h = Harness::new("on-demand-pause", vec![procs, net, gpu], &settings_all_on());
    let state = |s: &Arc<std::sync::Mutex<FakeNetState>>| {
        let s = s.lock().unwrap();
        (s.samples, s.releases, s.open)
    };
    h.ctl.set_process_interest(Some(0));
    h.ctl.set_network_process_interest(true);
    h.ctl.set_gpu_process_interest(true);
    h.ticks(3);
    assert_eq!(state(&nh), (3, 0, true));
    assert_eq!(state(&gh), (3, 0, true));

    h.ctl.set_paused(true);
    h.pump();
    assert_eq!(state(&nh), (3, 1, false), "paused: released");
    assert_eq!(state(&gh), (3, 1, false), "paused: released");

    h.ctl.set_paused(false);
    h.pump();
    h.ticks(2);
    assert_eq!(state(&nh), (5, 1, true), "sampling again, from a baseline");

    let ack = h.power.will_sleep(h.clock.now());
    h.pump();
    assert!(ack.recv_timeout(Duration::from_secs(1)).is_ok());
    assert_eq!(state(&nh), (5, 2, false), "asleep: released");
    assert_eq!(state(&gh), (5, 2, false), "asleep: released");

    h.clock.advance(Duration::from_secs(60));
    h.power.did_wake(h.clock.now());
    h.pump();
    h.ticks(1);
    assert_eq!(state(&nh), (6, 2, true));
}

#[test]
fn detail_interest_switches_ioreport_between_tray_and_window_rates() {
    let (ior, ih) = fake(
        "ioreport",
        Cadence::Adaptive {
            idle_ms: 10_000,
            interest: Interest::Detail,
        },
        &[Module::Cpu],
        &["cpu.cluster.freq{cluster=P0}"],
    );
    let mut h = Harness::new("detail", vec![ior], &settings_all_on());
    // In the background the tick is 2 s (D-094).
    h.ticks(15);
    assert_eq!(ih.samples(), 3, "tray-only: every 10 s");
    // Process interest is a different interest.
    h.ctl.set_process_interest(Some(0));
    h.ticks(5);
    assert_eq!(ih.samples(), 4);
    h.ctl.set_detail_interest(true);
    assert_eq!(h.ctl.detail_interest(), 1);
    h.ticks(5);
    assert_eq!(
        ih.samples(),
        9,
        "a window shows detail: every tick, from the next tick"
    );
    h.ctl.set_detail_interest(false);
    h.ctl.set_detail_interest(false);
    assert_eq!(h.ctl.detail_interest(), 0, "saturates at zero");
    h.ticks(10);
    assert_eq!(ih.samples(), 10, "back to every 10 s");
    // In tray-only mode the held value covers 2.5 x 10 s.
    let held: Vec<f32> = h
        .frames()
        .iter()
        .map(|f| value(f, "cpu.cluster.freq{cluster=P0}", true))
        .collect();
    assert!(held.iter().all(|v| !v.is_nan()), "{held:?}");
}

#[test]
fn live_collectors_run_every_tick_only_while_a_window_or_the_menu_bar_shows_them() {
    // D-067: the network collector, hidden from the menu bar by default.
    let (net, nh) = fake(
        "network",
        statglass_collect::LIVE_OR_IDLE,
        &[Module::Network],
        &["net.rx{iface=en0}"],
    );
    // The CPU collector, drawn in the menu bar by default.
    let (cpu, ch) = fake(
        "cpu",
        statglass_collect::LIVE_OR_IDLE,
        &[Module::Cpu],
        &["cpu.total"],
    );
    let mut s = settings_all_on();
    let mut h = Harness::new("live", vec![net, cpu], &s);
    // In the background the tick is 2 s (D-094): 20 s.
    h.ticks(10);
    assert_eq!(nh.samples(), 2, "nothing shows network: every 10 s");
    assert_eq!(ch.samples(), 10, "the menu bar shows CPU: every tick");

    // Process interest alone (a window streaming only the process table) is not Live.
    h.ctl.set_process_interest(Some(0));
    h.ticks(5);
    assert_eq!(nh.samples(), 3);
    h.ctl.set_process_interest(None);

    // A visible window with a stream shows everything.
    h.ctl.set_detail_interest(true);
    h.ticks(5);
    assert_eq!(nh.samples(), 8, "a window is open: every tick");
    h.ctl.set_detail_interest(false);
    h.ticks(10);
    assert_eq!(nh.samples(), 9, "window closed: back to every 10 s");

    // The menu bar gains network and drops CPU.
    s.menu_bar.readouts.network = true;
    s.menu_bar.bars.cpu = false;
    h.ctl.apply_settings(&s);
    h.pump();
    let (n0, c0) = (nh.samples(), ch.samples());
    h.ticks(10);
    assert_eq!(
        nh.samples() - n0,
        10,
        "the menu bar shows network: every tick"
    );
    assert_eq!(ch.samples() - c0, 2, "CPU left the menu bar: every 10 s");

    // Between samples the menu bar's value is held, so the idle module still draws.
    let held: Vec<f32> = h
        .frames()
        .iter()
        .map(|f| value(f, "cpu.total", true))
        .collect();
    assert!(held.iter().all(|v| !v.is_nan()), "{held:?}");
}

#[test]
fn a_collector_with_no_series_is_still_sampled() {
    // The processes collector probes Supported with no series: process rows are not
    // series. It used to be left inactive, so no process rows ever reached the bus.
    let (procs, ph) = fake(
        "processes",
        Cadence::Adaptive {
            idle_ms: 10_000,
            interest: Interest::Processes,
        },
        &[],
        &[],
    );
    ph.0.lock().unwrap().processes = 3;
    let (cpu, _) = fake("cpu", Cadence::EveryTick, &[Module::Cpu], &["cpu.total"]);
    let mut h = Harness::new("no-series", vec![procs, cpu], &settings_all_on());
    h.visible();
    h.ticks(11);
    assert_eq!(ph.samples(), 2);
    let batches = h
        .drain()
        .into_iter()
        .filter(|m| matches!(m, BusMsg::Processes(_)))
        .count();
    assert_eq!(batches, 2);

    // A series-less collector of a switched-off module is not sampled.
    let (gpu, gh) = fake("gpu-clients", Cadence::EveryTick, &[Module::Gpu], &[]);
    let mut off = settings_all_on();
    off.modules.get_mut(&Module::Gpu).unwrap().enabled = false;
    let mut h = Harness::new("no-series-off", vec![gpu], &off);
    h.visible();
    h.ticks(3);
    assert_eq!(gh.samples(), 0);
}
