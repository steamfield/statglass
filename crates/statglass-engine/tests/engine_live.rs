#![allow(clippy::too_many_lines)] // Integration scenarios keep setup and assertions together.
//! Live layouts, retained values and bus subscribers.

#![allow(clippy::unwrap_used)]

mod common;

use common::*;
use statglass_collect::{Cadence, Interest};
use statglass_engine::{Bus, BusMsg};
use statglass_schema::{Catalog, Module};
use std::sync::Arc;

#[test]
fn layout_comes_before_frames_and_unsampled_series_are_nan() {
    let (collectors, _, _) = cpu_and_loadavg();
    let mut h = Harness::new("layout-first", collectors, &settings_all_on());
    h.visible();
    h.ticks(7);
    let msgs = h.drain();
    let first_layout = msgs
        .iter()
        .position(|m| matches!(m, BusMsg::Layout(_)))
        .unwrap();
    let first_frame = msgs
        .iter()
        .position(|m| matches!(m, BusMsg::Frame(_)))
        .unwrap();
    assert!(first_layout < first_frame, "Layout is published first");
    let frames: Vec<_> = msgs
        .into_iter()
        .filter_map(|m| match m {
            BusMsg::Frame(f) => Some(f),
            _ => None,
        })
        .collect();
    assert_eq!(frames.len(), 7);
    for (n, f) in frames.iter().enumerate() {
        assert_eq!(f.layout.layout_no, 1);
        assert_eq!(value(f, "cpu.total", false), n as f32);
        let raw = value(f, "cpu.loadavg{window=1}", false);
        if n % 5 == 0 {
            assert_eq!(raw, n as f32, "sampled on its cadence");
        } else {
            assert!(
                raw.is_nan(),
                "tick {n}: unsampled series is NaN in the frame"
            );
        }
        // The held value covers the ticks in between.
        let held = value(f, "cpu.loadavg{window=1}", true);
        assert_eq!(held, (n - n % 5) as f32, "tick {n}: held value");
    }
    // The Snapshot is built from held values: load average present on an off tick.
    let snap = frames[3].snapshot(h.host, &Catalog::builtin()).unwrap();
    let cpu = snap.cpu.unwrap();
    assert_eq!(cpu.total, Some(3.0));
    assert_eq!(cpu.load_avg.len(), 1);
    assert_eq!(cpu.load_avg[0].value, Some(0.0));
}

#[test]
fn held_value_goes_stale_after_two_missed_samples() {
    let (collectors, fast, _) = cpu_and_loadavg();
    let mut h = Harness::new("stale", collectors, &settings_all_on());
    h.ticks(2);
    fast.set_emit(false);
    h.ticks(3);
    let frames = h.frames();
    let held: Vec<f32> = frames.iter().map(|f| value(f, "cpu.total", true)).collect();
    assert_eq!(held[..4], [0.0, 1.0, 1.0, 1.0], "held for 2.5 intervals");
    assert!(
        held[4].is_nan(),
        "third missed sample: a gap, not a frozen value"
    );
    let snap = frames[4].snapshot(h.host, &Catalog::builtin()).unwrap();
    assert_eq!(snap.cpu.unwrap().total, None);
}

fn hold(f: &statglass_engine::LiveFrame, key: &str) -> u32 {
    let i = f
        .layout
        .series
        .iter()
        .position(|k| k.to_string() == key)
        .unwrap();
    f.holds[i]
}

#[test]
fn holds_follow_each_series_period_and_are_shared_between_frames() {
    let (collectors, _, _) = cpu_and_loadavg();
    let mut h = Harness::new("holds", collectors, &settings_all_on());
    h.visible();
    h.ticks(3);
    let frames = h.frames();
    assert_eq!(hold(&frames[0], "cpu.total"), 2_500, "2.5 x the 1 s tick");
    assert_eq!(
        hold(&frames[0], "cpu.loadavg{window=1}"),
        12_500,
        "2.5 x 5 s"
    );
    assert!(
        Arc::ptr_eq(&frames[1].holds, &frames[2].holds),
        "unchanged periods share one Arc"
    );
}

#[test]
fn holds_follow_an_adaptive_collector_to_its_idle_period() {
    let (procs, ph) = fake(
        "processes",
        Cadence::Adaptive {
            idle_ms: 10_000,
            interest: Interest::Processes,
        },
        &[Module::Cpu],
        &["cpu.total"],
    );
    ph.0.lock().unwrap().processes = 40;
    let mut h = Harness::new("holds-adaptive", vec![procs], &settings_all_on());
    h.ticks(2);
    let idle = h.frames();
    assert_eq!(
        hold(idle.last().unwrap(), "cpu.total"),
        75_000,
        "nobody looks: in the background, 2.5 x 30 s (D-094)"
    );
    h.visible();
    h.ctl.set_process_interest(Some(0));
    h.ticks(2);
    let live = h.frames();
    assert_eq!(
        hold(live.last().unwrap(), "cpu.total"),
        2_500,
        "a window looks"
    );
}

#[test]
fn lagging_subscriber_drops_frames_and_never_blocks_the_engine() {
    let (collectors, _, _) = cpu_and_loadavg();
    let bus = Bus::new(8);
    let mut slow = bus.subscribe();
    let mut h = Harness::with_bus("lag", collectors, &settings_all_on(), bus);
    h.ticks(100);
    // The engine kept going.
    let latest = h.live.latest_frame().unwrap();
    assert_eq!(value(&latest, "cpu.total", false), 99.0);
    let mut got = Vec::new();
    while let Some(m) = slow.try_recv() {
        got.push(m);
    }
    assert_eq!(got.len(), 8, "keeps the newest messages");
    assert!(slow.dropped() > 0);
    // A late frame is self-describing even though its Layout message was dropped.
    let BusMsg::Frame(f) = got.last().unwrap() else {
        panic!()
    };
    assert_eq!(value(f, "cpu.total", false), 99.0);
}
