//! Per-app usage recording in the engine: what is recorded, when the recorder starts over,
//! and its writes. Collector cadences and interests stay unchanged.

use std::collections::BTreeSet;
use std::sync::Arc;
use std::sync::atomic::Ordering;

use statglass_collect::{Collector, CollectorId, ProcessSample, SampleBuf, Tick, UsageObservation};
use statglass_schema::durable_usage::{HistoricalUsageMetric, PerMetric, UsageIncompleteCause};
use statglass_schema::lock::LockExt;
use statglass_schema::{Capabilities, Module, ceil_to};
use statglass_store::Writer;
use statglass_store::usage::{USAGE_BUCKET_MS, UsageBucket};

use super::Engine;
use crate::durable_usage::RecordedResources;

pub(super) fn next_bucket(at: i64) -> i64 {
    ceil_to(at, USAGE_BUCKET_MS)
}

/// Which resources to record: the module that switches each one, and what has to work on
/// this host for it to be measured. `processes`: the processes collector is sampled.
fn recorded_resources(
    disabled: &BTreeSet<Module>,
    net_history: bool,
    caps: &Capabilities,
    processes: bool,
) -> RecordedResources {
    let source = |metric| match metric {
        HistoricalUsageMetric::Cpu => (Module::Cpu, processes),
        HistoricalUsageMetric::Gpu => (Module::Gpu, caps.process_gpu),
        HistoricalUsageMetric::Memory => (Module::Memory, processes),
        HistoricalUsageMetric::Energy => (Module::Power, caps.process_energy),
        HistoricalUsageMetric::Network => (Module::Network, caps.process_network),
    };
    RecordedResources {
        enabled: PerMetric::from_fn(|metric| {
            let (module, _) = source(metric);
            let switched_on = metric != HistoricalUsageMetric::Network || net_history;
            switched_on && !disabled.contains(&module)
        }),
        supported: PerMetric::from_fn(|metric| source(metric).1),
    }
}

impl Engine {
    /// Records a persisted tick's process rows and queues the usage buckets it closed.
    pub(super) fn account_usage(&mut self, tick: Tick, rows: &[ProcessSample]) {
        let processes = self
            .slots
            .iter()
            .any(|s| s.active && s.collector.id() == CollectorId::PROCESSES);
        let recorded = recorded_resources(
            &self.settings.disabled,
            self.shared.net_history.load(Ordering::Acquire),
            &self.shared.caps.lock_ok(),
            processes,
        );
        let live = self.sink.live.clone();
        let mut usage = live.usage_recording();
        if usage.generation != self.usage_generation {
            return;
        }
        usage.recorder.record(tick, rows, &self.buf, &recorded);
        let grace = i64::from(self.interval_ms.max(statglass_collect::IDLE_MS)) * 3;
        let closed = usage
            .recorder
            .close_before(tick.wall_ms.saturating_sub(grace));
        // Hold the source lock through the queue write and the retain. Clear-history
        // takes this lock before its delete, so old writes precede it, and a reader
        // waits for the retain before it reads recent facts.
        let commits = self.sink.store.as_ref().map(Writer::usage_commits);
        let kept = closed.into_iter().map(|bucket| {
            let ticket = self.write_usage_bucket(Arc::clone(&bucket), tick.wall_ms);
            (ticket, bucket)
        });
        usage.update_owned(kept, tick.wall_ms, commits);
    }

    pub(super) fn flush_usage(&mut self, now: i64) {
        self.sync_usage_generation(now);
        let live = self.sink.live.clone();
        let usage = live.usage_recording();
        if usage.generation != self.usage_generation {
            return;
        }
        if self.persist_from.is_none() {
            for bucket in usage.recorder.snapshots() {
                self.write_usage_bucket(Arc::new(bucket), now);
            }
        }
    }

    /// Starts recording over after history was cleared. The network and GPU collectors count
    /// since their previous read, which is from before the clear, so they are released; the
    /// processes collector gets a new baseline from the re-probe like every other.
    pub(super) fn sync_usage_generation(&mut self, now: i64) {
        let generation = self.sink.live.usage_generation();
        if generation == self.usage_generation {
            return;
        }
        self.sink
            .live
            .usage_recording()
            .recorder
            .clear(next_bucket(now));
        self.usage_generation = generation;
        self.reprobe.all = true;
        for slot in &mut self.slots {
            if matches!(
                slot.collector.id(),
                CollectorId::NET_PER_PROCESS | CollectorId::GPU_PER_PROCESS
            ) {
                slot.release();
            }
        }
    }

    /// Queues `bucket`, returning its ticket once the writer accepted it.
    fn write_usage_bucket(&mut self, bucket: Arc<UsageBucket>, now: i64) -> Option<u64> {
        let store = self.sink.store.clone()?;
        let result = store.write_usage_bucket(self.host, bucket);
        let ticket = result.as_ref().ok().copied();
        self.store_result("usage bucket", result.map(drop), now);
        ticket
    }
}

/// Failed attribution sources lose their baseline and mark resource coverage incomplete.
pub(super) fn failed_read(collector: &mut dyn Collector, buf: &mut SampleBuf) {
    let metrics = collector.id().usage_metrics();
    if !metrics.is_empty() {
        collector.release();
    }
    for &metric in metrics {
        buf.set_usage_observation(
            metric,
            UsageObservation {
                span_ms: 0,
                causes: [Some(UsageIncompleteCause::ReadFailed), None, None, None],
            },
        );
    }
}
