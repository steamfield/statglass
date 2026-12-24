//! Source evidence for durable attribution, independent from emitted process rows: which
//! collectors measure which usage resources, and what each read could prove.
use statglass_schema::durable_usage::{HistoricalUsageMetric, PerMetric, UsageIncompleteCause};

use crate::{CollectorId, SampleBuf};

impl CollectorId {
    /// The processes collector: CPU, memory and CPU energy per process.
    pub const PROCESSES: Self = Self("processes");
    /// The per-process GPU time collector.
    pub const GPU_PER_PROCESS: Self = Self("gpu_per_process");
    /// The per-process network byte collector.
    pub const NET_PER_PROCESS: Self = Self("net_per_process");

    /// The usage resources this collector measures; empty for a collector that feeds no
    /// per-app usage.
    pub fn usage_metrics(self) -> &'static [HistoricalUsageMetric] {
        use HistoricalUsageMetric::{Cpu, Energy, Gpu, Memory, Network};
        match self {
            Self::PROCESSES => &[Cpu, Memory, Energy],
            Self::GPU_PER_PROCESS => &[Gpu],
            Self::NET_PER_PROCESS => &[Network],
            _ => &[],
        }
    }
}

/// What one read of a usage resource covered, and why it may not be the whole truth.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct UsageObservation {
    /// The time the read covers, ending at the tick; 0 when it only set a baseline.
    pub span_ms: u64,
    pub causes: [Option<UsageIncompleteCause>; 4],
}

impl UsageObservation {
    /// Whether the read saw everything: a process it does not list used nothing.
    pub fn is_complete(&self) -> bool {
        self.causes.iter().all(Option::is_none)
    }
}

impl SampleBuf {
    /// Records what this tick's read of `metric` covered.
    pub fn set_usage_observation(
        &mut self,
        metric: HistoricalUsageMetric,
        observation: UsageObservation,
    ) {
        self.usage[metric] = Some(observation);
    }

    /// This tick's observation of each resource; `None` for one that was not sampled.
    pub fn usage_observations(&self) -> &PerMetric<Option<UsageObservation>> {
        &self.usage
    }

    pub fn set_net_session_from_ns(&mut self, from_ns: u64) {
        self.net_session_from_ns = Some(from_ns);
    }
    pub fn net_session_from_ns(&self) -> Option<u64> {
        self.net_session_from_ns
    }

    /// Process source visibility includes rows skipped for missing rate baselines.
    pub fn observe_processes(&mut self, span_ms: u64, listed: u32, readable: u32, energy: bool) {
        let causes = [
            (listed > readable).then_some(UsageIncompleteCause::UnreadableProcess),
            (span_ms == 0 || self.processes.len() < readable as usize)
                .then_some(UsageIncompleteCause::NoBaseline),
            self.processes
                .iter()
                .any(|p| p.app.is_none())
                .then_some(UsageIncompleteCause::UnresolvedIdentity),
            None,
        ];
        let observation = UsageObservation { span_ms, causes };
        for &metric in CollectorId::PROCESSES.usage_metrics() {
            if metric != HistoricalUsageMetric::Energy || energy {
                self.set_usage_observation(metric, observation.clone());
            }
        }
    }
}
