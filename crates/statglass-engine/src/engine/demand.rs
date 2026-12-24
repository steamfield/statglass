//! Which interests are due on a tick and which are only held: decided from what windows
//! and settings ask for, the mode and the clock, without touching a collector.

use std::sync::atomic::Ordering;

use statglass_collect::{Cadence, Collector, Interests, Tick};

use super::cadence::{
    PERFORMANCE_IDLE_PROCESS_MS, PERFORMANCE_VISIBLE_MS, performance_period, performance_slowdown,
};
use super::control::Shared;
use crate::usage::USAGE_BUCKET_MS;

/// What windows, settings and the mode ask for, read once at the start of a tick.
#[derive(Clone, Copy, Debug)]
pub(super) struct Demand {
    /// Performance mode is on (D-088).
    performance: bool,
    /// A visible window shows detail; without one the engine is in the background (D-094).
    detail: bool,
    /// How often process rows are wanted, ms; `None` when no window shows them.
    process_period_ms: Option<u32>,
    network: bool,
    gpu: bool,
    ports: bool,
    /// The "Network history" setting (D-089).
    net_history: bool,
}

impl Demand {
    pub(super) fn read(shared: &Shared, performance: bool) -> Self {
        Self {
            performance,
            detail: shared.detail.load(Ordering::Acquire) > 0,
            process_period_ms: shared.process_period_ms(),
            network: shared.network.load(Ordering::Acquire),
            gpu: shared.gpu.load(Ordering::Acquire),
            ports: shared.ports.load(Ordering::Acquire),
            net_history: shared.net_history.load(Ordering::Acquire),
        }
    }

    /// Whether idle collectors run at Performance mode's slow periods, which the
    /// background uses too (D-094).
    fn slowed(&self) -> bool {
        self.performance || !self.detail
    }

    /// The process collector's period while no window wants process rows, ms.
    pub(super) fn process_idle_ms(&self) -> u32 {
        if self.slowed() {
            PERFORMANCE_IDLE_PROCESS_MS
        } else {
            statglass_collect::IDLE_MS
        }
    }

    /// How often windows get process rows, ms: in Performance mode at most every 2 s
    /// (D-088). `None` when no window shows them.
    pub(super) fn process_period_ms(&self) -> Option<u32> {
        let period = self.process_period_ms?;
        Some(if self.performance {
            period.max(PERFORMANCE_VISIBLE_MS)
        } else {
            period
        })
    }

    /// Whether GPU time is recorded with no GPU view open. Per-app GPU over a range (D-099)
    /// needs GPU time through every usage bucket, tray-only included, so outside Performance
    /// mode the GPU collector is held like network history and joins a process sample at most
    /// once per 10 s bucket (each 30 s background sample; every tenth 1 s one). A share
    /// covers the time since the previous GPU sample, so averages over the samples stay
    /// right. A GPU view still gets it on every process tick. Without the entitlement (App
    /// Store) its slot is inactive and this costs nothing.
    fn background_gpu(&self) -> bool {
        !self.performance
    }

    /// This tick's plan. `processes_due`: a window's process period has passed.
    /// `background_gpu_due`: a usage bucket's worth of time has passed since GPU time last
    /// joined a process sample.
    ///
    /// Process interest counts only on the ticks its period is due, so a window that wants
    /// rows every 5 s does not make the collector run every tick. The columns that join the
    /// rows are sampled on the same ticks and cover the same span.
    pub(super) fn plan(&self, processes_due: bool, background_gpu_due: bool) -> TickPlan {
        let wants_processes = self.process_period_ms.is_some();
        let processes = wants_processes && processes_due;
        let due = Interests {
            processes,
            detail: self.detail,
            // A visible window shows everything; otherwise per collector, by the menu bar.
            live: self.detail,
            network_processes: self.network && processes,
            gpu_processes: self.gpu && processes,
            port_processes: self.ports && processes,
        };
        let held = Interests {
            processes: wants_processes,
            network_processes: (wants_processes && self.network) || self.net_history,
            gpu_processes: (wants_processes && self.gpu) || self.background_gpu(),
            port_processes: wants_processes && self.ports,
            ..due
        };
        TickPlan {
            due,
            held,
            network_follows_processes: self.net_history,
            gpu_follows_processes: self.background_gpu() && background_gpu_due,
            slowed: self.slowed(),
            backgrounded: !self.detail,
        }
    }
}

/// What to sample on one tick.
#[derive(Clone, Copy, Debug)]
pub(super) struct TickPlan {
    /// The interests due this tick.
    due: Interests,
    /// Who holds each interest, due this tick or not: an on-demand collector is released
    /// only when its interest is gone.
    pub(super) held: Interests,
    /// Network history samples per-app bytes on every tick the processes collector
    /// samples, tray-only included, and keeps the session open meanwhile (D-089).
    network_follows_processes: bool,
    /// GPU time joins this tick's process sample, if there is one (D-099).
    pub(super) gpu_follows_processes: bool,
    slowed: bool,
    backgrounded: bool,
}

impl TickPlan {
    /// The interests one collector sees. `in_menu_bar`: the menu bar shows one of its
    /// modules. `processes_sampled`: the processes collector, which comes before the
    /// collectors that join its rows, sampled on this tick.
    pub(super) fn interests(&self, in_menu_bar: bool, processes_sampled: bool) -> Interests {
        Interests {
            live: self.due.live || in_menu_bar,
            network_processes: self.due.network_processes
                || (self.network_follows_processes && processes_sampled),
            gpu_processes: self.due.gpu_processes
                || (self.gpu_follows_processes && processes_sampled),
            ..self.due
        }
    }

    /// The period `collector` is sampled at with these `interests`, slowed further in the
    /// background and Performance mode, ms. `None` when it is not sampled.
    pub(super) fn period_ms(&self, collector: &dyn Collector, interests: Interests) -> Option<u32> {
        let cadence: Cadence = collector.cadence();
        let period = cadence.period_ms(interests)?;
        if !self.slowed {
            return Some(period);
        }
        let slowdown = performance_slowdown(collector, cadence, interests, self.backgrounded);
        Some(performance_period(slowdown, period))
    }
}

/// When GPU time next joins a process sample with no GPU view open, after joining one on
/// `t` (`continuous_ns`): a usage bucket later, less half a tick of slack so timer jitter
/// does not push it a tick further.
pub(super) fn next_background_gpu_ns(t: &Tick) -> u64 {
    let wait_ms = u64::try_from(USAGE_BUCKET_MS)
        .unwrap_or(0)
        .saturating_sub(u64::from(t.interval_ms) / 2);
    t.continuous_ns.saturating_add(wait_ms * 1_000_000)
}
