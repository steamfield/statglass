//! The newest hour of a mirror's 10 s rows, held in memory while the durable 10 s tier is
//! still hours behind it.
//!
//! The head arrives as sync pages, oldest first. The recent snapshot covers only a few
//! minutes and each one replaces the last, so once a head is held it also takes the rows
//! that drop out of the snapshot. That keeps memory unbroken from the head to now for as
//! long as the durable tier needs to catch up.

use statglass_proto::SyncPage;
use statglass_schema::{SyncKinds, Tier, lock::LockExt};
use statglass_store::BucketRow;

use super::{CommittedRow, Mirror, covers};
use crate::MirrorError;

/// The head spans at most this long before its newest row.
const HEAD_SPAN_MS: i64 = 3_600_000;
/// An hour of 10 s rows is 360; the rest leaves room for a second layout.
const MAX_HEAD_ROWS: usize = 400;
const S10_MS: i64 = 10_000;
/// A hole up to this long between the head and the snapshot does not count as a break. The
/// host commits its rows every few minutes, so the snapshot can start a bucket or two after
/// the newest row the head could be sent, and a minute tier would not show the hole either.
const JOIN_SLACK_MS: i64 = 60_000;

/// 10 s rows ahead of the durable cursor, ordered by bucket.
#[derive(Default)]
pub(super) struct Head {
    rows: Vec<BucketRow>,
    /// The stretch of 10 s data without a sync hole; `None` until the last page arrives.
    unbroken: Option<Unbroken>,
}

/// From the first bucket's start to the end of the newest, ms epoch. Rows that became
/// durable since stay part of it: a read still finds them, in the store.
struct Unbroken {
    from_ms: i64,
    to_ms: i64,
}

impl Head {
    pub(super) fn rows(&self) -> &[BucketRow] {
        &self.rows
    }

    /// Where an Auto read may start and still find unbroken 10 s rows, `None` when no
    /// complete head is held.
    pub(super) fn memory_from(&self) -> Option<i64> {
        self.unbroken.as_ref().map(|held| held.from_ms)
    }

    pub(super) fn clear(&mut self) {
        *self = Self::default();
    }

    /// Adds `rows`, each replacing a held row of the same bucket and layout, and lets the
    /// oldest go to stay within an hour and [`MAX_HEAD_ROWS`].
    fn add(&mut self, rows: Vec<BucketRow>) {
        self.rows
            .retain(|held| !rows.iter().any(|row| same_bucket(held, row)));
        self.rows.extend(rows);
        self.rows.sort_by_key(|row| row.bucket_ts);
        if let Some(newest) = newest_ts(&self.rows) {
            self.drop_before(newest.saturating_sub(HEAD_SPAN_MS));
        }
        let Some(first_over) = self.rows.len().checked_sub(MAX_HEAD_ROWS + 1) else {
            return;
        };
        // Whole buckets go, so the oldest one kept has all its layouts.
        if let Some(row) = self.rows.get(first_over) {
            self.drop_before(row.bucket_ts.saturating_add(1));
        }
    }

    /// Marks the head complete after its last page. `recent` is the snapshot held now.
    fn complete(&mut self, recent: &[BucketRow]) {
        self.unbroken = oldest_ts(&self.rows)
            .zip(newest_ts(&self.rows))
            .map(|(oldest, newest)| Unbroken {
                from_ms: oldest,
                to_ms: newest.saturating_add(S10_MS),
            });
        self.join(recent);
    }

    /// Follows a snapshot change from `previous` to `next`, keeping the rows that `next` no
    /// longer carries. `previous`'s newest row is left out, since its bucket may have still
    /// been open.
    pub(super) fn follow_recent(&mut self, previous: &[BucketRow], next: &[BucketRow]) {
        if self.rows.is_empty() {
            return;
        }
        let still_carried = oldest_ts(next).unwrap_or(i64::MAX);
        let maybe_open = newest_ts(previous).unwrap_or(i64::MIN);
        let dropped_out = previous
            .iter()
            .filter(|row| row.bucket_ts < still_carried.min(maybe_open))
            .cloned()
            .collect();
        self.add(dropped_out);
        self.join(next);
    }

    /// Extends the unbroken stretch over `recent`, or starts it again there when rows
    /// between the two were never received.
    fn join(&mut self, recent: &[BucketRow]) {
        let (Some(held), Some(oldest), Some(newest)) =
            (&mut self.unbroken, oldest_ts(recent), newest_ts(recent))
        else {
            return;
        };
        if oldest > held.to_ms.saturating_add(JOIN_SLACK_MS) {
            held.from_ms = oldest;
        }
        held.to_ms = held.to_ms.max(newest.saturating_add(S10_MS));
    }

    /// Lets go of the rows a durable page committed, and of the whole head once the page
    /// reaches its newest row.
    pub(super) fn retire(&mut self, committed: &[CommittedRow]) {
        let durable_to = committed
            .iter()
            .filter(|(tier, _, _)| *tier == Tier::S10)
            .map(|(_, ts, _)| ts.saturating_add(S10_MS))
            .max();
        self.clear_when_durable(durable_to);
        self.rows.retain(|row| !covers(committed, row));
    }

    /// Clears the head when durable 10 s rows, which end at `durable_to`, pass its newest.
    fn clear_when_durable(&mut self, durable_to: Option<i64>) {
        if let (Some(durable_to), Some(newest)) = (durable_to, newest_ts(&self.rows))
            && durable_to > newest
        {
            self.clear();
        }
    }

    /// Drops rows of buckets starting before `cutoff_ms`.
    pub(super) fn drop_before(&mut self, cutoff_ms: i64) {
        let held = self.rows.len();
        self.rows.retain(|row| row.bucket_ts >= cutoff_ms);
        if self.rows.len() == held {
            return;
        }
        let Some(oldest) = oldest_ts(&self.rows) else {
            return self.clear();
        };
        if let Some(unbroken) = &mut self.unbroken {
            unbroken.from_ms = unbroken.from_ms.max(oldest);
        }
    }
}

impl Mirror {
    /// Takes one page of the head ([`crate::MirrorSink::head`]). A page that fails a check
    /// leaves the head already held as it was, even when it was to start a new one.
    pub(super) fn hold_head(&self, page: SyncPage, first: bool) -> Result<(), MirrorError> {
        let current = self.epoch.lock_ok();
        if current.id != Some(page.epoch) {
            return Err(MirrorError::EpochChanged {
                operation: "head-history",
            });
        }
        let last = !page.more;
        let mut rows = self.head_rows(page)?;
        rows.retain(|row| !covers(&current.committed, row));
        let durable_to = if last {
            self.sync_watermark()?.s10_ms
        } else {
            None
        };

        let recent = self.recent.lock_ok();
        let mut head = self.head.lock_ok();
        if first {
            head.clear();
        }
        head.add(rows);
        if last {
            head.complete(&recent);
            head.clear_when_durable(durable_to);
        }
        self.history.set_memory_from(head.memory_from());
        Ok(())
    }

    /// A head page's rows, held to the same bounds and series caps as a durable page.
    fn head_rows(&self, mut page: SyncPage) -> Result<Vec<BucketRow>, MirrorError> {
        if page.tier != Tier::S10 {
            return Err(MirrorError::InvalidInput("A head page must hold S10 rows"));
        }
        self.cap(&mut page.layouts, &mut page.rows);
        let page = crate::page_from_wire(page, SyncKinds::ALL)?;
        let Some(newest) = page.rows.iter().map(|row| row.bucket_ts).max() else {
            return Ok(Vec::new());
        };
        crate::recent_rows::s10_buckets(
            self.host,
            page.layouts.into_iter().map(|l| (l.layout_no, l.series)),
            page.rows
                .into_iter()
                .map(|r| (r.bucket_ts, r.layout_no, r.stats)),
            newest.saturating_sub(HEAD_SPAN_MS)..=newest,
        )
    }
}

/// Head and recent rows together, `recent` winning for the same bucket and layout.
pub(super) fn merged<'r>(
    head: &'r [BucketRow],
    recent: &'r [BucketRow],
) -> impl Iterator<Item = &'r BucketRow> {
    head.iter()
        .filter(|held| !recent.iter().any(|row| same_bucket(held, row)))
        .chain(recent)
}

fn same_bucket(a: &BucketRow, b: &BucketRow) -> bool {
    a.bucket_ts == b.bucket_ts && a.tier == b.tier && a.series == b.series
}

fn oldest_ts(rows: &[BucketRow]) -> Option<i64> {
    rows.iter().map(|row| row.bucket_ts).min()
}

fn newest_ts(rows: &[BucketRow]) -> Option<i64> {
    rows.iter().map(|row| row.bucket_ts).max()
}
