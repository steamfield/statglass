#![allow(clippy::too_many_lines)] // Integration scenarios keep setup and assertions together.
//! Wall-clock steps and failed or pending history discards.

#![allow(clippy::unwrap_used)]

mod common;

use common::*;
use statglass_collect::Cadence;
use statglass_engine::BusMsg;
use statglass_schema::{GapReason, Module, SyncKinds, Tier};
use statglass_store::CursorRead;
use std::time::Duration;

#[test]
fn wall_clock_stepping_back_never_rewrites_an_older_bucket() {
    let (collectors, _, _) = cpu_and_loadavg();
    let mut h = Harness::new("clock-back", collectors, &settings_all_on());
    h.visible();
    h.ticks(90); // n 0..=89 at T0 + 1..90 s: minute T0 closed, T0 + 60 s open
    let before = m1_rows(&h);
    assert_eq!(before.len(), 1);
    let first_minute = cpu_total(&h, &before[0]);
    let layout_no = h.live.layout().unwrap().layout_no;
    h.drain();

    // NTP steps the wall clock back ten minutes.
    h.clock.jump_wall(-600_000);
    h.tick();
    let stepped_at = T0 + 91_000 - 600_000;
    let msgs = h.drain();
    let first_layout = msgs
        .iter()
        .position(|m| matches!(m, BusMsg::Layout(l) if l.layout_no == layout_no + 1));
    let first_frame = msgs
        .iter()
        .position(|m| matches!(m, BusMsg::Frame(f) if f.ts_ms == stepped_at));
    assert!(
        first_layout.is_some() && first_layout < first_frame,
        "a new layout number comes before the stepped frame"
    );
    let timelines: Vec<u32> = msgs
        .iter()
        .filter_map(|m| match m {
            BusMsg::Frame(f) => Some(f.timeline),
            _ => None,
        })
        .collect();
    assert_eq!(timelines, [1], "the stepped frame starts timeline 1");
    let ring = h.live.backfill(i64::MIN);
    assert_eq!(
        ring[0].start_ms, stepped_at,
        "every row at or after the stepped time is gone"
    );

    let g = gaps(&h);
    assert_eq!(g.len(), 1, "{g:?}");
    assert_eq!(g[0].reason, GapReason::ClockChanged);
    assert_eq!(g[0].start_ms, stepped_at);
    assert_eq!(
        g[0].end_ms,
        Some(T0 + 120_000),
        "until the end of the newest bucket already written"
    );

    // Eleven minutes on the new clock: it passes T0 + 120 s and persists again.
    h.ticks(700);
    let rows = m1_rows(&h);
    let minutes: Vec<i64> = rows.iter().map(|r| r.bucket_ts).collect();
    assert_eq!(minutes, [T0, T0 + 60_000, T0 + 120_000]);
    assert_eq!(cpu_total(&h, &rows[0]), first_minute, "minute T0 untouched");
    assert_eq!(
        cpu_total(&h, &rows[1])[1],
        89.0,
        "minute T0 + 60 s holds only what the old clock measured"
    );
    let (s10, _) = s10_rows(&h);
    assert!(
        s10.iter()
            .all(|r| r.bucket_ts >= T0 + 120_000 || (T0..T0 + 100_000).contains(&r.bucket_ts)),
        "no 10 s bucket from the replayed span"
    );
    assert_eq!(gaps(&h).len(), 1, "no stall or sleep gap");
}

/// At 0.5 s two ticks is 1 s, less than an ordinary NTP correction. The threshold has
/// a 2 s floor, so a 1.1 s jump forward is a late tick, not a step.
#[test]
fn a_small_wall_clock_jump_at_a_fast_interval_is_not_a_step() {
    let (collectors, _, _) = cpu_and_loadavg();
    let mut h = Harness::new("clock-slew", collectors, &at_interval(500));
    h.ticks(10);
    h.drain();
    h.clock.jump_wall(1_100);
    h.ticks(4);
    assert!(
        h.frames().iter().all(|f| f.timeline == 0),
        "no new timeline"
    );
    assert!(
        gaps(&h).iter().all(|g| g.reason != GapReason::ClockChanged),
        "no clock_changed gap"
    );
}

#[test]
fn wall_clock_stepping_forward_is_a_gap_not_a_stall() {
    let (collectors, _, _) = cpu_and_loadavg();
    let mut h = Harness::new("clock-forward", collectors, &settings_all_on());
    h.visible();
    h.ticks(30); // last at T0 + 30 s
    let layout_no = h.live.layout().unwrap().layout_no;
    h.clock.jump_wall(600_000);
    h.tick(); // T0 + 631 s
    assert_eq!(h.live.layout().unwrap().layout_no, layout_no + 1);
    h.ticks(60);
    let g = gaps(&h);
    assert_eq!(g.len(), 1, "{g:?}");
    assert_eq!(g[0].reason, GapReason::ClockChanged);
    assert_eq!(g[0].start_ms, T0 + 31_000);
    assert_eq!(g[0].end_ms, Some(T0 + 631_000));
    let minutes: Vec<i64> = m1_rows(&h).iter().map(|r| r.bucket_ts).collect();
    assert_eq!(
        minutes,
        [T0, T0 + 600_000],
        "the skipped minutes have no rows"
    );
}

// ---- degraded store and power-event interleavings ----------------------------------------

/// A clock that ran days ahead and is stepped back holds persistence for at most an hour,
/// not until it catches up with the newest bucket. The rows the wrong clock wrote from
/// the end of the hold on are dropped, so the new timeline never upserts into them.
#[test]
fn a_long_backward_step_holds_history_for_at_most_an_hour() {
    const HOUR: i64 = 3_600_000;
    const DAY: i64 = 24 * HOUR;
    let (collectors, _, _) = cpu_and_loadavg();
    let mut h = Harness::new("clock-back-far", collectors, &settings_all_on());
    h.visible();
    h.ticks(90); // minute T0 closed, T0 + 60 s open, on a clock three days ahead
    assert_eq!(h.ctl.status().history_held_until, None);

    h.clock.jump_wall(-3 * DAY);
    h.tick();
    let stepped_at = T0 + 91_000 - 3 * DAY;
    // An hour after the step, up to the next minute boundary.
    let held_until = T0 - 3 * DAY + HOUR + 120_000;
    assert_eq!(h.ctl.status().history_held_until, Some(held_until));
    let g: Vec<_> = gaps(&h)
        .into_iter()
        .map(|g| (g.reason, g.start_ms, g.end_ms))
        .collect();
    assert_eq!(g, [(GapReason::ClockChanged, stepped_at, Some(held_until))]);
    assert!(m1_rows(&h).is_empty(), "the wrong clock's minutes are gone");

    h.ticks(3_800);
    assert_eq!(h.ctl.status().history_held_until, None, "persisting again");
    let minutes: Vec<i64> = m1_rows(&h).iter().map(|r| r.bucket_ts).collect();
    assert!(minutes.len() >= 2, "{minutes:?}");
    assert!(
        minutes.iter().all(|&m| m >= held_until && m < T0),
        "{minutes:?}"
    );
}

/// The discard deletes the gaps the old clock opened, the open `module_disabled` gaps
/// among them. The engine opens them again, so the switched-off span is still a gap and
/// switching the module back on closes it.
#[test]
fn a_long_backward_step_keeps_a_disabled_module_gapped() {
    const DAY: i64 = 24 * 3_600_000;
    let (cpu, _) = fake("cpu", Cadence::EveryTick, &[Module::Cpu], &["cpu.total"]);
    let (pwr, _) = fake(
        "pwr",
        Cadence::EveryTick,
        &[Module::Power],
        &["power.system"],
    );
    let mut h = Harness::new("clock-back-disabled", vec![cpu, pwr], &settings_all_on());
    h.visible();
    h.ticks(90);
    let mut off = settings_all_on();
    off.modules.get_mut(&Module::Power).unwrap().enabled = false;
    h.ctl.apply_settings(&off);
    h.pump();

    h.clock.jump_wall(-3 * DAY);
    h.tick();
    let stepped_at = T0 + 91_000 - 3 * DAY;
    let held_until = h.ctl.status().history_held_until.unwrap();
    let disabled = |end| {
        [
            (
                GapReason::ModuleDisabled,
                Some(Module::Power),
                stepped_at,
                end,
            ),
            (
                GapReason::ModuleDisabled,
                Some(Module::Sensors),
                stepped_at,
                end,
            ),
        ]
    };
    let mut want = vec![(GapReason::ClockChanged, None, stepped_at, Some(held_until))];
    want.extend(disabled(None));
    assert_eq!(committed_gaps(&h), want, "reopened at the step");

    h.ticks(10);
    let back_at = h.clock.now().wall_ms;
    h.ctl.apply_settings(&settings_all_on());
    h.pump();
    let mut want = vec![(GapReason::ClockChanged, None, stepped_at, Some(held_until))];
    want.extend(disabled(Some(back_at)));
    assert_eq!(committed_gaps(&h), want);
}

/// A discard the store could not commit keeps the hold past its end: persisting would
/// upsert into the old clock's rows. Once the store commits again, the retry drops them
/// and minutes are written again.
#[test]
fn a_failed_discard_holds_history_until_a_retry_succeeds() {
    const DAY: i64 = 24 * 3_600_000;
    let (collectors, _, _) = cpu_and_loadavg();
    let mut h = Harness::new("clock-back-discard-fails", collectors, &settings_all_on());
    h.visible();
    h.ticks(90);
    let old_minutes: Vec<i64> = m1_rows(&h).iter().map(|r| r.bucket_ts).collect();
    assert_eq!(old_minutes, [T0], "the old clock's minute is on disk");

    let writer = h.store.as_ref().unwrap().writer();
    writer.set_fail_commits(true);
    h.clock.jump_wall(-3 * DAY);
    h.tick();
    let held_until = h.ctl.status().history_held_until.unwrap();
    // Past the end of the hold, still failing.
    h.ticks(3_700);
    assert!(h.clock.now().wall_ms > held_until + 60_000);
    assert_eq!(
        h.ctl.status().history_held_until,
        Some(held_until),
        "the hold stays while the discard is pending"
    );

    writer.set_fail_commits(false);
    let minutes: Vec<i64> = m1_rows(&h).iter().map(|r| r.bucket_ts).collect();
    assert_eq!(
        minutes,
        [T0],
        "nothing persisted while the discard was pending"
    );

    h.tick();
    let retry_at = h.clock.now().wall_ms;
    assert_eq!(h.ctl.status().history_held_until, None, "persisting again");
    h.ticks(129);
    let gaps = committed_gaps(&h);
    let minutes: Vec<i64> = m1_rows(&h).iter().map(|r| r.bucket_ts).collect();
    assert!(minutes.len() >= 2, "{minutes:?}");
    assert!(
        minutes.iter().all(|&m| m >= held_until && m < T0),
        "the retry dropped the old clock's minute: {minutes:?}"
    );
    // Nothing was persisted from the step to the retry: the clock gap covers all of it.
    let stepped_at = T0 + 91_000 - 3 * DAY;
    assert!(
        clock_gaps_cover(&gaps, stepped_at, retry_at),
        "{gaps:?}, retry at {retry_at}"
    );
}

/// Whether the `clock_changed` gaps in `gaps`, merged, cover `[from, to]` with no hole.
fn clock_gaps_cover(gaps: &[GapRow], from: i64, to: i64) -> bool {
    let mut spans: Vec<(i64, i64)> = gaps
        .iter()
        .filter(|g| g.0 == GapReason::ClockChanged)
        .filter_map(|g| g.3.map(|end| (g.2, end)))
        .collect();
    spans.sort_unstable();
    let mut reached = from;
    for (start, end) in spans {
        if start <= reached {
            reached = reached.max(end);
        }
    }
    reached >= to
}

/// A forward step after the hold ended, while the first step's discard still fails. The
/// remembered gap widens over both steps, so after the retry nothing between the first
/// step and the retry is left without a gap.
#[test]
fn a_forward_step_during_a_pending_discard_widens_the_clock_gap() {
    const DAY: i64 = 24 * 3_600_000;
    let (collectors, _, _) = cpu_and_loadavg();
    let mut h = Harness::new(
        "clock-forward-discard-pending",
        collectors,
        &settings_all_on(),
    );
    h.visible();
    h.ticks(90);
    h.reader();
    let writer = h.store.as_ref().unwrap().writer();
    writer.set_fail_commits(true);
    h.clock.jump_wall(-3 * DAY);
    h.tick();
    let stepped_at = T0 + 91_000 - 3 * DAY;
    let held_until = h.ctl.status().history_held_until.unwrap();
    h.ticks(4_300);
    assert!(h.clock.now().wall_ms > held_until + 600_000);
    h.clock.jump_wall(300_000);
    h.tick();
    h.ticks(5);

    writer.set_fail_commits(false);
    h.tick();
    let retry_at = h.clock.now().wall_ms;
    assert_eq!(h.ctl.status().history_held_until, None, "persisting again");
    let gaps = committed_gaps(&h);
    assert!(
        clock_gaps_cover(&gaps, stepped_at, retry_at),
        "{gaps:?}, from {stepped_at} to {retry_at}"
    );
}

/// A small backward step after the hold ended, while the first step's discard still
/// fails, needs no hold of its own. The pending discard keeps the hold anyway: persisting
/// before it succeeds would upsert into the old clock's rows.
#[test]
fn a_small_backward_step_keeps_the_hold_of_a_pending_discard() {
    const DAY: i64 = 24 * 3_600_000;
    let (collectors, _, _) = cpu_and_loadavg();
    let mut h = Harness::new("clock-back-twice", collectors, &settings_all_on());
    h.ticks(90);
    h.reader();
    let writer = h.store.as_ref().unwrap().writer();
    writer.set_fail_commits(true);
    h.clock.jump_wall(-3 * DAY);
    h.tick();
    let held_until = h.ctl.status().history_held_until.unwrap();
    h.ticks(3_700);
    assert!(h.clock.now().wall_ms > held_until + 60_000);
    h.clock.jump_wall(-30_000);
    h.tick();
    let stepped_to = h.clock.now().wall_ms;
    assert!(stepped_to > held_until, "the second step needs no hold");
    h.ticks(5);
    assert_eq!(
        h.ctl.status().history_held_until,
        Some(stepped_to),
        "the pending discard holds history"
    );

    writer.set_fail_commits(false);
    h.tick();
    assert_eq!(h.ctl.status().history_held_until, None, "persisting again");
    h.ticks(130);
    let minutes: Vec<i64> = m1_rows(&h).iter().map(|r| r.bucket_ts).collect();
    assert!(!minutes.is_empty());
    assert!(
        minutes.iter().all(|&m| m >= held_until && m < T0),
        "the retry dropped the old clock's minute: {minutes:?}"
    );
}

/// A forward step while an older step's discard is pending: the discard's cut falls
/// inside the new step's gap, and the gaps are written again after the discard, from the
/// first step to the second step's end.
#[test]
fn a_step_while_a_discard_is_pending_keeps_its_gap() {
    const HOUR: i64 = 3_600_000;
    let (collectors, _, _) = cpu_and_loadavg();
    let mut h = Harness::new("clock-step-discard-pending", collectors, &settings_all_on());
    h.visible();
    h.ticks(90);
    h.reader();
    let writer = h.store.as_ref().unwrap().writer();
    writer.set_fail_commits(true);
    h.clock.jump_wall(-3 * 24 * HOUR);
    h.tick();
    let held_until = h.ctl.status().history_held_until.unwrap();
    h.ticks(10);
    writer.set_fail_commits(false);

    h.clock.jump_wall(2 * HOUR);
    h.tick();
    let ts = h.clock.now().wall_ms;
    assert!(
        ts - 2 * HOUR < held_until && held_until < ts,
        "the cut is inside"
    );
    let stepped_at = T0 + 91_000 - 3 * 24 * HOUR;
    let gaps = committed_gaps(&h);
    assert!(clock_gaps_cover(&gaps, stepped_at, ts), "{gaps:?}");
}

/// The hold protects the file the old clock wrote. A store attached after the step
/// starts persisting at once.
#[test]
fn a_new_store_is_not_held_by_an_earlier_clock_step() {
    let (collectors, _, _) = cpu_and_loadavg();
    let mut h = Harness::new("clock-back-swap", collectors, &settings_all_on());
    h.visible();
    h.ticks(90);
    h.clock.jump_wall(-600_000);
    h.tick();
    assert_eq!(
        h.ctl.status().history_held_until,
        Some(T0 + 120_000),
        "a short step holds until the newest bucket written"
    );

    let dir = temp_dir("clock-back-swap-new");
    let fresh = open_store(&dir);
    fresh.writer().upsert_host(host_record()).unwrap();
    let done = h.ctl.set_store(Some(fresh.writer()));
    h.pump();
    assert!(done.recv_timeout(Duration::from_secs(1)).is_ok());
    assert_eq!(h.ctl.status().history_held_until, None);

    h.ticks(130);
    fresh.writer().flush().unwrap();
    let mut r = fresh.reader().unwrap();
    let CursorRead::Page(page) = r
        .read_after(h.host, Tier::M1, None, 1_000, SyncKinds::ALL)
        .unwrap()
    else {
        panic!("truncated");
    };
    assert!(
        !page.rows.is_empty(),
        "the new file gets minutes before the clock reaches T0 + 120 s"
    );
}
