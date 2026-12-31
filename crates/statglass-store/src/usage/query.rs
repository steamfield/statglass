//! Shared query projection and source completeness, after durable/recent reconciliation.
use std::collections::BTreeMap;

use super::{UsageFacts, UsageSourceCoverage, cause_mask, causes};
use statglass_schema::durable_usage::*;

#[derive(Default)]
pub(crate) struct QueryFacts {
    pub apps: BTreeMap<String, UsageFacts>,
    pub processes: BTreeMap<(i32, i64, String), UsageFacts>,
    pub source: PerMetric<UsageSourceCoverage>,
    pub spans: Vec<UsageHistorySpan>,
    pub boundary: bool,
    pub recorded_from: Option<i64>,
    pub retained_from: i64,
    pub uncertainty: Vec<UsageNetworkUncertainty>,
}

impl QueryFacts {
    pub fn observe(&mut self, from: i64, to: i64, source: PerMetric<UsageSourceCoverage>) {
        for (metric, coverage) in self.source.iter_mut() {
            coverage.merge(&source[metric]);
        }
        self.spans.push(UsageHistorySpan {
            from_ms: from,
            to_ms: to,
            resolution_ms: (to - from) as u64,
        });
    }

    pub fn range(&self, from: i64, to: i64) -> UsageHistoryRange {
        let mut spans = self.spans.clone();
        spans.sort_by_key(|s| s.from_ms);
        let mut merged: Vec<UsageHistorySpan> = Vec::new();
        for s in spans {
            if let Some(last) = merged.last_mut()
                && last.to_ms == s.from_ms
                && last.resolution_ms == s.resolution_ms
            {
                last.to_ms = s.to_ms;
            } else {
                merged.push(s);
            }
        }
        let coverage = self
            .source
            .iter()
            .map(|(metric, c)| {
                let mut mask = c.causes;
                if self.boundary {
                    mask |= cause_mask(UsageIncompleteCause::PartialBoundary);
                }
                if c.measured_ms < (to - from) as u64 {
                    mask |= cause_mask(if self.recorded_from.is_none_or(|s| from < s) {
                        UsageIncompleteCause::NotRecorded
                    } else if from < self.retained_from {
                        UsageIncompleteCause::Pruned
                    } else {
                        UsageIncompleteCause::SamplingGap
                    });
                }
                if metric == HistoricalUsageMetric::Network && !self.uncertainty.is_empty() {
                    mask |= cause_mask(UsageIncompleteCause::UncertainNetworkTime);
                }
                UsageMetricCoverage {
                    metric,
                    coverage: UsageResourceCoverage {
                        supported: c.supported,
                        measured_ms: c.measured_ms,
                        complete: c.supported && mask == 0 && c.measured_ms == (to - from) as u64,
                        causes: causes(mask),
                    },
                }
            })
            .collect();
        UsageHistoryRange {
            requested_from_ms: from,
            requested_to_ms: to,
            spans: merged,
            coverage,
        }
    }
}

/// One app's or process's figures over `range`. A resource the source did not measure
/// reads as unavailable; one measured completely, with no `facts`, reads as zero.
pub(crate) fn figures(
    facts: Option<&UsageFacts>,
    range: &UsageHistoryRange,
) -> HistoricalUsageFigures {
    use HistoricalUsageMetric::{Cpu, Energy, Gpu, Memory, Network};
    let source = |metric: HistoricalUsageMetric| {
        range
            .coverage
            .iter()
            .find(|c| c.metric == metric)
            .map(|c| &c.coverage)
    };
    let available = |metric: HistoricalUsageMetric| {
        source(metric).is_some_and(|c| c.supported && c.measured_ms > 0)
            && facts.is_some_and(|f| f.coverage[metric].measured_ms > 0)
    };
    let absent_zero = |metric: HistoricalUsageMetric| {
        facts.is_none() && source(metric).is_some_and(|c| c.complete)
    };
    let seconds = |metric: HistoricalUsageMetric| {
        source(metric).map_or(0.0, |c| c.measured_ms as f64 / 1000.0)
    };
    let f = facts.cloned().unwrap_or_default();
    let mut coverage = range.coverage.clone();
    if facts.is_some() {
        for out in &mut coverage {
            let row = f.coverage[out.metric];
            out.coverage.complete &=
                row.supported && row.causes == 0 && row.measured_ms == out.coverage.measured_ms;
            out.coverage.measured_ms = row.measured_ms;
            for cause in causes(row.causes) {
                if !out.coverage.causes.contains(&cause) {
                    out.coverage.causes.push(cause);
                }
            }
        }
    }
    HistoricalUsageFigures {
        cpu_avg_pct: if available(Cpu) {
            Some(f.cpu_seconds / seconds(Cpu) * 100.0)
        } else {
            absent_zero(Cpu).then_some(0.0)
        },
        gpu_avg_pct: if available(Gpu) {
            Some(f.gpu_seconds / seconds(Gpu) * 100.0)
        } else {
            absent_zero(Gpu).then_some(0.0)
        },
        mem_peak_bytes: if available(Memory) {
            Some(f.mem_peak_bytes)
        } else {
            absent_zero(Memory).then_some(0)
        },
        mem_avg_bytes: if available(Memory) && f.present_ms > 0 {
            Some((f.mem_byte_ms / f.present_ms as f64).round() as u64)
        } else {
            absent_zero(Memory).then_some(0)
        },
        energy_j: if available(Energy) {
            Some(f.energy_j)
        } else {
            absent_zero(Energy).then_some(0.0)
        },
        cpu_power_w: if available(Energy) {
            Some(f.energy_j / seconds(Energy))
        } else {
            absent_zero(Energy).then_some(0.0)
        },
        network_rx_bytes: if available(Network) {
            Some(f.network_rx_bytes)
        } else {
            absent_zero(Network).then_some(0)
        },
        network_tx_bytes: if available(Network) {
            Some(f.network_tx_bytes)
        } else {
            absent_zero(Network).then_some(0)
        },
        coverage,
    }
}

pub(crate) fn rank(f: &HistoricalUsageFigures, by: HistoricalUsageMetric) -> f64 {
    match by {
        HistoricalUsageMetric::Cpu => f.cpu_avg_pct.unwrap_or(0.0),
        HistoricalUsageMetric::Gpu => f.gpu_avg_pct.unwrap_or(0.0),
        HistoricalUsageMetric::Memory => f.mem_peak_bytes.unwrap_or(0) as f64,
        HistoricalUsageMetric::Energy => f.energy_j.unwrap_or(0.0),
        HistoricalUsageMetric::Network => {
            f.network_rx_bytes
                .unwrap_or(0)
                .saturating_add(f.network_tx_bytes.unwrap_or(0)) as f64
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unsupported_network_has_no_value_even_for_an_absent_app() {
        let mut query = QueryFacts::default();
        let mut source = PerMetric::default();
        source[HistoricalUsageMetric::Cpu] = UsageSourceCoverage {
            supported: true,
            measured_ms: 10_000,
            causes: 0,
        };
        query.observe(0, 10_000, source);
        let range = query.range(0, 10_000);
        let facts = UsageFacts {
            cpu_seconds: 1.0,
            coverage: source,
            ..UsageFacts::default()
        };
        for app in [figures(Some(&facts), &range), figures(None, &range)] {
            let network = &app.coverage[HistoricalUsageMetric::Network.index()].coverage;
            assert!(!network.supported);
            assert!(!network.complete);
            assert_eq!(network.measured_ms, 0);
            assert_eq!((app.network_rx_bytes, app.network_tx_bytes), (None, None));
        }
    }

    #[test]
    fn an_app_without_network_observations_keeps_host_support() {
        let mut query = QueryFacts::default();
        let mut source = PerMetric::default();
        source[HistoricalUsageMetric::Network] = UsageSourceCoverage {
            supported: true,
            measured_ms: 10_000,
            causes: 0,
        };
        query.observe(0, 10_000, source);
        let facts = UsageFacts {
            cpu_seconds: 1.0,
            ..UsageFacts::default()
        };
        let app = figures(Some(&facts), &query.range(0, 10_000));
        let network = app
            .coverage
            .iter()
            .find(|c| c.metric == HistoricalUsageMetric::Network)
            .unwrap();
        assert!(network.coverage.supported);
        assert!(!network.coverage.complete);
        assert_eq!(network.coverage.measured_ms, 0);
        assert_eq!((app.network_rx_bytes, app.network_tx_bytes), (None, None));
    }
}
