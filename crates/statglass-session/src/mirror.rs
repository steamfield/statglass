//! Durable mirror ingestion and transient history reconciliation, independent of Tauri.
//! Epoch is the outer lock: ingestion records coverage only after the durable writer
//! acknowledges, then removes matching recent rows. Recent snapshots take epoch before
//! recent as well, so delayed snapshots cannot overwrite acknowledged durable data. The
//! head (`head.rs`) follows the same rule and is locked last: epoch, recent, head.
use crate::{MirrorError, MirrorPolicy, MirrorSink};
use statglass_proto::{SyncPage, WireBucket, WireLayout};
use statglass_schema::{Catalog, HostId, SyncKinds, Tier, lock::LockExt};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use uuid::Uuid;

/// Alerts inserted by a durable page and whether the minute tier caught up.
#[derive(Debug, PartialEq)]
pub struct MirrorAlertBatch {
    pub alerts: Vec<statglass_schema::Event>,
    pub caught_up: bool,
}

/// Runs after commit on the ingesting thread with no mirror lock held.
pub type AlertListener = Arc<dyn Fn(MirrorAlertBatch) + Send + Sync>;

pub struct Mirror {
    history: Arc<statglass_engine::HistoryStore>,
    host: HostId,
    policy: MirrorPolicy,
    recent: Mutex<Vec<statglass_store::BucketRow>>,
    /// The newest hour of 10 s rows, held while the durable tier is behind it.
    head: Mutex<Head>,
    epoch: Mutex<MirrorEpoch>,
    /// For the cardinality caps on ingest (D-116).
    catalog: Catalog,
    /// A page had series over a cap; warned once per mirror.
    cap_warned: AtomicBool,
    alert_listener: Mutex<Option<AlertListener>>,
}

/// The identity of a durable row: tier, bucket start and layout.
type CommittedRow = (Tier, i64, Vec<statglass_schema::SeriesKey>);

/// Whether `committed` holds the durable copy of an in-memory row.
fn covers(committed: &[CommittedRow], row: &statglass_store::BucketRow) -> bool {
    committed.iter().any(|(tier, ts, series)| {
        *tier == row.tier && *ts == row.bucket_ts && series.as_slice() == row.series.as_ref()
    })
}

#[derive(Default)]
struct MirrorEpoch {
    id: Option<Uuid>,
    /// Only current-epoch keys in the recent-rollup window are needed to reject a
    /// delayed transient snapshot after a durable page has superseded it.
    committed: Vec<CommittedRow>,
    newest_ms: Option<i64>,
}
impl MirrorEpoch {
    fn trim(&mut self, now: i64) {
        self.newest_ms = Some(self.newest_ms.map_or(now, |old| old.max(now)));
        let floor = self
            .newest_ms
            .unwrap_or(now)
            .saturating_sub(statglass_engine::RECENT_ROWS_MS);
        self.committed.retain(|(_, ts, _)| *ts >= floor);
    }
}

impl MirrorSink for Mirror {
    fn sync_tiers(&self) -> &[Tier] {
        self.policy.sync_tiers()
    }

    fn history_floor(&self, tier: Tier, now_ms: i64) -> i64 {
        self.policy.floor(tier, now_ms)
    }

    fn recent_watermark(&self) -> Result<Option<i64>, MirrorError> {
        Ok(self.sync_watermark()?.s10_ms)
    }

    fn cursor(
        &self,
        tier: Tier,
        epoch: Uuid,
        kinds: SyncKinds,
    ) -> Result<Option<statglass_schema::Cursor>, MirrorError> {
        let mut current = self.epoch.lock_ok();
        if current.id != Some(epoch) {
            self.recent.lock_ok().clear();
            self.head.lock_ok().clear();
            self.history.set_memory_from(None);
            *current = MirrorEpoch {
                id: Some(epoch),
                ..Default::default()
            };
        }
        self.history
            .read(|r| r.resume_cursor(self.host, tier, epoch, kinds))
            .map_err(MirrorError::from)
    }

    fn ingest(&self, mut page: SyncPage, kinds: SyncKinds) -> Result<(), MirrorError> {
        let mut current = self.epoch.lock_ok();
        if current.id != Some(page.epoch) {
            return Err(MirrorError::EpochChanged {
                operation: "history",
            });
        }
        if page.tier == Tier::S10 && !self.policy.sync_tiers().contains(&Tier::S10) {
            return Err(MirrorError::InvalidInput(
                "This mirror only keeps S10 history in memory",
            ));
        }
        self.cap(&mut page.layouts, &mut page.rows);
        let caught_up = page.tier == Tier::M1 && !page.more;
        let page = crate::page_from_wire(page, kinds)?;
        let written: Vec<_> = page
            .rows
            .iter()
            .map(|row| {
                let layout = page
                    .layouts
                    .iter()
                    .find(|layout| layout.layout_no == row.layout_no)
                    .ok_or(MirrorError::InvalidInput("Unknown durable history layout"))?;
                Ok((page.tier, row.bucket_ts, layout.series.clone()))
            })
            .collect::<Result<_, MirrorError>>()?;
        let report = self
            .history
            .writer()
            .map_err(MirrorError::from)?
            .ingest_page_durable(self.host, page)
            .map_err(MirrorError::from)?;
        // A crash after this commit and before the listener runs can leave a
        // Timeline event without a notification. A replay dedupes the event.
        // Record coverage only AFTER its rows and cursor are durably committed.
        for key in &written {
            if !current.committed.contains(key) {
                current.committed.push(key.clone());
            }
        }
        if let Some(newest) = written.iter().map(|(_, ts, _)| *ts).max() {
            current.trim(newest);
        }
        {
            let mut recent = self.recent.lock_ok();
            let mut head = self.head.lock_ok();
            recent.retain(|row| !covers(&written, row));
            head.retire(&written);
            self.history.set_memory_from(head.memory_from());
        }
        drop(current);
        if caught_up || !report.alerts_inserted.is_empty() {
            let listener = self.alert_listener.lock_ok().clone();
            if let Some(listener) = listener {
                listener(MirrorAlertBatch {
                    alerts: report.alerts_inserted,
                    caught_up,
                });
            }
        }
        Ok(())
    }

    fn recent(
        &self,
        epoch: Uuid,
        tier: Tier,
        complete_to_ms: i64,
        layouts: Vec<WireLayout>,
        rows: Vec<WireBucket>,
    ) -> Result<(), MirrorError> {
        let mut current = self.epoch.lock_ok();
        if current.id != Some(epoch) {
            return Err(MirrorError::EpochChanged {
                operation: "recent-history",
            });
        }
        let recent = crate::recent_rows::recent_buckets(
            &self.catalog,
            self.host,
            tier,
            complete_to_ms,
            layouts,
            rows,
        )?;
        self.warn_capped(recent.capped);
        let mut out = recent.rows;
        out.retain(|row| !covers(&current.committed, row));
        // The snapshot may include the bucket beginning at complete_to_ms: it is the
        // open bucket. Exact committed keys win over that transient value.
        current.trim(complete_to_ms);
        let mut recent = self.recent.lock_ok();
        let mut head = self.head.lock_ok();
        head.follow_recent(&recent, &out);
        *recent = out;
        self.history.set_memory_from(head.memory_from());
        Ok(())
    }

    fn head(&self, page: SyncPage, first: bool) -> Result<(), MirrorError> {
        self.hold_head(page, first)
    }

    fn truncated(&self, tier: Tier, epoch: Uuid, earliest_ms: i64) -> Result<(), MirrorError> {
        let current = self.epoch.lock_ok();
        if current.id != Some(epoch) {
            return Err(MirrorError::EpochChanged {
                operation: "truncation",
            });
        }
        let writer = self.history.writer().map_err(MirrorError::from)?;
        writer
            .record_truncation(self.host, tier, earliest_ms)
            .map_err(MirrorError::from)?;
        writer.flush().map_err(MirrorError::from)
    }

    fn ring_history(&self, now_ms: i64) -> Option<statglass_store::HistoryResult> {
        let query = statglass_engine::ring_history_query(self.host, now_ms);
        self.history
            .history_through_now(&query, || self.recent_rows(query.from_ms, query.to_ms))
            .inspect_err(|e| tracing::warn!(host = ?self.host, "reading the mirror for the live ring: {e:?}"))
            .ok()
    }

    fn enforce_budget(&self, now_ms: i64) -> Result<(), MirrorError> {
        if self.history.size_on_disk().map_err(MirrorError::from)?
            > self.policy.retention().max_bytes
        {
            self.prune(now_ms)?;
        }
        Ok(())
    }
    fn prune(&self, now_ms: i64) -> Result<(), MirrorError> {
        let _current = self.epoch.lock_ok();
        let retention = self.policy.retention();
        let report = self
            .history
            .writer()
            .map_err(MirrorError::from)?
            .prune_mirror(now_ms, retention)
            .map_err(MirrorError::from)?;
        self.history
            .record_mirror_prune(&report, now_ms, &retention);
        // A host offline past the tier's retention keeps no 10 s rows in memory either.
        let mut head = self.head.lock_ok();
        head.drop_before(now_ms.saturating_sub(retention.s10_ms));
        self.history.set_memory_from(head.memory_from());
        drop(head);
        if report.cap_trim.is_some_and(|trim| !trim.cap_met) {
            return Err(MirrorError::ResourceLimit(
                "The mirror's fixed database overhead exceeds its storage budget",
            ));
        }
        Ok(())
    }
}
impl Mirror {
    pub fn new(history: Arc<statglass_engine::HistoryStore>, host: HostId, budget: u32) -> Self {
        Self::with_policy(history, host, MirrorPolicy::desktop(budget))
    }

    /// A mirror that keeps and syncs what `policy` says.
    pub fn with_policy(
        history: Arc<statglass_engine::HistoryStore>,
        host: HostId,
        policy: MirrorPolicy,
    ) -> Self {
        // A mirror this one replaces may have left its own mark on the store.
        history.set_memory_from(None);
        Self {
            history,
            host,
            policy,
            recent: Mutex::default(),
            head: Mutex::default(),
            epoch: Mutex::default(),
            catalog: Catalog::builtin(),
            cap_warned: AtomicBool::new(false),
            alert_listener: Mutex::default(),
        }
    }

    /// Replaces the listener for newly inserted alerts and minute-tier completion.
    pub fn set_alert_listener(&self, listener: AlertListener) {
        *self.alert_listener.lock_ok() = Some(listener);
    }

    /// Applies the cardinality caps to a remote page or snapshot before anything is
    /// stored (D-116).
    fn cap(&self, layouts: &mut [WireLayout], rows: &mut [WireBucket]) {
        self.warn_capped(crate::pages::cap_layouts(&self.catalog, layouts, rows));
    }
    fn warn_capped(&self, dropped: usize) {
        if dropped > 0 && !self.cap_warned.swap(true, Ordering::Relaxed) {
            tracing::warn!(host = ?self.host, dropped, "remote series over their cap; not mirrored");
        }
    }
    pub fn store(&self) -> Arc<statglass_engine::HistoryStore> {
        self.history.clone()
    }
    /// The rows held in memory for buckets from a minute before `from` until `to`: the
    /// head and the recent snapshot, the snapshot's row winning where both have one.
    pub fn recent_rows(&self, from: i64, to: i64) -> Vec<statglass_store::BucketRow> {
        let recent = self.recent.lock_ok();
        let head = self.head.lock_ok();
        head::merged(head.rows(), &recent)
            .filter(|r| r.bucket_ts >= from - 60_000 && r.bucket_ts < to)
            .cloned()
            .collect()
    }
}

mod head;
use head::Head;
mod unsynced;
mod watermark;
pub use watermark::SyncWatermark;

#[cfg(test)]
mod tests;
