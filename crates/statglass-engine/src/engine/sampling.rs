//! Reads the collectors due on a tick: releases the ones nobody wants any more, keeps each
//! value with the span it covers, and joins the network and GPU columns onto the process
//! rows.

use std::collections::BTreeSet;

use statglass_collect::{Cadence, ProcessSample, Sample, SampleBuf, Tick};
use statglass_schema::Module;
use statglass_schema::durable_usage::HistoricalUsageMetric;

use super::Engine;
use super::demand::{Demand, TickPlan, next_background_gpu_ns};
use super::slot::Slot;
use super::usage::failed_read;

/// A series' last value.
#[derive(Clone, Copy, Debug)]
pub(super) struct Reading {
    pub(super) value: f32,
    pub(super) at_ms: i64,
    /// The time the value covers for the rollups, ms: since its collector's previous read.
    /// `None` when there was none, and then the series' current period counts.
    pub(super) span_ms: Option<i64>,
}

impl Engine {
    /// Samples the collectors due on `t` into the scratch frame and the last readings, and
    /// returns the process rows with their network and GPU columns joined.
    pub(super) fn sample(&mut self, t: Tick) -> Vec<ProcessSample> {
        let demand = Demand::read(&self.shared, self.performance().is_on());
        self.detect.set_process_idle_ms(demand.process_idle_ms());
        let processes_due = demand
            .process_period_ms()
            .is_some_and(|period| self.proc_every.due_with(period, &t));
        let plan = demand.plan(processes_due, t.continuous_ns >= self.gpu_always_next_ns);

        self.scratch.clear();
        self.scratch.resize(self.readings.len(), f32::NAN);
        self.buf.clear();
        let processes_sampled = self.sample_slots(&t, &plan);
        if plan.gpu_follows_processes && processes_sampled {
            self.gpu_always_next_ns = next_background_gpu_ns(&t);
        }

        self.note_primary_iface();
        self.proc_gpu_span_ms = self
            .buf
            .process_gpu_span_ms()
            .map(|ms| i64::try_from(ms).unwrap_or(i64::MAX));
        take_process_rows(&mut self.buf)
    }

    /// Reads every slot that is due, in slot order. Returns whether the processes collector
    /// was one of them.
    fn sample_slots(&mut self, t: &Tick, plan: &TickPlan) -> bool {
        let ts = t.wall_ms;
        let mut processes_sampled = false;
        for slot in &mut self.slots {
            if let Cadence::OnDemand(interest) = slot.collector.cadence()
                && slot.demanded
                && !(slot.active && plan.held.has(interest))
            {
                slot.release();
            }
            let in_menu_bar = shows_any(&self.settings.menu_bar, slot.collector.modules());
            let interests = plan.interests(in_menu_bar, processes_sampled);
            let period_ms = plan.period_ms(&*slot.collector, interests);
            if !slot.due(t, period_ms) {
                continue;
            }
            processes_sampled |= slot.samples_processes();
            let first = self.buf.values().len();
            read_collector(slot, t, &mut self.buf);
            // Its series set changed: re-probed alone before the next tick's sample.
            self.reprobe.revised |= slot.revised();
            let span_ms = slot.note_read(ts);
            for sample in self.buf.values().get(first..).unwrap_or_default() {
                let Sample { key, value } = sample;
                let Some(&i) = self.layout.index.get(key) else {
                    continue;
                };
                if let (Some(raw), Some(reading)) =
                    (self.scratch.get_mut(i), self.readings.get_mut(i))
                {
                    *raw = *value;
                    *reading = Some(Reading {
                        value: *value,
                        at_ms: ts,
                        span_ms,
                    });
                }
            }
        }
        processes_sampled
    }

    /// Publishes a change of the primary interface, when the network collector re-read it.
    fn note_primary_iface(&mut self) {
        if let Some(primary) = self.buf.primary_iface()
            && *primary != self.primary_iface
        {
            self.primary_iface = primary.clone();
            self.publish_status();
        }
    }
}

fn shows_any(shown: &BTreeSet<Module>, modules: &[Module]) -> bool {
    modules.iter().any(|m| shown.contains(m))
}

/// Reads one collector into `buf`. A failure never stops the tick: it leaves no values, and
/// is logged at most once a minute.
fn read_collector(slot: &mut Slot, t: &Tick, buf: &mut SampleBuf) {
    let Err(e) = slot.collector.sample(t, buf) else {
        return;
    };
    failed_read(slot.collector.as_mut(), buf);
    if let Some(suppressed) = slot.errors.check(t.wall_ms) {
        tracing::warn!(
            collector = %slot.collector.id(),
            suppressed,
            "sample failed: {e}"
        );
    }
}

/// Takes this tick's process rows with their network and GPU columns filled in.
fn take_process_rows(buf: &mut SampleBuf) -> Vec<ProcessSample> {
    if buf.processes().is_empty() {
        return Vec::new();
    }
    let mut rows = buf.take_processes();
    if buf.process_net_measured() {
        join_network(&mut rows, buf);
    }
    if buf.process_gpu_measured() {
        join_gpu(&mut rows, buf);
    }
    rows
}

fn join_network(rows: &mut [ProcessSample], buf: &mut SampleBuf) {
    buf.sort_process_net();
    for row in rows {
        // Absent from the network batch: no traffic over the interval.
        let (rx, tx) = buf
            .net_of(row.pid)
            .map_or((0.0, 0.0), |n| (n.rx_bps, n.tx_bps));
        row.net_rx_bps = Some(rx);
        row.net_tx_bps = Some(tx);
    }
}

fn join_gpu(rows: &mut [ProcessSample], buf: &mut SampleBuf) {
    buf.sort_process_gpu();
    // A complete GPU read observes absent PIDs as zero; a partial read leaves their GPU
    // time unmeasured.
    let complete = buf.usage_observations()[HistoricalUsageMetric::Gpu]
        .as_ref()
        .is_none_or(|o| o.is_complete());
    let absent = complete.then_some(0.0);
    for row in rows {
        row.gpu_pct = buf.gpu_of(row.pid).map(|g| g.pct).or(absent);
    }
}
