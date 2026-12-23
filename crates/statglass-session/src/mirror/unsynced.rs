//! Which part of a host's history this mirror has not copied yet.
//!
//! Derived on every read from the durable watermark and the rows held in memory, never
//! stored: a stretch that has not arrived is not a gap, and calling it one would leave a
//! hole in history the host still has.

use statglass_schema::Tier;

use super::{Mirror, SyncWatermark};
use crate::MirrorError;

/// How far a current mirror may trail the host: the host commits its rows every five
/// minutes, a round runs up to five minutes later while this Mac is on battery, and the
/// newest minute is still open. One more minute covers the reads themselves.
const ORDINARY_LAG_MS: i64 = 12 * 60_000;

/// A shorter hole between rows held here is a late sample. While a round is copying, a
/// longer one is a page still to come, not lag.
const HOLE_MS: i64 = 60_000;

/// The tier whose rows a read of `tier` takes from memory, as the store merges them: a
/// 15-minute read continues into the minutes, since hosts roll up only the minutes they
/// are about to drop.
fn merged_tier(tier: Tier) -> Tier {
    match tier {
        Tier::M15 => Tier::M1,
        tier => tier,
    }
}

impl SyncWatermark {
    /// Where a read of `tier` stops finding durable rows.
    fn read_through(&self, tier: Tier) -> Option<i64> {
        self.tier(tier).max(self.tier(merged_tier(tier)))
    }
}

impl Mirror {
    /// The `[from, to)` stretches up to `now_ms`, oldest first, that a read of `tier`
    /// cannot show because their rows are still on the host. Empty when the mirror is as
    /// current as syncing keeps it.
    ///
    /// With no rows of `tier` at all, nothing says how far back the host's history goes.
    /// While a round is `copying` them, everything before the rows in memory counts as
    /// still to come; otherwise nothing does. Blocking: reads the watermark.
    pub fn unsynced(
        &self,
        tier: Tier,
        now_ms: i64,
        copying: bool,
    ) -> Result<Vec<(i64, i64)>, MirrorError> {
        let durable_to = match self.sync_watermark()?.read_through(tier) {
            Some(through) => through,
            None if copying => 0,
            None => return Ok(Vec::new()),
        };
        let bucket_ms = tier.bucket_ms().unwrap_or(0);
        let lag = bucket_ms.max(ORDINARY_LAG_MS);
        let hole = if copying { bucket_ms.max(HOLE_MS) } else { lag };
        let mut held: Vec<(i64, i64)> = self
            .recent_rows(durable_to, now_ms)
            .iter()
            .filter(|row| row.tier == merged_tier(tier))
            .map(|row| {
                let width = row.tier.bucket_ms().unwrap_or(0);
                (row.bucket_ts, row.bucket_ts.saturating_add(width))
            })
            .collect();
        held.sort_unstable();

        let mut spans = Vec::new();
        let mut covered_to = durable_to;
        for (from, to) in held {
            if from.saturating_sub(covered_to) > hole {
                spans.push((covered_to, from));
            }
            covered_to = covered_to.max(to);
        }
        if now_ms.saturating_sub(covered_to) > lag {
            spans.push((covered_to, now_ms));
        }
        Ok(spans)
    }
}
