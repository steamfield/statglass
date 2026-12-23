//! Which tier an Auto read uses while a mirror is still syncing.
//!
//! A mirror receives its tiers one after another, so the finest one that retention allows
//! can be hours behind a coarser one. A read of a mirrored host then takes the finest tier
//! whose newest row keeps up with the next coarser one. A host this store samples itself
//! has no sync cursors, and nothing here applies to it.

use rusqlite::{OptionalExtension, params};
use statglass_schema::Tier;

use super::Reader;
use crate::db::tier_table;
use crate::error::Result;

/// How far the newest 10 s row may trail the newest minute: the span of the in-memory
/// recent snapshot, which fills that much of a 10 s read's end.
const S10_LAG_MS: i64 = 5 * 60_000;
/// How far the newest minute may trail the newest 15-minute row: one 15-minute bucket.
const M1_LAG_MS: i64 = 15 * 60_000;
/// How long before the rows held in memory an Auto read may start and still use the 10 s
/// tier. The held hour is counted from when it was asked for, so a one-hour chart starts a
/// little before it, and a coarser tier with nothing recent would leave the chart empty.
const MEMORY_LEAD_MS: i64 = 5 * 60_000;

/// The start of the newest stored bucket in each tier, `None` for a tier with no rows.
#[derive(Clone, Copy, Debug, Default)]
struct NewestRows {
    s10: Option<i64>,
    m1: Option<i64>,
    m15: Option<i64>,
}

impl NewestRows {
    /// The finest tier at or below the resolution of `retained` that keeps up with the
    /// next coarser one, or `retained` when no coarser tier has rows to offer.
    fn best_synced(self, retained: Tier) -> Tier {
        if retained == Tier::S10 && keeps_up(self.s10, self.m1, S10_LAG_MS) {
            return Tier::S10;
        }
        if keeps_up(self.m1, self.m15, M1_LAG_MS) {
            return Tier::M1;
        }
        if self.m15.is_some() {
            return Tier::M15;
        }
        retained
    }
}

/// Whether a tier's newest row is within `lag_ms` of the next coarser tier's. A tier with
/// rows keeps up with one that has none.
fn keeps_up(finer: Option<i64>, coarser: Option<i64>, lag_ms: i64) -> bool {
    match (finer, coarser) {
        (Some(finer), Some(coarser)) => coarser.saturating_sub(finer) <= lag_ms,
        (Some(_), None) => true,
        (None, _) => false,
    }
}

impl Reader {
    /// 10 s rows from this time on are held in memory beside the store, so an Auto read
    /// that starts there, or a few minutes before, may use the 10 s tier while its durable
    /// rows are still arriving. `None` when nothing is held. Applies to reads that merge in-memory rows; a CSV
    /// export reads stored rows alone and ignores it.
    pub fn set_memory_from(&mut self, from_ms: Option<i64>) {
        self.memory_from = from_ms;
    }

    /// `retained`, the tier retention allows for the range `from_ms..to_ms`, or a
    /// coarser one when `host_ref` is a mirror whose `retained` tier is still arriving.
    pub(super) fn synced_tier(
        &self,
        host_ref: i64,
        (from_ms, to_ms): (i64, i64),
        retained: Tier,
        memory_from: Option<i64>,
    ) -> Result<Tier> {
        if !self.has_sync_cursor(host_ref)? {
            return Ok(retained);
        }
        if retained == Tier::S10
            && memory_from
                .is_some_and(|held| from_ms >= held.saturating_sub(MEMORY_LEAD_MS) && to_ms > held)
        {
            return Ok(Tier::S10);
        }
        let newest = NewestRows {
            s10: self.newest_bucket(host_ref, Tier::S10)?,
            m1: self.newest_bucket(host_ref, Tier::M1)?,
            m15: self.newest_bucket(host_ref, Tier::M15)?,
        };
        Ok(newest.best_synced(retained))
    }

    fn has_sync_cursor(&self, host_ref: i64) -> Result<bool> {
        Ok(self
            .conn
            .prepare_cached("SELECT 1 FROM cursors WHERE host_id = ?1 LIMIT 1")?
            .query_row([host_ref], |_| Ok(()))
            .optional()?
            .is_some())
    }

    fn newest_bucket(&self, host_ref: i64, tier: Tier) -> Result<Option<i64>> {
        let sql = format!(
            "SELECT max(bucket_ts) FROM {} WHERE host_id = ?1",
            tier_table(tier)?
        );
        Ok(self
            .conn
            .prepare_cached(&sql)?
            .query_row(params![host_ref], |row| row.get(0))?)
    }
}
