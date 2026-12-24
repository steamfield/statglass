//! Merges bucket rows into per-series points on the [`Slots`] grid, leaving out the
//! buckets a gap covers.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::sync::Arc;

use statglass_schema::{Catalog, Gap, Module, SeriesKey, Tier};

use super::tiers::in_recent_range;
use crate::error::{Result, StoreError};
use crate::slots::{Acc, Slots};
use crate::types::{BucketRow, HistoryQuery, Point, SeriesPoints};

/// A history read in progress: per-series accumulators on the [`Slots`] grid.
pub(super) struct Merge<'q> {
    q: &'q HistoryQuery,
    pub(super) slots: Slots,
    /// The series to keep; `None` keeps every series a selector matches.
    keys: Option<&'q BTreeSet<SeriesKey>>,
    /// Buckets ending after this are still open and do not move `complete_to_ms`.
    closed_before: i64,
    /// End of the newest closed bucket that contributed a value.
    pub(super) complete_to_ms: i64,
    /// Result series in key order.
    index: BTreeMap<SeriesKey, usize>,
    /// Per series, accumulators by slot index.
    accs: Vec<SeriesMerge>,
    /// Buckets one of these covers whole are left out.
    gaps: &'q [Gap],
    module_gaps: HashMap<Option<Module>, GapSpans>,
}

/// Merged `(start, end)` gap spans, by start.
type GapSpans = Arc<[(i64, i64)]>;

/// One result series: its accumulators by slot and the gaps that apply to its module.
struct SeriesMerge {
    slots: BTreeMap<i64, Acc>,
    gaps: Option<GapSpans>,
}

/// The host-wide gaps and those of `module`, overlapping ones joined. `gaps` is ordered
/// by start; an open gap runs to `i64::MAX`.
fn gap_spans(gaps: &[Gap], module: Option<Module>) -> GapSpans {
    let mut spans: Vec<(i64, i64)> = Vec::new();
    for g in gaps
        .iter()
        .filter(|g| g.module.is_none() || g.module == module)
    {
        let end = g.end_ms.unwrap_or(i64::MAX);
        if let Some((_, previous_end)) = spans.last_mut()
            && g.start_ms <= *previous_end
        {
            *previous_end = (*previous_end).max(end);
        } else {
            spans.push((g.start_ms, end));
        }
    }
    spans.into()
}

impl<'q> Merge<'q> {
    /// An empty merge of `q` that keeps every selected series and applies no gaps.
    pub(super) fn new(q: &'q HistoryQuery, slots: Slots) -> Self {
        Self {
            q,
            slots,
            keys: None,
            closed_before: i64::MAX,
            complete_to_ms: q.from_ms,
            index: BTreeMap::new(),
            accs: Vec::new(),
            gaps: &[],
            module_gaps: HashMap::new(),
        }
    }

    /// An empty merge of `q` that keeps only `keys` when given, leaves out buckets `gaps`
    /// cover, and counts buckets ending after `closed_before` as still open.
    pub(super) fn bounded(
        q: &'q HistoryQuery,
        slots: Slots,
        closed_before: i64,
        gaps: &'q [Gap],
        keys: Option<&'q BTreeSet<SeriesKey>>,
    ) -> Self {
        Self {
            closed_before,
            gaps,
            keys,
            ..Self::new(q, slots)
        }
    }

    /// The recent rows a read of `tier` takes: that tier's (minutes for an M15 read),
    /// inside the range.
    pub(super) fn recent<'r>(&self, rows: &'r [BucketRow], tier: Tier) -> Vec<&'r BucketRow> {
        rows.iter()
            .filter(|r| in_recent_range(r, tier, self.slots.base, self.q.to_ms))
            .collect()
    }

    /// (result index, position in layout) of each series in `layout` a selector matches.
    fn positions(&mut self, layout: &[SeriesKey]) -> Positions {
        let mut m = Vec::new();
        for (pos, key) in layout.iter().enumerate() {
            let selected = self.keys.map_or_else(
                || self.q.selectors.iter().any(|s| s.matches(key)),
                |keys| keys.contains(key),
            );
            if selected {
                m.push((self.series_index(key), pos));
            }
        }
        m
    }

    /// The result index of `key`, added on first use.
    pub(super) fn series_index(&mut self, key: &SeriesKey) -> usize {
        let next = self.index.len();
        let index = *self.index.entry(key.clone()).or_insert(next);
        if index == next {
            let gaps = (!self.gaps.is_empty()).then(|| {
                let module = Catalog::shared()
                    .get(key.metric.as_str())
                    .map(|def| def.module);
                self.module_gaps
                    .entry(module)
                    .or_insert_with(|| gap_spans(self.gaps, module))
                    .clone()
            });
            self.accs.push(SeriesMerge {
                slots: BTreeMap::new(),
                gaps,
            });
        }
        index
    }

    /// Adds one bucket row; `stat(i)` is the `i`th value of its `(min, max, avg)` triples.
    pub(super) fn add(
        &mut self,
        ts: i64,
        positions: &[(usize, usize)],
        stat: impl Fn(usize) -> Option<f32>,
        weight: u32,
    ) -> Result<()> {
        let slot = self.slots.index(ts);
        let end = ts.saturating_add(self.slots.unit_w * i64::from(weight));
        let mut measured = false;
        for &(i, pos) in positions {
            let (Some(min), Some(max), Some(avg)) =
                (stat(pos * 3), stat(pos * 3 + 1), stat(pos * 3 + 2))
            else {
                return Err(StoreError::Corrupt(format!(
                    "bucket at {ts} is shorter than its layout"
                )));
            };
            // NaN: in the layout but never sampled in this bucket. Not a value.
            if avg.is_nan() {
                continue;
            }
            if let Some(a) = self.accs.get_mut(i) {
                if a.gaps.as_ref().is_some_and(|gaps| {
                    let after = gaps.partition_point(|&(start, _)| start <= ts);
                    after > 0 && gaps[after - 1].1 >= end
                }) {
                    continue;
                }
                a.slots.entry(slot).or_default().add(min, max, avg, weight);
                measured = true;
            }
        }
        if measured && end <= self.closed_before {
            self.complete_to_ms = self.complete_to_ms.max(end);
        }
        Ok(())
    }

    /// Adds the recent rows, each weighing one bucket of its tier.
    pub(super) fn add_recent(&mut self, rows: &[&BucketRow]) -> Result<()> {
        // Rows of one layout share one `Arc`.
        let mut matches: Vec<(Arc<[SeriesKey]>, Positions)> = Vec::new();
        for r in rows {
            let k = match matches.iter().position(|(l, _)| Arc::ptr_eq(l, &r.series)) {
                Some(k) => k,
                None => {
                    let m = self.positions(&r.series);
                    matches.push((Arc::clone(&r.series), m));
                    matches.len() - 1
                }
            };
            let positions = matches.get(k).map_or(&[][..], |(_, m)| m.as_slice());
            self.add(r.bucket_ts, positions, |i| r.stats.get(i).copied(), 1)?;
        }
        Ok(())
    }

    /// The points of every series that has any, in key order.
    pub(super) fn finish(mut self) -> Vec<SeriesPoints> {
        let mut series = Vec::new();
        for (key, i) in std::mem::take(&mut self.index) {
            let Some(slots) = self.accs.get_mut(i) else {
                continue;
            };
            let points: Vec<Point> = std::mem::take(&mut slots.slots)
                .into_iter()
                .map(|(slot, a)| self.slots.point(slot, &a, key.metric.as_str()))
                .collect();
            if !points.is_empty() {
                series.push(SeriesPoints { key, points });
            }
        }
        series
    }
}

/// (result index, position in layout) of each series of a layout a read selects.
pub(super) type Positions = Vec<(usize, usize)>;

#[cfg(test)]
mod tests {
    use statglass_schema::{GapReason, HostId, SeriesSelector};

    use super::*;
    use crate::types::TierChoice;

    const HOST: HostId = HostId(uuid::Uuid::nil());
    const WIDTH: i64 = 10_000;

    fn key(metric: &'static str) -> SeriesKey {
        SeriesKey::parse(metric).unwrap()
    }

    /// Ten-second buckets of `metrics` at `0..count`, each averaging its position.
    fn rows(metrics: &[&'static str], count: u8) -> Vec<BucketRow> {
        let series: Arc<[SeriesKey]> = metrics.iter().map(|m| key(m)).collect();
        (0..count)
            .map(|n| BucketRow {
                host: HOST,
                tier: Tier::S10,
                bucket_ts: i64::from(n) * WIDTH,
                series: Arc::clone(&series),
                stats: vec![f32::from(n); series.len() * 3],
            })
            .collect()
    }

    #[test]
    fn recent_buckets_a_gap_covers_are_left_out_of_the_series_it_applies_to() {
        let metrics = ["cpu.total", "mem.used"];
        let q = HistoryQuery {
            host: HOST,
            selectors: metrics
                .iter()
                .map(|m| SeriesSelector {
                    metric: key(m).metric,
                    labels: Default::default(),
                })
                .collect(),
            from_ms: 0,
            to_ms: 6 * WIDTH,
            tier: TierChoice::Fixed(Tier::S10),
            max_points: 100,
        };
        // Two overlapping host gaps cover bucket 1 only together, one covers half of
        // bucket 3, and Memory's own covers bucket 5 on.
        let gaps = [
            Gap::host(WIDTH, Some(WIDTH + 6_000), GapReason::Sleep).unwrap(),
            Gap::host(WIDTH + 5_000, Some(2 * WIDTH), GapReason::WriteFailed).unwrap(),
            Gap::host(3 * WIDTH, Some(3 * WIDTH + 5_000), GapReason::Sleep).unwrap(),
            Gap::new(
                5 * WIDTH,
                None,
                Some(Module::Memory),
                GapReason::ModuleDisabled,
            )
            .unwrap(),
        ];
        let slots = Slots::new(0, q.to_ms, WIDTH, q.max_points);
        let mut merge = Merge::bounded(&q, slots, i64::MAX, &gaps, None);
        let rows = rows(&metrics, 6);
        let recent = merge.recent(&rows, Tier::S10);
        merge.add_recent(&recent).unwrap();

        let averages: Vec<(String, Vec<f32>)> = merge
            .finish()
            .into_iter()
            .map(|s| (s.key.to_string(), s.points.iter().map(|p| p.avg).collect()))
            .collect();
        assert_eq!(
            averages,
            [
                ("cpu.total".to_owned(), vec![0., 2., 3., 4., 5.]),
                ("mem.used".to_owned(), vec![0., 2., 3., 4.]),
            ]
        );
    }
}
