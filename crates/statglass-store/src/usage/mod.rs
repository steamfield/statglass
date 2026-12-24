//! Durable interval usage facts (D-120). Recorder inputs precede any floor or ranking.
//! Per-resource values are kept in a [`PerMetric`], whose order is the file format's.

pub(crate) mod codec;
pub(crate) mod frames;
pub(crate) mod query;

pub(crate) const SCHEMA: &str = include_str!("schema.sql");

use std::sync::Arc;

use statglass_schema::durable_usage::{PerMetric, UsageIncompleteCause, UsageNetworkUncertainty};

pub const USAGE_BUCKET_MS: i64 = 10_000;
/// Process-detail floor (D-121): below 0.1% of one core, no GPU and under 100 MB peak
/// RAM, a process instance keeps no row of its own. App facts keep it.
pub const PROCESS_MIN_CPU_SHARE: f64 = 0.001;
pub const PROCESS_MIN_MEM_BYTES: u64 = 100_000_000;

/// Source observation for one resource. A full duration does not imply completeness.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct UsageSourceCoverage {
    pub supported: bool,
    pub measured_ms: u64,
    /// Union of [`cause_mask`] values; zero only when the source can prove complete.
    pub causes: u32,
}

impl UsageSourceCoverage {
    /// Folds in the coverage of a disjoint time interval.
    pub fn merge(&mut self, other: &Self) {
        self.supported |= other.supported;
        self.measured_ms = self.measured_ms.saturating_add(other.measured_ms);
        self.causes |= other.causes;
    }
}

/// Mergeable observations; no display averages, holds or inferred absent zeros.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct UsageFacts {
    pub cpu_seconds: f64,
    pub gpu_seconds: f64,
    pub energy_j: f64,
    /// For apps, maximum of the processes summed at the same source sample.
    pub mem_peak_bytes: u64,
    pub mem_byte_ms: f64,
    pub present_ms: u64,
    pub network_rx_bytes: u64,
    pub network_tx_bytes: u64,
    pub coverage: PerMetric<UsageSourceCoverage>,
}

impl UsageFacts {
    /// Fold disjoint time intervals. Callers compute concurrent app RAM before this.
    pub fn merge(&mut self, other: &Self) {
        self.cpu_seconds += other.cpu_seconds;
        self.gpu_seconds += other.gpu_seconds;
        self.energy_j += other.energy_j;
        self.mem_peak_bytes = self.mem_peak_bytes.max(other.mem_peak_bytes);
        self.mem_byte_ms += other.mem_byte_ms;
        self.present_ms = self.present_ms.saturating_add(other.present_ms);
        self.network_rx_bytes = self.network_rx_bytes.saturating_add(other.network_rx_bytes);
        self.network_tx_bytes = self.network_tx_bytes.saturating_add(other.network_tx_bytes);
        for (metric, coverage) in self.coverage.iter_mut() {
            coverage.merge(&other.coverage[metric]);
        }
    }

    /// Whether a process instance did enough over `duration_ms` to keep its own detail
    /// row (D-121). App rows are recorded from every instance regardless.
    pub fn is_active_process(&self, duration_ms: i64) -> bool {
        self.cpu_seconds >= PROCESS_MIN_CPU_SHARE * duration_ms as f64 / 1000.0
            || self.gpu_seconds > 0.0
            || self.mem_peak_bytes >= PROCESS_MIN_MEM_BYTES
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct UsageAppFacts {
    pub name: Arc<str>,
    pub facts: UsageFacts,
}

/// Original process-instance identity, retained independently from app totals.
#[derive(Clone, Debug, PartialEq)]
pub struct UsageProcessFacts {
    pub app_name: Arc<str>,
    pub pid: i32,
    pub start_time_us: i64,
    pub name: Arc<str>,
    pub facts: UsageFacts,
}

/// One finest-resolution host bucket. Partial observation is represented by coverage,
/// never by manufacturing a complete ten seconds. Source facts include every observed
/// identity; queries, not recording, select the ten leaders.
#[derive(Clone, Debug, PartialEq)]
pub struct UsageBucket {
    pub from_ms: i64,
    pub to_ms: i64,
    pub source: PerMetric<UsageSourceCoverage>,
    pub apps: Vec<UsageAppFacts>,
    pub processes: Vec<UsageProcessFacts>,
    /// Raw uncertainty records, normally records=1. Exact totals exclude these bytes.
    pub uncertain_network: Vec<UsageNetworkUncertainty>,
}

pub const fn cause_mask(cause: UsageIncompleteCause) -> u32 {
    1 << match cause {
        UsageIncompleteCause::NotRecorded => 0,
        UsageIncompleteCause::Pruned => 1,
        UsageIncompleteCause::SamplingGap => 2,
        UsageIncompleteCause::ReadFailed => 3,
        UsageIncompleteCause::NoBaseline => 4,
        UsageIncompleteCause::UnreadableProcess => 5,
        UsageIncompleteCause::UnresolvedIdentity => 6,
        UsageIncompleteCause::IdentityLimit => 7,
        UsageIncompleteCause::UncertainNetworkTime => 8,
        UsageIncompleteCause::PartialBoundary => 9,
        UsageIncompleteCause::ResourceLimit => 10,
    }
}

pub fn causes(mask: u32) -> Vec<UsageIncompleteCause> {
    use UsageIncompleteCause::*;
    [
        NotRecorded,
        Pruned,
        SamplingGap,
        ReadFailed,
        NoBaseline,
        UnreadableProcess,
        UnresolvedIdentity,
        IdentityLimit,
        UncertainNetworkTime,
        PartialBoundary,
        ResourceLimit,
    ]
    .into_iter()
    .filter(|cause| mask & cause_mask(*cause) != 0)
    .collect()
}

/// A discovery bucket is replayed as a whole; identical observations within it
/// are legitimate multiplicity, rather than duplicate delivery.
pub(crate) fn grouped_uncertainty(
    items: &[UsageNetworkUncertainty],
) -> crate::Result<Vec<UsageNetworkUncertainty>> {
    let mut grouped = std::collections::BTreeMap::new();
    for u in items {
        let key = (u.app_name.clone(), u.possible_from_ms, u.possible_to_ms);
        let value = grouped
            .entry(key)
            .or_insert_with(|| UsageNetworkUncertainty {
                rx_bytes: 0,
                tx_bytes: 0,
                records: 0,
                ..u.clone()
            });
        value.rx_bytes = value
            .rx_bytes
            .checked_add(u.rx_bytes)
            .ok_or_else(|| crate::StoreError::Usage("uncertainty overflow".into()))?;
        value.tx_bytes = value
            .tx_bytes
            .checked_add(u.tx_bytes)
            .ok_or_else(|| crate::StoreError::Usage("uncertainty overflow".into()))?;
        value.records = value
            .records
            .checked_add(u.records)
            .ok_or_else(|| crate::StoreError::Usage("uncertainty overflow".into()))?;
    }
    Ok(grouped.into_values().collect())
}

/// Reject malformed input before queuing a write; invalid observations never become zeros.
pub(crate) fn validate_bucket(bucket: &UsageBucket) -> crate::Result<()> {
    use crate::StoreError;
    if bucket.from_ms.rem_euclid(USAGE_BUCKET_MS) != 0
        || bucket.to_ms.checked_sub(bucket.from_ms) != Some(USAGE_BUCKET_MS)
        || !statglass_schema::is_js_safe(bucket.from_ms)
        || !statglass_schema::is_js_safe(bucket.to_ms)
    {
        return Err(StoreError::Usage(
            "usage bucket must be one aligned ten-second interval".into(),
        ));
    }
    for facts in bucket
        .apps
        .iter()
        .map(|a| &a.facts)
        .chain(bucket.processes.iter().map(|p| &p.facts))
    {
        if [
            facts.cpu_seconds,
            facts.gpu_seconds,
            facts.energy_j,
            facts.mem_byte_ms,
        ]
        .iter()
        .any(|v| !v.is_finite() || *v < 0.0)
            || facts
                .coverage
                .iter()
                .any(|(_, c)| c.measured_ms > USAGE_BUCKET_MS as u64)
        {
            return Err(StoreError::Usage("invalid usage facts or duration".into()));
        }
    }
    if bucket
        .source
        .iter()
        .any(|(_, c)| c.measured_ms > USAGE_BUCKET_MS as u64)
    {
        return Err(StoreError::Usage("invalid source duration".into()));
    }
    Ok(())
}

/// How far queued usage buckets are on disk ([`crate::Writer::usage_commits`]).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct UsageCommits {
    /// Every ticket up to here was in a committed batch, unless it failed.
    pub committed: u64,
    /// Tickets up to here may have failed; only later ones are known durable.
    pub failed_through: u64,
}

impl UsageCommits {
    /// Whether the bucket queued with `ticket` is committed: a reader that starts now
    /// finds it on disk.
    pub fn durable(self, ticket: u64) -> bool {
        ticket <= self.committed && ticket > self.failed_through
    }
}

#[cfg(test)]
mod tests {
    use statglass_schema::durable_usage::HistoricalUsageMetric::Cpu;

    use super::*;

    #[test]
    fn rollups_keep_integrals_and_concurrent_peak_without_summing_peaks() {
        let mut a = UsageFacts {
            cpu_seconds: 3.0,
            energy_j: 2.0,
            mem_peak_bytes: 100,
            mem_byte_ms: 80000.0,
            present_ms: 1000,
            ..UsageFacts::default()
        };
        let b = UsageFacts {
            cpu_seconds: 5.0,
            energy_j: 4.0,
            mem_peak_bytes: 150,
            mem_byte_ms: 120000.0,
            present_ms: 1000,
            ..UsageFacts::default()
        };
        a.merge(&b);
        assert_eq!(a.cpu_seconds, 8.0);
        assert_eq!(a.energy_j, 6.0);
        assert_eq!(a.mem_peak_bytes, 150);
        assert_eq!(a.mem_byte_ms / a.present_ms as f64, 100.0);
    }

    #[test]
    fn a_full_duration_retains_source_incompleteness_when_rolled_up() {
        let mut a = UsageFacts::default();
        a.coverage[Cpu] = UsageSourceCoverage {
            supported: true,
            measured_ms: 10000,
            causes: 0,
        };
        let mut b = a.clone();
        b.coverage[Cpu].causes = cause_mask(UsageIncompleteCause::UnreadableProcess);
        a.merge(&b);
        assert_eq!(a.coverage[Cpu].measured_ms, 20000);
        assert_eq!(
            causes(a.coverage[Cpu].causes),
            vec![UsageIncompleteCause::UnreadableProcess]
        );
    }
}
