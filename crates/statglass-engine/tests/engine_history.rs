#![allow(clippy::too_many_lines)] // Integration scenarios keep setup and assertions together.
//! History buckets, sleep gaps and queries against pending rows.

#![allow(clippy::unwrap_used)]

mod common;

use common::*;
use statglass_collect::{Cadence, Interest};
use statglass_engine::BusMsg;
use statglass_schema::{GapReason, Module, SyncKinds, Tier};
use statglass_store::{CursorRead, PageRow};
use std::time::Duration;

#[test]
fn buckets_close_on_wall_clock_boundaries_and_ignore_held_values() {
    let (collectors, _, _) = cpu_and_loadavg();
    let mut h = Harness::new("buckets", collectors, &settings_all_on());
    h.visible();
    // Tick n lands at T0 + (n + 1) s. Bucket [T0, T0+10s) holds n = 0..=8, the next
    // n = 9..=18; n = 19 at T0 + 20 s closes the second.
    h.ticks(20);
    let (rows, layouts) = s10_rows(&h);
    assert_eq!(rows.len(), 2, "{rows:?}");
    assert_eq!(rows[0].bucket_ts, T0);
    assert_eq!(rows[1].bucket_ts, T0 + 10_000);
    let series = &layouts[rows[0].layout_no as usize];
    let total = series.iter().position(|s| s == "cpu.total").unwrap();
    let load = series
        .iter()
        .position(|s| s == "cpu.loadavg{window=1}")
        .unwrap();
    let stats = |row: &PageRow, i: usize| row.stats[i * 3..i * 3 + 3].to_vec();
    assert_eq!(stats(&rows[0], total), vec![0.0, 8.0, 4.0]);
    assert_eq!(stats(&rows[1], total), vec![9.0, 18.0, 13.5]);
    // Load average was measured at n = 0, 5 and n = 10, 15 only. Held values would pull
    // the average to (0*5 + 5*4) / 9 instead.
    assert_eq!(stats(&rows[0], load), vec![0.0, 5.0, 2.5]);
    assert_eq!(stats(&rows[1], load), vec![10.0, 15.0, 12.5]);

    // The M1 row closes at the minute boundary: n = 59 lands at T0 + 60 s.
    h.ticks(40);
    let mut r = h.reader();
    let CursorRead::Page(m1) = r
        .read_after(h.host, Tier::M1, None, 100, SyncKinds::ALL)
        .unwrap()
    else {
        panic!()
    };
    assert_eq!(m1.rows.len(), 1);
    assert_eq!(m1.rows[0].bucket_ts, T0);
}

#[test]
fn layout_change_mid_bucket_writes_one_row_per_layout() {
    let (disk, dh) = fake(
        "disk",
        Cadence::EveryTick,
        &[Module::Disk],
        &["disk.read{dev=disk0}"],
    );
    let mut h = Harness::new("layout-change", vec![disk], &settings_all_on());
    h.ticks(3); // T0+1..3 s, layout 1
    dh.set_keys(&["disk.read{dev=disk0}", "disk.read{dev=disk4}"]);
    h.ctl.reprobe(&[Module::Disk]);
    h.pump();
    h.ticks(4); // T0+4..7 s, layout 2
    let msgs = h.drain();
    let l2 = msgs
        .iter()
        .position(|m| matches!(m, BusMsg::Layout(l) if l.layout_no == 2))
        .expect("layout 2 published");
    let first_l2_frame = msgs
        .iter()
        .position(|m| matches!(m, BusMsg::Frame(f) if f.layout.layout_no == 2))
        .unwrap();
    assert!(l2 < first_l2_frame);
    assert!(
        msgs.iter()
            .any(|m| matches!(m, BusMsg::Caps(c) if c.revision == 2)),
        "series count changed: new capabilities revision"
    );

    h.ticks(4); // crosses T0 + 10 s
    let (rows, layouts) = s10_rows(&h);
    let first: Vec<_> = rows.iter().filter(|r| r.bucket_ts == T0).collect();
    assert_eq!(first.len(), 2, "one row per layout in the same bucket");
    let lens: Vec<usize> = first
        .iter()
        .map(|r| layouts[r.layout_no as usize].len())
        .collect();
    assert_eq!(lens, vec![1, 2]);
    // The old layout's row holds only its own ticks (n 0..=2).
    assert_eq!(first[0].stats, vec![0.0, 2.0, 1.0]);

    // Backfill splits at the layout change.
    let segs = h.live.backfill(0);
    let shape: Vec<_> = segs
        .iter()
        .map(|s| (s.layout.layout_no, s.rows.len()))
        .collect();
    assert_eq!(shape, vec![(1, 3), (2, 8)]);
}

#[test]
fn sleep_gap_spans_the_continuous_clock() {
    let (collectors, fast, _) = cpu_and_loadavg();
    let mut h = Harness::new("sleep", collectors, &settings_all_on());
    h.ticks(4); // last tick at T0 + 4 s
    let slept_at = h.clock.now();
    let ack = h.power.will_sleep(slept_at);
    h.pump();
    assert!(
        ack.recv_timeout(Duration::from_secs(1)).is_ok(),
        "engine acks after flushing"
    );
    assert!(!h.clock.is_running(), "ticker stopped for sleep");
    assert!(h.ctl.status().asleep);
    // The partial bucket was flushed before sleeping.
    let (rows, _) = s10_rows(&h);
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].bucket_ts, T0);
    let open = gaps(&h);
    assert_eq!(open.len(), 1);
    assert_eq!(open[0].reason, GapReason::Sleep);
    assert_eq!(open[0].end_ms, None);

    // Five minutes asleep; NTP steps the wall clock 30 s forward on wake.
    h.clock.advance(Duration::from_secs(300));
    h.clock.jump_wall(30_000);
    let probes_before = fast.probes();
    h.power.did_wake(h.clock.now());
    h.pump();
    assert!(h.clock.is_running(), "ticker restarted");
    let g = gaps(&h);
    assert_eq!(g[0].reason, GapReason::Sleep);
    assert_eq!(g[0].start_ms, slept_at.wall_ms);
    assert_eq!(
        g[0].end_ms,
        Some(slept_at.wall_ms + 300_000),
        "span from the continuous clock, not the stepped wall clock"
    );
    h.ticks(2);
    assert!(fast.probes() > probes_before, "re-probed after wake");
    // The 30 s the wall clock jumped is a `clock_changed` gap right after the sleep gap
    // (D-064), so the timeline has no unexplained hole; no stall gap after a real wake.
    let g = gaps(&h);
    assert_eq!(g.len(), 2, "{g:?}");
    assert_eq!(g[1].reason, GapReason::ClockChanged);
    assert_eq!(g[1].start_ms, slept_at.wall_ms + 300_000);
    assert_eq!(g[1].end_ms, Some(slept_at.wall_ms + 330_000));
}

#[test]
fn sleep_inside_a_bucket_does_not_lose_the_first_half() {
    let (collectors, _, _) = cpu_and_loadavg();
    let mut h = Harness::new("sleep-short", collectors, &settings_all_on());
    h.visible();
    h.ticks(3); // n 0..=2 at T0 + 1..3 s
    let at = h.clock.now();
    let _ack = h.power.will_sleep(at);
    h.pump();
    h.clock.advance(Duration::from_secs(2));
    h.power.did_wake(h.clock.now());
    h.pump();
    // Wake at T0 + 5 s; ticks resume at T0 + 6..11 s: n 3..=6 complete the first
    // bucket, n 7 at T0 + 10 s closes it.
    h.ticks(6);
    let (rows, layouts) = s10_rows(&h);
    let total = layouts[rows[0].layout_no as usize]
        .iter()
        .position(|s| s == "cpu.total")
        .unwrap();
    assert_eq!(rows[0].bucket_ts, T0);
    assert_eq!(
        rows[0].stats[total * 3..total * 3 + 3],
        [0.0, 6.0, 3.0],
        "the flushed partial row was replaced by the full bucket"
    );
}

/// Issue #16: a hole with no sleep event is a stall of an awake host (Linux has no sleep
/// source at all), never `sleep`.
#[test]
fn ticks_held_without_a_sleep_event_become_a_stalled_gap() {
    let (collectors, _, _) = cpu_and_loadavg();
    let mut h = Harness::new("stall", collectors, &settings_all_on());
    h.visible();
    h.ticks(2); // last at T0 + 2 s
    h.clock.advance(Duration::from_secs(60));
    h.ticks(1); // T0 + 63 s
    let g = gaps(&h);
    assert_eq!(g.len(), 1);
    assert_eq!(g[0].reason, GapReason::Stalled);
    assert_eq!(g[0].start_ms, T0 + 3_000);
    assert_eq!(g[0].end_ms, Some(T0 + 63_000));
}

#[test]
fn half_second_interval_keeps_wall_clock_periods() {
    let (collectors, [fast, slow, cap]) = three_periods();
    let mut h = Harness::new("interval-500", collectors, &at_interval(500));
    h.visible();
    assert_eq!(h.clock.period(), Some(Duration::from_millis(500)));
    // 130 ticks = 65 s.
    h.ticks(130);
    assert_eq!(fast.samples(), 130, "every tick");
    assert_eq!(slow.samples(), 13, "every 5 s, not every 5 ticks");
    assert_eq!(cap.samples(), 2, "every 60 s, not every 60 ticks");
    let frames = h.frames();
    // The 5 s series is held between samples (2.5 x 5 s), never stale here.
    assert!(
        frames
            .iter()
            .all(|f| !value(f, "cpu.loadavg{window=1}", true).is_nan())
    );
    let (rows, _) = s10_rows(&h);
    assert_eq!(rows.len(), 6, "T0+0.5 s to T0+65 s closes six 10 s buckets");
    assert_eq!(m1_rows(&h).len(), 1);
    assert!(gaps(&h).is_empty());
}

#[test]
fn thirty_second_interval_fills_m1_and_leaves_s10_holes_without_gaps() {
    let (collectors, [fast, slow, cap]) = three_periods();
    let mut h = Harness::new("interval-30s", collectors, &at_interval(30_000));
    assert_eq!(h.clock.period(), Some(Duration::from_secs(30)));
    // 10 ticks: T0 + 30 s .. T0 + 300 s.
    h.ticks(10);
    assert_eq!(fast.samples(), 10);
    assert_eq!(slow.samples(), 10, "a 5 s period at 30 s is every tick");
    assert_eq!(
        cap.samples(),
        5,
        "a 60 s period at 30 s is every other tick"
    );
    let frames = h.frames();
    for f in &frames {
        // Held for 2.5 x max(period, interval): the 60 s series covers its off ticks,
        // the fast one is current for 75 s.
        assert!(!value(f, "disk.free{vol=/}", true).is_nan());
        assert!(!value(f, "cpu.total", true).is_nan());
    }
    // S10: one row per tick (bucket with a sample); the two buckets in between have no
    // sample, which is "no sample", never a gap row.
    let (rows, _) = s10_rows(&h);
    assert_eq!(rows.len(), 9, "the tenth tick's bucket is still open");
    let ts: Vec<i64> = rows.iter().map(|r| r.bucket_ts - T0).collect();
    assert_eq!(ts[..3], [30_000, 60_000, 90_000]);
    assert!(
        gaps(&h).is_empty(),
        "no gap for an interval longer than 10 s"
    );
    // M1: minute 0 has the T0+30 s tick, minutes 1 to 4 two ticks each; minute 5 is open.
    let m1 = m1_rows(&h);
    assert_eq!(m1.len(), 5, "{m1:?}");
    assert_eq!(m1[0].bucket_ts, T0);
}

#[test]
fn sixty_second_interval_fills_m1_once_a_minute() {
    let (collectors, [fast, slow, cap]) = three_periods();
    let mut h = Harness::new("interval-60s", collectors, &at_interval(60_000));
    assert_eq!(h.clock.period(), Some(Duration::from_secs(60)));
    h.ticks(10); // T0 + 1 min .. T0 + 10 min
    assert_eq!(
        (fast.samples(), slow.samples(), cap.samples()),
        (10, 10, 10)
    );
    let m1 = m1_rows(&h);
    assert_eq!(m1.len(), 9, "every closed minute has its one sample");
    assert!(m1.iter().all(|r| !r.stats[0].is_nan()));
    let (s10, _) = s10_rows(&h);
    assert_eq!(
        s10.len(),
        9,
        "one S10 row per minute, five empty buckets between"
    );
    assert!(gaps(&h).is_empty(), "no gap rows, and no stall gap at 60 s");

    // A series that stops arriving still turns into a gap in held: 2.5 x 60 s.
    fast.set_emit(false);
    h.drain();
    h.ticks(3);
    let held: Vec<f32> = h
        .frames()
        .iter()
        .map(|f| value(f, "cpu.total", true))
        .collect();
    assert!(!held[0].is_nan() && !held[1].is_nan(), "{held:?}");
    assert!(held[2].is_nan(), "third missed sample is a gap: {held:?}");
}

#[test]
fn a_minute_where_a_collector_speeds_up_weighs_samples_by_their_span() {
    // `cpu.total` is a span mean (D-090): every 10 s with nothing shown, every tick
    // once a window shows detail.
    let (ior, _) = fake(
        "ioreport",
        Cadence::Adaptive {
            idle_ms: 10_000,
            interest: Interest::Detail,
        },
        &[Module::Cpu],
        &["cpu.total"],
    );
    let mut h = Harness::new("span-weighted", vec![ior], &settings_all_on());
    // In the background tick n lands at T0 + 2(n + 1) s and reads n. Idle reads: n = 0, 5
    // and 10, at T0 + 2, 12 and 22 s.
    h.ticks(12);
    h.visible();
    // Every 1 s tick from T0 + 25 s: n = 12..=46; n = 47 at T0 + 60 s closes the minute.
    h.ticks(36);
    let rows = m1_rows(&h);
    assert_eq!(rows.len(), 1);
    let [min, max, avg] = cpu_total(&h, &rows[0]);
    assert_eq!((min, max), (0.0, 46.0));
    // n = 0 covers its period (10 s), n = 5 and 10 cover 10 s each, n = 12 the 3 s since
    // n = 10, and n = 13..=46 (summing to 1003) one second each. Count-weighted it would
    // be (0 + 5 + 10 + 12 + 1003) / 38 = 27.1.
    let want = (5.0 * 10_000.0 + 10.0 * 10_000.0 + 12.0 * 3_000.0 + 1003.0 * 1_000.0)
        / (30_000.0 + 3_000.0 + 34_000.0);
    assert!((avg - want).abs() < 1e-3, "avg {avg}, want {want}");
}

#[test]
fn a_minute_where_a_collector_slows_down_weighs_samples_by_their_span() {
    let (ior, ih) = fake(
        "ioreport",
        Cadence::Adaptive {
            idle_ms: 10_000,
            interest: Interest::Detail,
        },
        &[Module::Cpu],
        &["cpu.total"],
    );
    let mut h = Harness::new("span-weighted-slow", vec![ior], &settings_all_on());
    // Tick n lands at T0 + (n + 1) s and reads n: every tick for n = 0..=29, then idle in
    // the background, on 2 s ticks.
    h.visible();
    let mut sampled = Vec::new();
    for n in 0.. {
        if n == 30 {
            h.ctl.set_detail_interest(false);
        }
        let before = ih.samples();
        h.tick();
        let at = h.clock.now().wall_ms;
        if at >= T0 + 60_000 {
            break;
        }
        if ih.samples() > before {
            sampled.push((f64::from(n), at));
        }
    }
    let idle: Vec<i64> = sampled
        .iter()
        .map(|&(_, at)| at)
        .filter(|&at| at > T0 + 30_000)
        .collect();
    assert!(
        idle.windows(2).all(|w| w[1] - w[0] >= 10_000) && !idle.is_empty(),
        "idle reads are 10 s apart: {idle:?}"
    );
    let rows = m1_rows(&h);
    assert_eq!(rows.len(), 1);
    let [_, _, avg] = cpu_total(&h, &rows[0]);
    // Each value covers the time since the previous read; n = 0 its period, 1 s.
    let (mut sum, mut weight, mut prev) = (0.0, 0.0, T0);
    for &(n, at) in &sampled {
        let span = (at - prev) as f64;
        sum += n * span;
        weight += span;
        prev = at;
    }
    let want = (sum / weight) as f32;
    assert!((avg - want).abs() < 1e-3, "avg {avg}, want {want}");
}

#[test]
fn a_read_without_a_value_moves_the_span_of_the_next_one() {
    // A rate collector that drops one value (a counter reset, an implausible rate): the
    // next value covers one period since that read, not two.
    let (fast, fh) = fake("fast", Cadence::EveryTick, &[Module::Cpu], &["cpu.total"]);
    let mut h = Harness::new("span-after-skip", vec![fast], &settings_all_on());
    h.visible();
    h.ticks(30);
    fh.set_emit(false);
    h.tick();
    fh.set_emit(true);
    // n = 31..=58, and n = 59 at T0 + 60 s closes the minute.
    h.ticks(29);
    let rows = m1_rows(&h);
    assert_eq!(rows.len(), 1);
    let [_, _, avg] = cpu_total(&h, &rows[0]);
    // Every value weighs 1 s: the plain mean of 0..=58 without 30.
    let want = ((0..=58).sum::<i32>() - 30) as f32 / 58.0;
    assert!((avg - want).abs() < 1e-3, "avg {avg}, want {want}");
}

#[test]
fn history_answers_through_now_from_the_rows_the_writer_has_not_committed() {
    let (collectors, _, _) = cpu_and_loadavg();
    let mut h = Harness::new("through-now", collectors, &settings_all_on());
    h.visible();
    // n = 0..=24: buckets T0 (n 0..=8) and T0 + 10 s (n 9..=18) closed, T0 + 20 s open.
    h.ticks(25);
    let query = statglass_store::HistoryQuery {
        host: h.host,
        selectors: vec![statglass_schema::SeriesSelector {
            metric: statglass_schema::MetricId::from_static("cpu.total"),
            labels: statglass_schema::Labels::new(),
        }],
        from_ms: T0,
        to_ms: T0 + 60_000,
        tier: statglass_store::TierChoice::Fixed(Tier::S10),
        max_points: 100,
    };
    let avgs = |r: &statglass_store::HistoryResult| -> Vec<(i64, f32)> {
        r.series
            .iter()
            .flat_map(|s| s.points.iter().map(|p| (p.t, p.avg)))
            .collect()
    };
    let want = vec![(T0, 4.0), (T0 + 10_000, 13.5), (T0 + 20_000, 21.5)];
    // Nothing is committed yet (the test store commits only on flush).
    let mut r = h.store.as_ref().unwrap().reader().unwrap();
    assert!(r.history(&query).unwrap().series.is_empty());
    let recent = || h.live.recent_rows(h.host, T0, T0 + 60_000);
    assert_eq!(avgs(&r.history_after(&query, recent).unwrap()), want);
    // Committed, the stored rows and the engine's copies count once.
    let mut r = h.reader();
    assert_eq!(avgs(&r.history_after(&query, recent).unwrap()), want);
    // Live-only: the engine's rows alone.
    assert_eq!(
        avgs(&statglass_store::history_recent(&query, &recent()).unwrap()),
        want
    );
}

#[test]
fn cleared_history_does_not_come_back_from_the_engine() {
    let (collectors, _, _) = cpu_and_loadavg();
    let mut h = Harness::new("clear-recent", collectors, &settings_all_on());
    // n = 0..=24: two 10 s buckets closed, one open; nothing committed.
    h.ticks(25);
    let writer = h.store.as_ref().unwrap().writer();
    // As `clear_history` does it.
    h.live.forget_recent_rows();
    writer.clear_host(h.host, h.clock.now().wall_ms).unwrap();
    h.live.forget_recent_rows();
    assert!(h.live.recent_rows(h.host, T0, T0 + 60_000).is_empty());
    // n = 25..=34: the open bucket starts over at n = 25.
    h.ticks(10);
    let query = statglass_store::HistoryQuery {
        host: h.host,
        selectors: vec![statglass_schema::SeriesSelector {
            metric: statglass_schema::MetricId::from_static("cpu.total"),
            labels: statglass_schema::Labels::new(),
        }],
        from_ms: T0,
        to_ms: T0 + 60_000,
        tier: statglass_store::TierChoice::Fixed(Tier::S10),
        max_points: 100,
    };
    let recent = || h.live.recent_rows(h.host, T0, T0 + 60_000);
    let mut r = h.reader();
    let result = r.history_after(&query, recent).unwrap();
    let mins: Vec<f32> = result
        .series
        .iter()
        .flat_map(|s| s.points.iter().map(|p| p.min))
        .collect();
    assert!(!mins.is_empty());
    assert!(
        mins.iter().all(|&m| m >= 25.0),
        "only what came after: {mins:?}"
    );
}

#[test]
fn history_holds_follow_each_series_slowest_period() {
    let (mut collectors, _) = three_periods();
    let (ior, _) = fake(
        "ioreport",
        Cadence::Adaptive {
            idle_ms: 10_000,
            interest: Interest::Detail,
        },
        &[Module::Gpu],
        &["gpu.util"],
    );
    collectors.push(ior);
    let mut h = Harness::new("history-holds", collectors, &settings_all_on());
    h.ticks(2);
    let now = h.clock.now().wall_ms;
    let hold = |k: &str, bucket: i64| h.live.history_hold_ms(&key(k), bucket, now - 3_600_000);
    // Every tick at 1 s, backed off to 2 s at worst: the bucket is longer.
    assert_eq!(hold("cpu.total", 10_000), 10_000);
    assert_eq!(hold("gpu.util", 10_000), 25_000, "10 s with nothing shown");
    assert_eq!(hold("disk.free{vol=/}", 10_000), 150_000, "every 60 s");
    assert_eq!(hold("disk.free{vol=/}", 900_000), 900_000);
}

#[test]
fn a_range_from_before_a_faster_interval_keeps_the_slower_hold() {
    let (collectors, _) = three_periods();
    let mut h = Harness::new("history-holds-interval", collectors, &at_interval(10_000));
    h.ticks(3);
    // 10 s, backed off to 20 s at worst.
    let before = h.clock.now().wall_ms;
    let hold = |h: &Harness, from: i64| h.live.history_hold_ms(&key("cpu.total"), 10_000, from);
    assert_eq!(hold(&h, before - 3_600_000), 50_000);
    h.ctl.apply_settings(&at_interval(1_000));
    h.pump();
    h.ticks(3);
    let after = h.clock.now().wall_ms;
    assert_eq!(
        hold(&h, after - 1_000),
        10_000,
        "sampled at 1 s since the change"
    );
    assert_eq!(
        hold(&h, before - 3_600_000),
        50_000,
        "the samples before the change were up to 20 s apart"
    );
}
