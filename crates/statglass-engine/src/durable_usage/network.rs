//! Records per-app network bytes: exact ones split over their interval, and late ones,
//! whose transfer time is unknown, apart from them.
use statglass_collect::{Interval, ProcessNet, SampleBuf, Tick};
use statglass_schema::durable_usage::{
    HistoricalUsageMetric, UsageIncompleteCause, UsageNetworkUncertainty,
};
use statglass_schema::floor_to;
use statglass_store::usage::{USAGE_BUCKET_MS, UsageSourceCoverage, cause_mask};

use super::amounts::add_coverage;
use super::{RecordedResources, UsageRecorder};

impl UsageRecorder {
    /// Records this tick's per-app network bytes, when the collector measured.
    pub(super) fn network(&mut self, tick: Tick, buf: &SampleBuf, recorded: &RecordedResources) {
        if !recorded.enabled[HistoricalUsageMetric::Network] {
            return;
        }
        let Some(interval) = buf.process_net_interval() else {
            return;
        };
        let span = i64::try_from(interval.now_ns.saturating_sub(interval.prev_ns) / 1_000_000)
            .unwrap_or(i64::MAX);
        if span <= 0 {
            return;
        }
        let supported = recorded.supported[HistoricalUsageMetric::Network];
        for row in buf.process_net() {
            self.network_bytes(tick.wall_ms, span, row, supported);
            if row.late_rx_bytes > 0 || row.late_tx_bytes > 0 {
                self.late_network(tick, interval, row, buf);
            }
        }
    }

    /// Splits a row's bytes over the `span` ms before `ts` by time, conserving the total.
    fn network_bytes(&mut self, ts: i64, span: i64, row: &ProcessNet, supported: bool) {
        let origin = ts.saturating_sub(span);
        for (start, part) in self.parts(origin, ts) {
            let slot = self.slot(start);
            let source = &mut slot.bucket.source[HistoricalUsageMetric::Network];
            let Some(name) = &row.identity else {
                source.causes |= cause_mask(UsageIncompleteCause::UnresolvedIdentity);
                continue;
            };
            let source = UsageSourceCoverage {
                supported,
                ..*source
            };
            let bytes_until = |bytes: u64, at: i64| {
                u128::from(bytes) * u128::try_from(at - origin).unwrap_or(0) / span as u128
            };
            let portion = |bytes: u64| {
                let part = bytes_until(bytes, part.to) - bytes_until(bytes, part.from);
                u64::try_from(part).unwrap_or(u64::MAX)
            };
            let (facts, app) = slot.app(name);
            facts.network_rx_bytes = facts.network_rx_bytes.saturating_add(portion(row.rx_bytes));
            facts.network_tx_bytes = facts.network_tx_bytes.saturating_add(portion(row.tx_bytes));
            add_coverage(
                facts,
                &mut app.coverage,
                HistoricalUsageMetric::Network,
                part,
                source,
            );
        }
    }

    /// Records bytes whose owner became known after the transfer: they belong somewhere
    /// between the network session's start and now, so they stay out of exact totals.
    fn late_network(&mut self, tick: Tick, interval: Interval, row: &ProcessNet, buf: &SampleBuf) {
        let since = buf.net_session_from_ns().unwrap_or(interval.prev_ns);
        let ago =
            i64::try_from(tick.continuous_ns.saturating_sub(since) / 1_000_000).unwrap_or(i64::MAX);
        let start = floor_to(tick.wall_ms.saturating_sub(1), USAGE_BUCKET_MS);
        self.slot(start)
            .bucket
            .uncertain_network
            .push(UsageNetworkUncertainty {
                app_name: row.identity.as_ref().map(ToString::to_string),
                possible_from_ms: tick.wall_ms.saturating_sub(ago),
                possible_to_ms: tick.wall_ms,
                rx_bytes: row.late_rx_bytes,
                tx_bytes: row.late_tx_bytes,
                records: 1,
            });
    }
}
