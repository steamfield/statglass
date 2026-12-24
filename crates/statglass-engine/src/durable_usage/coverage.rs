//! How much of a bucket was observed: overlapping reads count once.
use statglass_schema::durable_usage::PerMetric;

/// Observed time as disjoint intervals, `(from_ms, to_ms)`.
#[derive(Default)]
pub(super) struct Spans {
    first: Option<(i64, i64)>,
    extra: Vec<(i64, i64)>,
}
impl Spans {
    /// Adds an interval and returns how much of it was not covered before, ms.
    pub(super) fn add(&mut self, mut from: i64, mut to: i64) -> u64 {
        let before = self.first.map_or(0, |(a, b)| b - a)
            + self.extra.iter().map(|(a, b)| b - a).sum::<i64>();
        if let Some((a, b)) = self.first.take() {
            if from <= b && to >= a {
                from = from.min(a);
                to = to.max(b);
            } else {
                self.extra.push((a, b));
            }
        }
        // Normally one continuous interval, with no heap allocation. Disjoint
        // fragments keep their buffer for unusual pause/re-enable sequences.
        loop {
            let mut merged = false;
            self.extra.retain(|&(a, b)| {
                if from <= b && to >= a {
                    from = from.min(a);
                    to = to.max(b);
                    merged = true;
                    false
                } else {
                    true
                }
            });
            if !merged {
                break;
            }
        }
        self.first = Some((from, to));
        let after = to - from + self.extra.iter().map(|(a, b)| b - a).sum::<i64>();
        u64::try_from(after.saturating_sub(before)).unwrap_or(0)
    }
}

/// What has been observed of one source, app or process within a bucket.
#[derive(Default)]
pub(super) struct Coverage {
    /// When each resource was measured.
    pub(super) measured: PerMetric<Spans>,
    /// When the app or process was running, whatever was measured of it.
    pub(super) present: Spans,
}
