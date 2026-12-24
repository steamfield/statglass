//! What one sample adds to an app's or a process's facts over part of its interval.
use statglass_collect::ProcessSample;
use statglass_schema::durable_usage::{HistoricalUsageMetric, PerMetric};
use statglass_store::usage::{UsageFacts, UsageSourceCoverage};

use super::RecordedResources;
use super::coverage::Coverage;

/// The part of a sample's interval that falls in one bucket, ms.
#[derive(Clone, Copy)]
pub(super) struct Part {
    pub(super) from: i64,
    pub(super) to: i64,
}
impl Part {
    fn ms(self) -> f64 {
        (self.to - self.from) as f64
    }
}

/// Marks `metric` measured over `part`, with what its source knew about the read.
pub(super) fn add_coverage(
    facts: &mut UsageFacts,
    coverage: &mut Coverage,
    metric: HistoricalUsageMetric,
    part: Part,
    source: UsageSourceCoverage,
) {
    let measured_ms = coverage.measured[metric].add(part.from, part.to);
    let covered = &mut facts.coverage[metric];
    covered.supported |= source.supported;
    covered.measured_ms += measured_ms;
    covered.causes |= source.causes;
}

/// Adds a GPU share of `pct` over `part`.
pub(super) fn add_gpu(
    facts: &mut UsageFacts,
    coverage: &mut Coverage,
    pct: f64,
    part: Part,
    source: UsageSourceCoverage,
) {
    if pct.is_finite() && pct >= 0.0 {
        facts.gpu_seconds += pct / 100.0 * part.ms() / 1000.0;
        add_coverage(facts, coverage, HistoricalUsageMetric::Gpu, part, source);
    }
}

/// Adds a process row's CPU, memory and energy over `part`, for the resources recorded.
pub(super) fn add_process(
    facts: &mut UsageFacts,
    coverage: &mut Coverage,
    row: &ProcessSample,
    part: Part,
    recorded: &RecordedResources,
    source: &PerMetric<UsageSourceCoverage>,
) {
    use HistoricalUsageMetric::{Cpu, Energy, Memory};
    let ms = part.ms();
    for metric in [Cpu, Memory, Energy] {
        if recorded.enabled[metric] && recorded.supported[metric] {
            add_coverage(facts, coverage, metric, part, source[metric]);
        }
    }
    if recorded.enabled[Cpu] && row.cpu_pct.is_finite() {
        facts.cpu_seconds += f64::from(row.cpu_pct.max(0.0)) / 100.0 * ms / 1000.0;
    }
    if recorded.enabled[Energy]
        && recorded.supported[Energy]
        && row.energy_j.is_finite()
        && row.interval_s > 0.0
    {
        facts.energy_j +=
            f64::from(row.energy_j.max(0.0)) / f64::from(row.interval_s) * ms / 1000.0;
    }
    if recorded.enabled[Memory] {
        facts.mem_byte_ms += row.mem_bytes as f64 * ms;
        facts.mem_peak_bytes = facts.mem_peak_bytes.max(row.mem_bytes);
        facts.present_ms += coverage.present.add(part.from, part.to);
    }
}
