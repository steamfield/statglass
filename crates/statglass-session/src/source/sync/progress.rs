//! How far a long catch-up is, as the percentage a host's status shows.
use super::Instant;
use statglass_proto::WireBucket;
use statglass_schema::Tier;
use std::time::Duration;

/// A catch-up shorter than this shows no percentage: it is over before it can be read.
const LONG_CATCH_UP_MS: i64 = 10 * 60_000;
const PROGRESS_PERIOD: Duration = Duration::from_secs(1);

/// How much of one sync round has arrived, as rows across all its tiers.
#[derive(Default)]
pub(in crate::source) struct SyncProgress {
    /// The host's time when the round began, which every tier is syncing up to.
    now_ms: i64,
    tiers: Vec<TierProgress>,
    /// Some tier began far enough behind for the percentage to be worth showing.
    long: bool,
    published: Option<(Instant, u8)>,
}

struct TierProgress {
    tier: Tier,
    from_ms: i64,
    reached_ms: i64,
    started: bool,
}

impl TierProgress {
    fn rows_until(&self, to_ms: i64) -> i64 {
        to_ms.saturating_sub(self.from_ms).max(0) / self.tier.bucket_ms().unwrap_or(i64::MAX)
    }
}

impl SyncProgress {
    /// Starts a round at `now_ms`, host time. Each tier comes with the time its missing
    /// rows begin, `None` when only its first page will tell.
    pub(in crate::source) fn begin(
        now_ms: i64,
        missing_from: impl Iterator<Item = (Tier, Option<i64>)>,
    ) -> Self {
        let tiers: Vec<_> = missing_from
            .map(|(tier, from_ms)| {
                let from_ms = from_ms.unwrap_or(now_ms);
                TierProgress {
                    tier,
                    from_ms,
                    reached_ms: from_ms,
                    started: false,
                }
            })
            .collect();
        Self {
            now_ms,
            long: tiers
                .iter()
                .any(|tier| now_ms.saturating_sub(tier.from_ms) > LONG_CATCH_UP_MS),
            tiers,
            published: None,
        }
    }

    /// Counts a page of `tier` as arrived. The tier's first page also says where its
    /// missing rows really begin.
    pub(in crate::source) fn page_arrived(&mut self, tier: Tier, rows: &[WireBucket], more: bool) {
        let Some(progress) = self.tiers.iter_mut().find(|progress| progress.tier == tier) else {
            return;
        };
        let width = tier.bucket_ms().unwrap_or(0);
        let starts = || rows.iter().map(|row| row.bucket_ts);
        if !progress.started
            && let Some(oldest) = starts().min()
        {
            progress.started = true;
            progress.from_ms = oldest;
            progress.reached_ms = oldest;
            // Without `more`, one page is the whole tier. It can hold a single old row, a
            // newly closed 15-minute bucket for one, which is no long catch-up.
            let behind_ms = self.now_ms.saturating_sub(oldest.saturating_add(width));
            self.long |= more && behind_ms > LONG_CATCH_UP_MS;
        }
        if let Some(newest) = starts().max() {
            progress.reached_ms = progress.reached_ms.max(newest.saturating_add(width));
        }
        if !more {
            progress.reached_ms = self.now_ms;
        }
    }

    /// The percentage to show at `now`, or `None` for a short catch-up. It changes at most
    /// once a second and never goes down, though a tier's size is corrected along the way.
    pub(in crate::source) fn percent(&mut self, now: Instant) -> Option<u8> {
        if !self.long {
            return None;
        }
        let previous = match self.published {
            Some((at, shown)) if now.duration_since(at) < PROGRESS_PERIOD => return Some(shown),
            Some((_, shown)) => shown,
            None => 0,
        };
        let total: i64 = self.tiers.iter().map(|t| t.rows_until(self.now_ms)).sum();
        let arrived: i64 = self
            .tiers
            .iter()
            .map(|t| t.rows_until(t.reached_ms.min(self.now_ms)))
            .sum();
        let percent = u8::try_from(arrived * 100 / total.max(1)).unwrap_or(100);
        let shown = percent.min(100).max(previous);
        self.published = Some((now, shown));
        Some(shown)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: i64 = 1_800_000_000_000;
    const MINUTE: i64 = 60_000;
    const HOUR: i64 = 60 * MINUTE;

    fn rows(from_ms: i64, to_ms: i64, tier: Tier) -> Vec<WireBucket> {
        let width = tier.bucket_ms().unwrap();
        (from_ms / width..to_ms / width)
            .map(|bucket| WireBucket {
                seq: bucket,
                bucket_ts: bucket * width,
                layout_no: 0,
                stats: vec![],
            })
            .collect()
    }

    #[test]
    fn a_tier_counts_by_its_rows_and_a_corrected_start_never_lowers_the_figure() {
        let mut at = Instant::now();
        let mut next = || {
            at += PROGRESS_PERIOD;
            at
        };
        // 40 M15 rows and 3600 S10 rows.
        let starts = [(Tier::M15, NOW - 10 * HOUR), (Tier::S10, NOW - 10 * HOUR)];
        let mut progress = SyncProgress::begin(
            NOW,
            starts.map(|(tier, from)| (tier, Some(from))).into_iter(),
        );
        assert_eq!(progress.percent(next()), Some(0));
        progress.page_arrived(Tier::M15, &rows(NOW - 10 * HOUR, NOW, Tier::M15), false);
        assert_eq!(progress.percent(next()), Some(1));
        let half = rows(NOW - 10 * HOUR, NOW - 5 * HOUR, Tier::S10);
        progress.page_arrived(Tier::S10, &half, true);
        assert_eq!(progress.percent(next()), Some(50));
        // An older row than any before cannot take back what was shown.
        progress.page_arrived(
            Tier::S10,
            &rows(NOW - 9 * HOUR, NOW - 8 * HOUR, Tier::S10),
            true,
        );
        assert_eq!(progress.percent(next()), Some(50));
        progress.page_arrived(Tier::S10, &[], false);
        assert_eq!(progress.percent(next()), Some(100));
    }

    #[test]
    fn the_figure_moves_at_most_once_a_second() {
        let start = Instant::now();
        let mut progress = SyncProgress::begin(NOW, [(Tier::S10, Some(NOW - HOUR))].into_iter());
        assert_eq!(progress.percent(start), Some(0));
        progress.page_arrived(
            Tier::S10,
            &rows(NOW - HOUR, NOW - HOUR / 2, Tier::S10),
            true,
        );
        assert_eq!(
            progress.percent(start + Duration::from_millis(999)),
            Some(0)
        );
        assert_eq!(progress.percent(start + PROGRESS_PERIOD), Some(50));
    }

    #[test]
    fn a_first_page_reveals_a_long_catch_up_but_one_old_bucket_does_not() {
        for (more, shown) in [(true, true), (false, false)] {
            let mut progress = SyncProgress::begin(NOW, [(Tier::M15, None)].into_iter());
            assert_eq!(progress.percent(Instant::now()), None);
            progress.page_arrived(
                Tier::M15,
                &rows(NOW - 2 * HOUR, NOW - HOUR, Tier::M15),
                more,
            );
            assert_eq!(progress.percent(Instant::now()).is_some(), shown);
        }
    }
}
