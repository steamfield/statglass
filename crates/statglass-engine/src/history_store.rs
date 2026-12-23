//! Store lifecycle and generation-tagged read pooling shared by local and mirror history.
//! A read checks out under the inner lock, releases it for the query, and returns
//! only to the same generation. Reset closes under that lock and advances the
//! generation, so old readers never enter the replacement store's pool. The inner
//! lock precedes the health lock; health operations never acquire the inner lock.
use crate::{HistoryHealth, Housekeeping, HousekeepingHandle, Schedule};
use serde::Serialize;
use statglass_schema::{HostRecord, JsSafeInt, lock::LockExt};
use statglass_store::{Reader, Retention, Store, StoreConfig, StoreError, Writer};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};

pub const DB_FILE: &str = "history.sqlite";
/// Read connections kept open between reads. A burst opens as many as it needs; the rest
/// close as they come back, with their page caches, so a Timeline's parallel reads do not
/// stay resident in the backgrounded app (plan/rfc-memory-footprint.md).
const MAX_IDLE_READERS: usize = 2;

#[derive(Debug, thiserror::Error)]
pub enum HistoryStoreError {
    #[error("history is unavailable")]
    Unavailable {
        reason: Option<HistoryUnavailableReason>,
    },
    #[error("{}", store_error_message(.0))]
    Store(#[from] StoreError),
}

/// Why history is unavailable, for the banner and for whether `reset_history` can help.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum HistoryUnavailableReason {
    /// Another StatGlass process (a second copy, or an installed build next to a dev build
    /// sharing its data) has the database open. Quit it; a reset cannot help.
    Locked,
    /// A newer StatGlass wrote the database.
    TooNew {
        #[specta(type = JsSafeInt)]
        found: i64,
        #[specta(type = JsSafeInt)]
        supported: i64,
    },
    /// The database file is damaged.
    Corrupt { message: String },
    /// Anything else: an I/O error opening it, or the local host could not be registered.
    Failed { message: String },
}

impl From<&StoreError> for HistoryUnavailableReason {
    fn from(e: &StoreError) -> Self {
        match e {
            StoreError::Locked { .. } => HistoryUnavailableReason::Locked,
            StoreError::TooNew { found, supported } => HistoryUnavailableReason::TooNew {
                found: *found,
                supported: *supported,
            },
            e if e.is_corrupt() => HistoryUnavailableReason::Corrupt {
                message: e.to_string(),
            },
            e => HistoryUnavailableReason::Failed {
                message: e.to_string(),
            },
        }
    }
}

impl HistoryUnavailableReason {
    /// Whether opening the same file again can succeed without anyone touching it: the
    /// other process may quit, the disk may get space back. A damaged or newer file stays
    /// as it is until a reset.
    pub fn retryable(&self) -> bool {
        matches!(self, Self::Locked | Self::Failed { .. })
    }
}

// Keep the command-facing diagnostic text stable while retaining the typed source.
fn store_error_message(error: &StoreError) -> String {
    match error {
        StoreError::UnknownHost(host) => format!("unknown host {host}"),
        StoreError::WriterGone => "history is unavailable".into(),
        StoreError::TooNew { found, supported } => {
            format!("history store schema {found} is newer than this build supports ({supported})")
        }
        e if e.is_busy() => format!("history store is busy: {e}"),
        e if e.is_corrupt() => format!("history store is corrupt: {e}"),
        e => format!("history store: {e}"),
    }
}

/// The open store and its read pool, or why there is none.
struct Inner {
    store: Option<Store>,
    writer: Option<Writer>,
    /// Pooled read connections, each tagged with the `generation` it was opened in, so a
    /// reader checked out before a reset is dropped instead of returned to the pool.
    readers: Vec<(u64, Reader)>,
    /// Bumped whenever the store is replaced or closed.
    generation: u64,
    /// Where the 10 s rows a mirror holds in memory begin ([`HistoryStore::set_memory_from`]).
    /// Kept across a reset or reopen: those rows are not in the file.
    memory_from: Option<i64>,
    reason: Option<HistoryUnavailableReason>,
}

impl Inner {
    fn unavailable(reason: Option<HistoryUnavailableReason>) -> Self {
        Self {
            store: None,
            writer: None,
            readers: Vec::new(),
            generation: 0,
            memory_from: None,
            reason,
        }
    }

    fn error(&self) -> HistoryStoreError {
        HistoryStoreError::Unavailable {
            reason: self.reason.clone(),
        }
    }

    /// Closes the store (commit, checkpoint, stop the writer) and records why.
    fn close(&mut self, reason: Option<HistoryUnavailableReason>) {
        self.readers.clear();
        self.writer = None;
        self.generation += 1;
        self.reason = reason;
        if let Some(store) = self.store.take()
            && let Err(e) = store.close()
        {
            tracing::error!("closing the history store: {e}");
        }
    }
}

/// The history store, shared by commands, the pruner and the sources. It can change at
/// runtime: [`HistoryStore::register_host`] gives up on a store it cannot write the local host
/// into, and [`HistoryStore::reset`] replaces the file.
pub struct HistoryStore {
    inner: Arc<Mutex<Inner>>,
    path: PathBuf,
    health: Arc<Mutex<crate::HistoryHealth>>,
}

fn open_store(path: &Path) -> Result<Store, StoreError> {
    let store = Store::open(StoreConfig::new(path))?;
    tracing::info!(path = %path.display(), epoch = %store.epoch(), "history store opened");
    Ok(store)
}

impl HistoryStore {
    /// Opens `dir/history.sqlite`. On failure, logs it and returns a history that is
    /// unavailable with the reason: the app runs live-only and history commands return
    /// `history_unavailable`.
    pub fn open(dir: &Path) -> Self {
        let path = dir.join(DB_FILE);
        let inner = match open_store(&path) {
            Ok(store) => Inner {
                writer: Some(store.writer()),
                store: Some(store),
                readers: Vec::new(),
                generation: 0,
                memory_from: None,
                reason: None,
            },
            Err(e) => {
                tracing::error!(path = %path.display(), "cannot open the history store, running live-only: {e}");
                Inner::unavailable(Some(HistoryUnavailableReason::from(&e)))
            }
        };
        Self {
            inner: Arc::new(Mutex::new(inner)),
            path,
            health: Arc::default(),
        }
    }

    pub fn unavailable() -> Self {
        Self {
            inner: Arc::new(Mutex::new(Inner::unavailable(None))),
            path: PathBuf::new(),
            health: Arc::default(),
        }
    }

    fn inner(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock_ok()
    }

    /// Writes `record` into the store and returns the writer a source for it should use.
    /// When the store cannot take the host, history is closed and marked unavailable with
    /// the error as its reason, and `None` sends the source live-only: a broken store must
    /// never keep the app from starting (D-064).
    pub fn register_host(&self, record: &HostRecord) -> Option<Writer> {
        let mut inner = self.inner();
        let writer = inner.writer.clone()?;
        match writer.upsert_host(record.clone()) {
            Ok(()) => Some(writer),
            Err(e) => {
                tracing::error!(host = %record.id, "cannot register the host in the history store, running live-only: {e}");
                let reason = HistoryUnavailableReason::Failed {
                    message: format!("registering this Mac in the history store: {e}"),
                };
                inner.close(Some(reason));
                None
            }
        }
    }

    /// Low-disk pause and byte-cap trim state, as of the last check.
    pub fn health(&self) -> HistoryHealth {
        *self.health.lock_ok()
    }

    /// Remote mirrors use their own pruning policy, but expose the same history
    /// health as the local store. No local-engine pause or global budget is changed.
    pub fn record_mirror_prune(
        &self,
        report: &statglass_store::PruneReport,
        now_ms: i64,
        retention: &Retention,
    ) {
        let mut health = self.health.lock_ok();
        *health = crate::next_health(*health, Some(report), false, now_ms, retention);
    }

    /// Forgets the trim after the history was cleared. Returns the new health when it
    /// changed, for `history-health-changed`.
    pub fn clear_trim(&self) -> Option<HistoryHealth> {
        let mut h = self.health.lock_ok();
        let next = h.without_trim();
        (next != *h).then(|| {
            *h = next;
            next
        })
    }

    pub fn is_available(&self) -> bool {
        self.inner().writer.is_some()
    }

    /// Why history is unavailable, when it is and the reason is known.
    pub fn unavailable_reason(&self) -> Option<HistoryUnavailableReason> {
        let inner = self.inner();
        inner
            .writer
            .is_none()
            .then(|| inner.reason.clone())
            .flatten()
    }

    pub fn writer(&self) -> Result<Writer, HistoryStoreError> {
        let inner = self.inner();
        inner.writer.clone().ok_or_else(|| inner.error())
    }
}

impl HistoryStore {
    /// Runs `f` on a pooled read connection. Blocking: call it off the main thread.
    pub fn read<T>(
        &self,
        f: impl FnOnce(&mut Reader) -> statglass_store::Result<T>,
    ) -> Result<T, HistoryStoreError> {
        let (generation, mut reader) = {
            let mut inner = self.inner();
            let memory_from = inner.memory_from;
            let (generation, mut reader) = match inner.readers.pop() {
                Some(pooled) => pooled,
                None => {
                    let store = inner.store.as_ref().ok_or_else(|| inner.error())?;
                    (inner.generation, store.reader()?)
                }
            };
            // Set at every checkout, so a pooled reader never keeps an earlier value.
            reader.set_memory_from(memory_from);
            (generation, reader)
        };
        let out = f(&mut reader);
        if reader.in_transaction() {
            // Its snapshot would go stale in the pool and hold back WAL checkpoints.
            tracing::warn!("dropping a read connection left inside a transaction");
            return Ok(out?);
        }
        let mut inner = self.inner();
        if inner.generation == generation && inner.readers.len() < MAX_IDLE_READERS {
            inner.readers.push((generation, reader));
        }
        Ok(out?)
    }

    /// 10 s rows from this time on are held in memory beside the store, so an Auto read
    /// that starts there may use the 10 s tier while its durable rows are still arriving.
    /// Applied to each pooled reader; `None` when nothing is held.
    pub fn set_memory_from(&self, from_ms: Option<i64>) {
        self.inner().memory_from = from_ms;
    }

    pub fn size_on_disk(&self) -> Result<u64, HistoryStoreError> {
        let inner = self.inner();
        let store = inner.store.as_ref().ok_or_else(|| inner.error())?;
        Ok(store.size_on_disk()?)
    }

    /// Commits, checkpoints and closes. Call after every source has stopped writing.
    pub fn close(&self) {
        self.inner().close(None);
    }

    /// Opens the same file again after a [`retryable`](HistoryUnavailableReason::retryable)
    /// failure, keeping its history. Returns the new writer, which the caller attaches to
    /// its sources after registering their hosts; `None` when there is nothing to retry
    /// (the store is open, was closed on purpose, or failed in a way a retry cannot fix).
    /// A failed retry keeps history unavailable with the new reason.
    pub fn reopen(&self) -> Result<Option<Writer>, HistoryStoreError> {
        let mut inner = self.inner();
        if inner.writer.is_some()
            || !inner
                .reason
                .as_ref()
                .is_some_and(HistoryUnavailableReason::retryable)
        {
            return Ok(None);
        }
        match open_store(&self.path) {
            Ok(store) => {
                let writer = store.writer();
                inner.readers.clear();
                inner.generation += 1;
                inner.writer = Some(writer.clone());
                inner.store = Some(store);
                inner.reason = None;
                Ok(Some(writer))
            }
            Err(e) => {
                inner.reason = Some(HistoryUnavailableReason::from(&e));
                Err(e.into())
            }
        }
    }

    /// Closes the store, moves the file (and its WAL) aside as
    /// `history-reset-<now_ms>.sqlite` and opens a fresh one: the way out of a corrupt or
    /// too-new database, and a full reset. Call with every source detached from the
    /// store. Returns the new writer; on failure history stays unavailable with the
    /// reason, and the error says what went wrong.
    pub fn reset(&self, now_ms: i64) -> Result<Writer, HistoryStoreError> {
        let mut inner = self.inner();
        inner.close(None);
        *self.health.lock_ok() = crate::HistoryHealth::default();
        let opened = statglass_store::move_aside(&self.path, now_ms).and_then(|moved| {
            if let Some(moved) = moved {
                tracing::warn!(to = %moved.display(), "history database moved aside");
            }
            open_store(&self.path)
        });
        match opened {
            Ok(store) => {
                let writer = store.writer();
                inner.writer = Some(writer.clone());
                inner.store = Some(store);
                inner.reason = None;
                Ok(writer)
            }
            Err(e) => {
                tracing::error!("resetting the history store failed: {e}");
                inner.reason = Some(HistoryUnavailableReason::from(&e));
                Err(e.into())
            }
        }
    }
}

impl HistoryStore {
    /// Starts [`Housekeeping`] on this history's file: pruning with the retention
    /// `retention` returns at that moment, the low-disk check, and `on_change` with the new
    /// health whenever it changes. Each round uses whatever store is open then and skips
    /// the round when there is none, so a store that comes back through `reset_history` is
    /// pruned too. Keep the handle: dropping it stops housekeeping.
    pub fn spawn_pruner(
        &self,
        retention: impl Fn() -> Retention + Send + 'static,
        on_change: impl Fn(HistoryHealth) + Send + 'static,
    ) -> std::io::Result<HousekeepingHandle> {
        let inner = Arc::clone(&self.inner);
        Housekeeping {
            path: self.path.clone(),
            schedule: Schedule::default(),
            writer: move || inner.lock_ok().writer.clone(),
            retention,
            health: Arc::clone(&self.health),
            on_change: move |h: crate::HistoryHealth| on_change(h),
        }
        .spawn()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const NOW: i64 = 1_800_000_000_000;
    fn temp_dir(name: &str) -> tempfile::TempDir {
        tempfile::Builder::new()
            .prefix(&format!("statglass-shell-{name}-"))
            .tempdir()
            .unwrap()
    }

    fn local_record() -> HostRecord {
        crate::test_support::mac_host(7)
    }

    #[test]
    fn a_store_that_cannot_take_the_host_goes_unavailable_and_reset_recovers_it() {
        let tmp = temp_dir("register-fails");
        let dir = tmp.path();
        drop(HistoryStore::open(dir));
        // The file opens fine but refuses every new host.
        let conn = statglass_store::rusqlite::Connection::open(dir.join(DB_FILE)).unwrap();
        conn.execute_batch(
            "CREATE TRIGGER refuse_hosts BEFORE INSERT ON hosts
             BEGIN SELECT RAISE(ABORT, 'disk says no'); END;",
        )
        .unwrap();
        drop(conn);

        let history = HistoryStore::open(dir);
        assert!(history.is_available(), "it opened");
        assert!(
            history.register_host(&local_record()).is_none(),
            "live-only"
        );
        assert!(!history.is_available());
        let reason = history.unavailable_reason().unwrap();
        assert!(
            matches!(&reason, HistoryUnavailableReason::Failed { message } if message.contains("disk says no")),
            "{reason:?}"
        );
        assert!(
            matches!(history.read(|r| r.hosts()), Err(HistoryStoreError::Unavailable { reason: Some(actual) }) if actual == reason)
        );
        assert!(history.writer().is_err());

        // The reset moves the file aside and starts over.
        history.reset(NOW).unwrap();
        assert!(history.register_host(&local_record()).is_some());
        assert_eq!(history.read(|r| r.hosts()).unwrap(), vec![local_record()]);
        assert!(dir.join(format!("history-reset-{NOW}.sqlite")).exists());
        history.close();
    }

    #[test]
    fn a_store_held_by_another_process_is_locked_and_reset_refuses() {
        let tmp = temp_dir("locked");
        let dir = tmp.path();
        let other = Store::open(StoreConfig::new(dir.join(DB_FILE))).unwrap();
        let history = HistoryStore::open(dir);
        assert_eq!(
            history.unavailable_reason(),
            Some(HistoryUnavailableReason::Locked)
        );
        assert!(matches!(
            history.reset(NOW),
            Err(HistoryStoreError::Store(StoreError::Locked { .. }))
        ));
        assert!(
            dir.join(DB_FILE).exists(),
            "the other process's file is untouched"
        );
        other.close().unwrap();
        history.reset(NOW).unwrap();
        assert!(history.is_available());
    }

    #[test]
    fn a_transient_open_failure_reopens_in_place() {
        let tmp = temp_dir("reopen");
        let dir = tmp.path();
        // Something in the way of the file stands in for a full disk or an I/O error.
        std::fs::create_dir(dir.join(DB_FILE)).unwrap();
        let history = HistoryStore::open(dir);
        assert!(matches!(
            history.unavailable_reason(),
            Some(HistoryUnavailableReason::Failed { .. })
        ));
        assert!(history.reopen().is_err(), "still in the way");
        assert!(!history.is_available());

        std::fs::remove_dir(dir.join(DB_FILE)).unwrap();
        assert!(history.reopen().unwrap().is_some());
        assert!(history.register_host(&local_record()).is_some());
        assert_eq!(history.read(|r| r.hosts()).unwrap(), vec![local_record()]);
        assert!(history.reopen().unwrap().is_none(), "already open");
        history.close();
        assert!(history.reopen().unwrap().is_none(), "closed on purpose");
    }

    #[test]
    fn a_lock_released_by_the_other_process_reopens() {
        let tmp = temp_dir("reopen-locked");
        let dir = tmp.path();
        let other = Store::open(StoreConfig::new(dir.join(DB_FILE))).unwrap();
        let history = HistoryStore::open(dir);
        assert!(matches!(
            history.reopen(),
            Err(HistoryStoreError::Store(StoreError::Locked { .. }))
        ));
        other.close().unwrap();
        assert!(history.reopen().unwrap().is_some());
        assert!(history.is_available());
    }

    #[test]
    fn a_damaged_file_is_not_reopened() {
        let tmp = temp_dir("reopen-corrupt");
        let dir = tmp.path();
        std::fs::write(dir.join(DB_FILE), vec![0x5a; 8192]).unwrap();
        let history = HistoryStore::open(dir);
        let reason = history.unavailable_reason().unwrap();
        assert!(!reason.retryable(), "{reason:?}");
        assert!(history.reopen().unwrap().is_none());
        assert_eq!(history.unavailable_reason(), Some(reason));
    }

    #[test]
    fn clearing_history_forgets_the_trim_once() {
        let h = HistoryStore::unavailable();
        assert_eq!(h.clear_trim(), None, "nothing to clear");
        *h.health.lock().unwrap() = crate::HistoryHealth {
            low_disk_paused: true,
            trimmed_before_ms: Some(NOW),
            trimmed_limit_bytes: Some(150_000_000),
            cap_met: false,
        };
        let cleared = h.clear_trim().unwrap();
        assert_eq!(cleared.trimmed_before_ms, None);
        assert!(cleared.cap_met && cleared.low_disk_paused);
        assert_eq!(h.health(), cleared);
        assert_eq!(h.clear_trim(), None);
    }
    #[test]
    fn reader_checked_out_across_reset_never_reenters_the_pool() {
        let temp = temp_dir("reader-generation");
        let history = HistoryStore::open(temp.path());
        let old_epoch = history.read(|r| Ok(r.epoch())).unwrap();
        history
            .read(|reader| {
                assert_eq!(reader.epoch(), old_epoch);
                history.reset(NOW).unwrap();
                Ok(())
            })
            .unwrap();
        let new_epoch = history.read(|r| Ok(r.epoch())).unwrap();
        assert_ne!(old_epoch, new_epoch);
        assert_eq!(history.read(|r| Ok(r.epoch())).unwrap(), new_epoch);
    }

    /// Ten hours of a mirrored host's minutes, and 10 s rows that stop nine hours short.
    fn mirror_behind(history: &HistoryStore) -> statglass_schema::HostId {
        use statglass_schema::{SeriesKey, SyncKinds, Tier};
        use statglass_store::{CursorPage, PageLayout, PageRow};
        let host = local_record();
        let writer = history.register_host(&host).unwrap();
        for (tier, newest) in [(Tier::M1, NOW - 60_000), (Tier::S10, NOW - 9 * 3_600_000)] {
            let page = CursorPage {
                tier,
                epoch: uuid::Uuid::from_u128(5),
                kinds: SyncKinds::ALL,
                layouts: vec![PageLayout {
                    layout_no: 0,
                    series: vec![SeriesKey::parse("cpu.total").unwrap()],
                }],
                rows: vec![PageRow {
                    seq: 1,
                    bucket_ts: tier.bucket_start(newest).unwrap(),
                    layout_no: 0,
                    stats: vec![1., 3., 2.],
                }],
                gaps: vec![],
                events: vec![],
                last_seq: 1,
                more: false,
            };
            writer.ingest_page_durable(host.id, page).unwrap();
        }
        host.id
    }

    #[test]
    fn every_reader_learns_where_the_rows_in_memory_begin() {
        use statglass_schema::Tier;
        let temp = temp_dir("memory-from");
        let history = HistoryStore::open(temp.path());
        let host = mirror_behind(&history);
        let hour_ago = NOW - 3_600_000;
        let last_hour = || {
            history
                .read(|r| r.auto_tier_for(host, hour_ago, NOW))
                .unwrap()
        };
        assert_eq!(last_hour(), Tier::M1, "nothing in memory");
        history.set_memory_from(Some(hour_ago));
        assert_eq!(last_hour(), Tier::S10, "the pooled reader");
        history
            .read(|_| {
                assert_eq!(last_hour(), Tier::S10, "a second connection");
                Ok(())
            })
            .unwrap();

        // The rows are not in the file, so replacing it leaves them where they were.
        history.reset(NOW).unwrap();
        mirror_behind(&history);
        assert_eq!(last_hour(), Tier::S10, "after a reset");

        history.set_memory_from(None);
        assert_eq!(last_hour(), Tier::M1, "the pooled reader again");
    }

    /// A mirror can say where its rows begin while the store it needs is still locked.
    #[test]
    fn a_reopened_store_learns_where_the_rows_in_memory_begin() {
        use statglass_schema::Tier;
        let temp = temp_dir("memory-from-reopen");
        let other = Store::open(StoreConfig::new(temp.path().join(DB_FILE))).unwrap();
        let history = HistoryStore::open(temp.path());
        history.set_memory_from(Some(NOW - 3_600_000));
        other.close().unwrap();
        assert!(history.reopen().unwrap().is_some());
        let host = mirror_behind(&history);
        let tier = history
            .read(|r| r.auto_tier_for(host, NOW - 3_600_000, NOW))
            .unwrap();
        assert_eq!(tier, Tier::S10);
    }

    #[test]
    fn a_burst_of_concurrent_reads_leaves_at_most_the_idle_cap_pooled() {
        let temp = temp_dir("reader-cap");
        let history = HistoryStore::open(temp.path());
        // Six reads in flight at once, as the Timeline's lanes and heatmap issue them.
        let barrier = std::sync::Barrier::new(6);
        std::thread::scope(|s| {
            for _ in 0..6 {
                s.spawn(|| {
                    history
                        .read(|r| {
                            barrier.wait();
                            Ok(r.epoch())
                        })
                        .unwrap()
                });
            }
        });
        assert_eq!(history.inner().readers.len(), MAX_IDLE_READERS);
    }
}
