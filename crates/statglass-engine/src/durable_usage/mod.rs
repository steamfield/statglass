//! All observed identities before display floors. Intervals are split while recording;
//! retained queries never prorate a stored bucket into invented precision.
use std::collections::BTreeMap;
use std::sync::Arc;

use statglass_collect::{ProcessSample, SampleBuf, Tick};
use statglass_schema::durable_usage::{HistoricalUsageMetric, PerMetric, UsageIncompleteCause};
use statglass_schema::floor_to;
use statglass_store::usage::{USAGE_BUCKET_MS, UsageBucket, cause_mask};

mod amounts;
mod coverage;
mod network;
mod open;
mod ring;
use amounts::{Part, add_gpu, add_process};
use open::{OpenBucket, Sizes};
pub(crate) use ring::UsageRecent;

/// Which resources a batch may be recorded for.
pub(crate) struct RecordedResources {
    /// The user has the resource's module (and network history) switched on.
    pub(crate) enabled: PerMetric<bool>,
    /// This host has a collector that measures the resource.
    pub(crate) supported: PerMetric<bool>,
}

/// Open buckets allow a slow source to complete earlier spans. Closed snapshots enter
/// the recent ring before the writer queue, so a durable/recent query cannot go backward.
#[derive(Default)]
pub(crate) struct UsageRecorder {
    open: BTreeMap<i64, OpenBucket>,
    minimum_ms: i64,
    /// Counts process batches, so an open bucket can tell which one an app's memory sum
    /// is of.
    batch: u64,
    /// How many apps and processes the last closed bucket held: the next one's size.
    size: Sizes,
    spare: Vec<OpenBucket>,
}

impl UsageRecorder {
    pub fn restart(&mut self, minimum_ms: i64) {
        self.minimum_ms = minimum_ms;
    }
    pub fn clear(&mut self, minimum_ms: i64) {
        self.open.clear();
        self.restart(minimum_ms);
    }
    pub fn drop_after(&mut self, at: i64) {
        self.open.retain(|_, b| b.bucket.to_ms <= at);
        self.minimum_ms = at;
    }

    /// `[from, to)` from the recording start on, split at bucket edges: each bucket's
    /// start and the part that falls in it.
    fn parts(&self, from: i64, to: i64) -> impl Iterator<Item = (i64, Part)> + use<> {
        let from = from.max(self.minimum_ms);
        let first = floor_to(from, USAGE_BUCKET_MS);
        let count = if to > from {
            (to - 1 - first) / USAGE_BUCKET_MS + 1
        } else {
            0
        };
        (0..count).map(move |i| {
            let start = first + i * USAGE_BUCKET_MS;
            let part = Part {
                from: from.max(start),
                to: to.min(start + USAGE_BUCKET_MS),
            };
            (start, part)
        })
    }

    /// The open bucket at `start`, opened when there is none.
    fn slot(&mut self, start: i64) -> &mut OpenBucket {
        let size = self.size;
        let spare = &mut self.spare;
        self.open.entry(start).or_insert_with(|| {
            if let Some(mut slot) = spare.pop() {
                slot.reopen(start, size);
                slot
            } else {
                OpenBucket::new(start, size)
            }
        })
    }

    /// Records one tick: what each source observed, the process rows and the network
    /// entries.
    pub fn record(
        &mut self,
        tick: Tick,
        rows: &[ProcessSample],
        buf: &SampleBuf,
        recorded: &RecordedResources,
    ) {
        self.sources(tick.wall_ms, buf, recorded);
        self.processes(tick.wall_ms, rows, buf, recorded);
        self.network(tick, buf, recorded);
        for slot in self.open.values_mut() {
            for (metric, source) in slot.bucket.source.iter_mut() {
                source.supported |= recorded.supported[metric];
            }
        }
    }

    fn sources(&mut self, ts: i64, buf: &SampleBuf, recorded: &RecordedResources) {
        for (metric, observation) in buf.usage_observations().iter() {
            let Some(observation) = observation else {
                continue;
            };
            if !recorded.enabled[metric] {
                continue;
            }
            let causes = observation
                .causes
                .iter()
                .flatten()
                .fold(0, |mask, cause| mask | cause_mask(*cause));
            let span = i64::try_from(observation.span_ms).unwrap_or(i64::MAX);
            for (start, part) in self.parts(ts.saturating_sub(span.max(1)), ts) {
                let slot = self.slot(start);
                let measured_ms = if span > 0 {
                    slot.source.measured[metric].add(part.from, part.to)
                } else {
                    0
                };
                let source = &mut slot.bucket.source[metric];
                source.supported = recorded.supported[metric];
                source.measured_ms += measured_ms;
                source.causes |= causes;
            }
        }
    }

    fn processes(
        &mut self,
        ts: i64,
        rows: &[ProcessSample],
        buf: &SampleBuf,
        recorded: &RecordedResources,
    ) {
        self.batch += 1;
        let gpu_span = buf
            .process_gpu_span_ms()
            .and_then(|ms| i64::try_from(ms).ok())
            .filter(|_| recorded.enabled[HistoricalUsageMetric::Gpu]);
        for row in rows {
            let app = row.app.clone().unwrap_or_else(|| row.name.clone());
            let span = (f64::from(row.interval_s) * 1000.0).round() as i64;
            if span <= 0 {
                continue;
            }
            self.process_use(ts.saturating_sub(span), ts, row, &app, recorded);
            if let (Some(gpu_span), Some(pct)) = (gpu_span, row.gpu_pct) {
                self.process_gpu(ts.saturating_sub(gpu_span), ts, row, &app, f64::from(pct));
            }
        }
        self.mark_unlisted_gpu(ts, rows, buf);
    }

    /// Adds a row's CPU, memory and energy over `[from, ts)` to its process and its app.
    fn process_use(
        &mut self,
        from: i64,
        ts: i64,
        row: &ProcessSample,
        name: &Arc<str>,
        recorded: &RecordedResources,
    ) {
        let batch = self.batch;
        for (start, part) in self.parts(from, ts) {
            let slot = self.slot(start);
            let source = slot.bucket.source;
            let (facts, coverage) = slot.process(row, name);
            add_process(facts, coverage, row, part, recorded, &source);
            let (facts, app) = slot.app(name);
            add_process(facts, &mut app.coverage, row, part, recorded, &source);
            if recorded.enabled[HistoricalUsageMetric::Memory] {
                let held = app.add_memory(batch, row.mem_bytes);
                facts.mem_peak_bytes = facts.mem_peak_bytes.max(held);
            }
        }
    }

    /// Adds a row's GPU share over `[from, ts)`, the GPU read's own span.
    fn process_gpu(&mut self, from: i64, ts: i64, row: &ProcessSample, name: &Arc<str>, pct: f64) {
        for (start, part) in self.parts(from, ts) {
            let slot = self.slot(start);
            let source = slot.bucket.source[HistoricalUsageMetric::Gpu];
            let (facts, coverage) = slot.process(row, name);
            add_gpu(facts, coverage, pct, part, source);
            let (facts, app) = slot.app(name);
            add_gpu(facts, &mut app.coverage, pct, part, source);
        }
    }

    /// GPU evidence for a pid missing from process rows cannot acquire an invented
    /// process instance or app identity. Keep the source explicitly incomplete.
    fn mark_unlisted_gpu(&mut self, ts: i64, rows: &[ProcessSample], buf: &SampleBuf) {
        let all_listed = buf
            .process_gpu()
            .iter()
            .all(|g| rows.iter().any(|p| p.pid == g.pid));
        if all_listed {
            return;
        }
        let from = ts.saturating_sub(buf.process_gpu_span_ms().unwrap_or(0) as i64);
        for slot in self.open.values_mut() {
            if slot.bucket.from_ms < ts && slot.bucket.to_ms >= from {
                slot.bucket.source[HistoricalUsageMetric::Gpu].causes |=
                    cause_mask(UsageIncompleteCause::UnresolvedIdentity);
            }
        }
    }

    pub fn buckets(&self) -> impl Iterator<Item = &UsageBucket> {
        self.open.values().map(|s| &s.bucket)
    }
    pub fn snapshots(&self) -> Vec<UsageBucket> {
        self.buckets().cloned().collect()
    }

    /// Closes the buckets that end at or before `before` and returns them, oldest first.
    pub fn close_before(&mut self, before: i64) -> Vec<Arc<UsageBucket>> {
        let spare = &mut self.spare;
        let size = &mut self.size;
        self.open
            .extract_if(.., |_, slot| slot.bucket.to_ms <= before)
            .map(|(_, mut slot)| {
                let bucket = slot.close();
                spare.push(slot);
                *size = Sizes::of(&bucket);
                Arc::new(bucket)
            })
            .collect()
    }
}

#[cfg(test)]
mod tests;
