#![allow(clippy::too_many_lines)] // Integration scenarios keep setup and assertions together.
//! Process samples, their additional metrics and collector capabilities.

#![allow(clippy::unwrap_used)]

mod common;

use common::*;
use statglass_collect::{Cadence, Interest};
use statglass_engine::BusMsg;
use statglass_schema::{Module, ModuleCap, UnsupportedReason};

/// Network rates per process (D-081): the on-demand collector runs only on process
/// ticks while a view asks for network, its rates join the rows by pid (a pid without
/// traffic gets 0), a baseline sample leaves the rows without rates, and it is released
/// as soon as nobody asks.
#[test]
fn network_rates_join_process_rows_while_a_view_asks_for_them() {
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
    let mut h = Harness::new("net-procs", vec![procs, net], &settings_all_on());
    h.visible();
    // D-082's on-demand path, which is what remains with network history off.
    h.ctl.set_network_history(false);
    assert!(h.ctl.capabilities().process_network);
    // Per batch: (pid, rx, tx) of each row.
    type NetRows = Vec<Vec<(i32, Option<f32>, Option<f32>)>>;
    let net_of = |h: &mut Harness| -> NetRows {
        h.drain()
            .into_iter()
            .filter_map(|m| match m {
                BusMsg::Processes(b) => Some(
                    b.rows
                        .iter()
                        .map(|p| (p.pid, p.net_rx_bps, p.net_tx_bps))
                        .collect(),
                ),
                _ => None,
            })
            .collect()
    };
    let samples = || nh.lock().unwrap().samples;
    let releases = || nh.lock().unwrap().releases;

    h.ticks(20);
    h.ctl.set_network_process_interest(true);
    h.ticks(5);
    assert_eq!(samples(), 0, "network without process interest is nothing");

    h.drain();
    h.ctl.set_process_interest(Some(3_000));
    h.ticks(9);
    assert_eq!(samples(), 3, "on the process ticks only");
    let batches = net_of(&mut h);
    assert_eq!(batches.len(), 3);
    assert!(
        batches[0].iter().all(|r| r.1.is_none() && r.2.is_none()),
        "the baseline has no rates: {:?}",
        batches[0]
    );
    assert_eq!(
        batches[1],
        vec![
            (100, Some(1000.0), Some(100.0)),
            (101, Some(2000.0), Some(200.0)),
            (102, Some(0.0), Some(0.0)),
        ]
    );

    h.ctl.set_network_process_interest(false);
    h.ticks(6);
    assert_eq!((samples(), releases()), (3, 1), "released once, then idle");
    assert!(net_of(&mut h).iter().flatten().all(|r| r.1.is_none()));

    h.ctl.set_network_process_interest(true);
    h.ticks(3);
    assert_eq!(samples(), 4);
    assert!(
        net_of(&mut h).iter().flatten().all(|r| r.1.is_none()),
        "a new baseline after the release"
    );
    h.ctl.set_process_interest(None);
    h.ticks(1);
    assert_eq!(releases(), 2, "process interest gone: released");
}

#[test]
fn process_network_capability_follows_the_collectors_probe() {
    let (iface, _) = fake(
        "network",
        statglass_collect::LIVE_OR_IDLE,
        &[Module::Network],
        &["net.rx{iface=en0}"],
    );
    let (net, nh) = fake_net();
    let mut h = Harness::new("net-caps", vec![iface, net], &settings_all_on());
    let before = h.ctl.capabilities();
    assert!(before.process_network);
    // The framework goes away on a re-probe; the interface series stay, so only the
    // process capability changes, and that alone is a new revision.
    nh.lock().unwrap().probe = Some(unsupported());
    h.ctl.reprobe(&[Module::Network]);
    h.ticks(1);
    let after = h.ctl.capabilities();
    assert!(!after.process_network);
    assert_eq!(after.modules, before.modules);
    assert!(after.revision > before.revision);
}

/// With 1 s process rows (the Processes page) GPU still joins at most once per 10 s usage
/// bucket, and each GPU batch says the wall time its shares are of (D-099).
#[test]
fn gpu_joins_fast_process_rows_once_per_usage_bucket() {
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
    let mut h = Harness::new("gpu-paced", vec![procs, gpu], &settings_all_on());
    h.visible();
    h.ctl.set_network_history(false);
    h.ctl.set_process_interest(Some(1_000));
    h.ticks(60);
    let spans: Vec<Option<i64>> = h
        .drain()
        .into_iter()
        .filter_map(|m| match m {
            BusMsg::Processes(b) => Some(b.gpu_span_ms),
            _ => None,
        })
        .collect();
    let (samples, releases) = {
        let g = gh.lock().unwrap();
        (g.samples, g.releases)
    };
    assert!(ph.samples() >= 50, "1 s rows: {}", ph.samples());
    assert!((5..=7).contains(&samples), "about once per 10 s: {samples}");
    assert_eq!(releases, 0, "held between samples");
    let measured: Vec<i64> = spans.into_iter().flatten().collect();
    assert!(!measured.is_empty());
    assert!(
        measured.iter().all(|&ms| (9_000..=11_000).contains(&ms)),
        "each GPU batch covers its own ~10 s: {measured:?}"
    );
}

/// In Performance mode GPU time works like network rates and independently of them:
/// sampled on the process ticks only while a view asks, joined by pid (0 for a process
/// without GPU time), no value on the baseline, released when the interest ends.
#[test]
fn in_performance_mode_gpu_shares_join_process_rows_only_while_a_view_asks() {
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
    // Performance mode gives up per-app GPU over a range: GPU is on demand (D-085, D-099).
    let mut s = settings_all_on();
    s.sampling.performance_mode = true;
    let mut h = Harness::new("gpu-procs", vec![procs, net, gpu], &s);
    h.visible();
    h.ctl.set_network_history(false);
    assert!(h.ctl.capabilities().process_gpu);
    // Per batch: (pid, gpu, net rx) of each row.
    type GpuRows = Vec<Vec<(i32, Option<f32>, Option<f32>)>>;
    let rows_of = |h: &mut Harness| -> GpuRows {
        h.drain()
            .into_iter()
            .filter_map(|m| match m {
                BusMsg::Processes(b) => Some(
                    b.rows
                        .iter()
                        .map(|p| (p.pid, p.gpu_pct, p.net_rx_bps))
                        .collect(),
                ),
                _ => None,
            })
            .collect()
    };
    let samples = || gh.lock().unwrap().samples;
    let releases = || gh.lock().unwrap().releases;

    h.ctl.set_gpu_process_interest(true);
    h.ticks(5);
    assert_eq!(samples(), 0, "GPU without process interest is nothing");

    h.drain();
    h.ctl.set_process_interest(Some(2_000));
    h.ticks(6);
    assert_eq!(samples(), 3, "on the process ticks only");
    assert_eq!(nh.lock().unwrap().samples, 0, "network was not asked for");
    let batches = rows_of(&mut h);
    assert_eq!(batches.len(), 3);
    assert!(
        batches[0].iter().all(|r| r.1.is_none()),
        "the baseline has no shares: {:?}",
        batches[0]
    );
    assert_eq!(
        batches[1],
        vec![
            (100, Some(30.0), None),
            (101, Some(0.0), None),
            (102, Some(12.5), None),
        ]
    );

    h.ctl.set_gpu_process_interest(false);
    h.ticks(4);
    assert_eq!((samples(), releases()), (3, 1), "released once, then idle");
    assert!(rows_of(&mut h).iter().flatten().all(|r| r.1.is_none()));

    h.ctl.set_gpu_process_interest(true);
    h.ticks(2);
    assert_eq!(samples(), 4);
    assert!(
        rows_of(&mut h).iter().flatten().all(|r| r.1.is_none()),
        "a new baseline after the release"
    );
    h.ctl.set_process_interest(None);
    h.ticks(1);
    assert_eq!(releases(), 2, "process interest gone: released");
}

#[test]
fn process_gpu_capability_follows_the_collectors_probe() {
    let (util, _) = fake("gpu", Cadence::EveryTick, &[Module::Gpu], &["gpu.util"]);
    let (gpu, gh) = fake_gpu();
    let mut h = Harness::new("gpu-caps", vec![util, gpu], &settings_all_on());
    let before = h.ctl.capabilities();
    assert!(before.process_gpu);
    assert!(!before.process_network);
    gh.lock().unwrap().probe = Some(unsupported());
    h.ctl.reprobe(&[Module::Gpu]);
    h.ticks(1);
    let after = h.ctl.capabilities();
    assert!(!after.process_gpu);
    assert_eq!(after.modules, before.modules);
    assert!(after.revision > before.revision);
}

/// D-116: process columns and the disk inventory come from Supported collectors and
/// leave with them; a host without such a collector reports neither.
#[test]
fn capability_facts_follow_the_collectors_probe() {
    let (disk, dh) = fake(
        "disk_io",
        Cadence::EveryTick,
        &[Module::Disk],
        &["disk.read{dev=disk3}"],
    );
    let (procs, ph) = fake("processes", Cadence::EveryTick, &[], &[]);
    let device = statglass_schema::DiskDevice {
        dev: "disk3".into(),
        name: "APPLE SSD".into(),
        internal: Some(true),
        default: true,
    };
    dh.0.lock().unwrap().disk_devices = vec![device.clone()];
    ph.0.lock().unwrap().process_columns = true;
    let mut h = Harness::new("cap-facts", vec![disk, procs], &settings_all_on());
    let before = h.ctl.capabilities();
    assert_eq!(before.disk_devices, vec![device]);
    assert!(before.process_energy && before.process_wakeups && before.process_disk_io);

    dh.set_probe(Some(statglass_collect::Probe::NotPresent));
    h.ctl.reprobe(&[Module::Disk]);
    h.ticks(1);
    let after = h.ctl.capabilities();
    assert!(after.disk_devices.is_empty());
    assert!(after.revision > before.revision);
    // The processes fake files no module, so a Disk reprobe left it Supported.
    assert!(after.process_energy);
}

#[test]
fn capabilities_follow_probes() {
    let (cpu, _) = fake("cpu", Cadence::EveryTick, &[Module::Cpu], &["cpu.total"]);
    let (smc, _) = fake(
        "smc",
        Cadence::Every(2_000),
        &[Module::Sensors],
        &["thermal.cpu"],
    );
    let (bat, bh) = fake("battery", Cadence::Every(10_000), &[Module::Battery], &[]);
    bh.set_probe(Some(statglass_collect::Probe::NotPresent));
    let (ior, ih) = fake("ioreport", Cadence::EveryTick, &[Module::Gpu], &[]);
    ih.set_probe(Some(unsupported()));
    let (net, nh) = fake(
        "net",
        Cadence::EveryTick,
        &[Module::Network],
        &["net.rx{iface=en0}"],
    );
    let mut h = Harness::new("caps", vec![cpu, smc, bat, ior, net], &settings_all_on());
    let caps = h.ctl.capabilities();
    assert_eq!(caps.revision, 1);
    assert_eq!(
        caps.module(Module::Cpu),
        &ModuleCap::Available { series: 1 }
    );
    assert_eq!(caps.module(Module::Battery), &ModuleCap::NotPresent);
    assert_eq!(
        caps.module(Module::Gpu),
        &ModuleCap::Unsupported(UnsupportedReason::UnknownChip)
    );
    assert_eq!(
        caps.module(Module::Network),
        &ModuleCap::Available { series: 1 }
    );

    // The interface goes away: re-probe, new revision, network still "available" with
    // zero series, and a new layout without it.
    nh.set_keys(&[]);
    h.ctl.reprobe(&[Module::Network]);
    h.pump();
    h.ticks(1);
    let caps = h.ctl.capabilities();
    assert_eq!(caps.revision, 2);
    assert_eq!(
        caps.module(Module::Network),
        &ModuleCap::Available { series: 0 }
    );
    assert_eq!(h.live.layout().unwrap().layout_no, 2);

    // A hint that changes nothing keeps the revision and the layout.
    h.ctl.reprobe(&[Module::Network]);
    h.pump();
    h.ticks(1);
    assert_eq!(h.ctl.capabilities().revision, 2);
    assert_eq!(h.live.layout().unwrap().layout_no, 2);
}
