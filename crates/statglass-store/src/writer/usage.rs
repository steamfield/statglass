//! Persist every usage identity and sufficient statistic before interval ranking.
use std::collections::BTreeMap;

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use rusqlite::{OptionalExtension, params};
use statglass_schema::{HostId, lock::LockExt};

use super::{Op, State, Writer, log_queued, widen};
use crate::usage::{UsageBucket, UsageCommits, UsageFacts, UsageProcessFacts, frames};
pub(super) type Pending = BTreeMap<(i64, i64), BTreeMap<i64, [Vec<(u64, UsageFacts)>; 3]>>;
use crate::{Result, StoreError};

/// Tickets for queued usage buckets, numbered in queue order, and how far they are on
/// disk. Lets the engine drop a recent bucket once it is durable instead of holding
/// every bucket for a fixed span.
#[derive(Default)]
pub(super) struct UsageTickets {
    next: Mutex<u64>,
    committed: AtomicU64,
    failed_through: AtomicU64,
}

impl UsageTickets {
    /// A write or the batch holding tickets up to `through` failed: those buckets are
    /// not on disk.
    fn failed(&self, through: u64) {
        self.failed_through.fetch_max(through, Ordering::Release);
    }
}

/// The writer's side of [`UsageTickets`]: the newest ticket in the open batch.
#[derive(Default)]
pub(super) struct Batch {
    pub(super) tickets: Arc<UsageTickets>,
    newest: Option<u64>,
}

impl Batch {
    /// The open batch committed (`true`) or was rolled back.
    pub(super) fn finish(&mut self, committed: bool) {
        if let Some(ticket) = self.newest.take() {
            if committed {
                self.tickets.committed.fetch_max(ticket, Ordering::Release);
            } else {
                self.tickets.failed(ticket);
            }
        }
    }
}

impl State {
    /// [`Op::Usage`]: writes a queued bucket into the open batch.
    pub(super) fn queued_usage(&mut self, host: HostId, bucket: &UsageBucket, ticket: u64) {
        let res = self.apply(|s| s.write_usage(host, bucket));
        if res.is_ok() {
            widen(&mut self.batch_span, host, bucket.from_ms, bucket.to_ms);
            self.usage_batch.newest = Some(ticket);
        } else {
            self.usage_batch.tickets.failed(ticket);
        }
        log_queued("usage", res);
    }

    pub(super) fn write_usage(&mut self, host: HostId, bucket: &UsageBucket) -> Result<()> {
        let host = self.host_ref(host)?;
        self.conn
            .prepare_cached(
                "INSERT INTO usage_recording_start(host_id,from_ms) VALUES(?1,?2)
                 ON CONFLICT(host_id) DO UPDATE SET from_ms=min(from_ms,excluded.from_ms)",
            )?
            .execute(params![host, bucket.from_ms])?;
        let mut app_ids = BTreeMap::new();
        let mut apps = BTreeMap::new();
        for app in &bucket.apps {
            let id = self.usage_app_id(host, &app.name, bucket.to_ms, &mut app_ids)?;
            apps.entry(id as u64)
                .or_insert_with(UsageFacts::default)
                .merge(&app.facts);
        }
        let mut processes = BTreeMap::new();
        let width = bucket.to_ms - bucket.from_ms;
        for p in bucket
            .processes
            .iter()
            .filter(|p| p.facts.is_active_process(width))
        {
            let app = self.usage_app_id(host, &p.app_name, bucket.to_ms, &mut app_ids)?;
            let id = self.usage_process_id(host, app, p, bucket.to_ms)?;
            processes
                .entry(id as u64)
                .or_insert_with(UsageFacts::default)
                .merge(&p.facts);
        }
        let source = UsageFacts {
            coverage: bucket.source,
            ..UsageFacts::default()
        };
        self.conn
            .prepare_cached(
                "DELETE FROM usage_uncertain WHERE host_id=?1 AND discovery_bucket_ts=?2",
            )?
            .execute(params![host, bucket.from_ms])?;
        for u in crate::usage::grouped_uncertainty(&bucket.uncertain_network)? {
            if u.possible_to_ms <= u.possible_from_ms || u.records == 0 {
                return Err(StoreError::Usage(
                    "invalid uncertain network interval".into(),
                ));
            }
            let app = u
                .app_name
                .as_ref()
                .map(|n| self.usage_app_id(host, n, bucket.to_ms, &mut app_ids))
                .transpose()?;
            let seq = self.alloc_seq();
            self.conn.prepare_cached("INSERT INTO usage_uncertain(host_id,app_id,discovery_bucket_ts,possible_from_ms,possible_to_ms,rx_bytes,tx_bytes,records,seq) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)")?.execute(params![host,app,bucket.from_ms,u.possible_from_ms,u.possible_to_ms,signed(u.rx_bytes)?,signed(u.tx_bytes)?,signed(u.records)?,seq])?;
        }
        let batch = statglass_schema::floor_to(bucket.from_ms, frames::BATCH_MS);
        self.usage_pending.entry((host, batch)).or_default().insert(
            bucket.from_ms,
            [
                apps.into_iter().collect(),
                processes.into_iter().collect(),
                vec![(0, source)],
            ],
        );
        Ok(())
    }

    pub(super) fn flush_usage_pending(&mut self) -> Result<()> {
        let pending = std::mem::take(&mut self.usage_pending);
        let result = (|| {
            for (&(host, batch), updates) in &pending {
                for (index, table) in [
                    "usage_app_buckets",
                    "usage_process_buckets",
                    "usage_coverage",
                ]
                .into_iter()
                .enumerate()
                {
                    let mut frames = BTreeMap::new();
                    {
                        let mut stmt=self.conn.prepare_cached(&format!("SELECT bucket_ts,blob FROM {table} WHERE host_id=?1 AND width_ms=10000 AND bucket_ts>=?2 AND bucket_ts<?3 ORDER BY bucket_ts"))?;
                        let mut rows =
                            stmt.query(params![host, batch, batch + frames::BATCH_MS])?;
                        while let Some(row) = rows.next()? {
                            let at: i64 = row.get(0)?;
                            let blob: Vec<u8> = row.get(1)?;
                            frames.extend(frames::decode(&blob, at, None)?);
                        }
                    }
                    for (at, rows) in updates {
                        frames.insert(*at, rows[index].clone());
                    }
                    let blob = frames::encode(&frames.into_iter().collect::<Vec<_>>())?;
                    self.conn
                        .prepare_cached(&format!(
                            "DELETE FROM {table}
                             WHERE host_id=?1 AND width_ms=10000 AND bucket_ts>?2 AND bucket_ts<?3"
                        ))?
                        .execute(params![host, batch, batch + frames::BATCH_MS])?;
                    self.usage_upsert(table, host, 10_000, batch, &blob)?;
                }
            }
            Ok(())
        })();
        if result.is_err() {
            self.usage_pending = pending;
        }
        result
    }

    /// The ID of the app `name`, seen at `at`: its existing row, or a new one. `ids` holds
    /// the apps this bucket already resolved.
    fn usage_app_id(
        &mut self,
        host: i64,
        name: &str,
        at: i64,
        ids: &mut BTreeMap<String, i64>,
    ) -> Result<i64> {
        if let Some(&id) = ids.get(name) {
            return Ok(id);
        }
        if name.is_empty() || name.len() > 1024 || name.contains('\0') {
            return Err(StoreError::Usage("invalid app identity".into()));
        }
        // Not `RETURNING id`: SQLite builds a temporary table for it on every run, which costs
        // more than the lookup.
        self.conn
            .prepare_cached(
                "INSERT INTO usage_apps(host_id,name,last_ms) VALUES(?1,?2,?3)
                 ON CONFLICT(host_id,name) DO UPDATE SET last_ms=max(last_ms,excluded.last_ms)",
            )?
            .execute(params![host, name, at])?;
        let id = self
            .conn
            .prepare_cached("SELECT id FROM usage_apps WHERE host_id=?1 AND name=?2")?
            .query_row(params![host, name], |r| r.get(0))?;
        ids.insert(name.to_owned(), id);
        Ok(id)
    }

    /// The ID of one process instance of `app`, seen at `at`: its existing row, which keeps
    /// the name it was first recorded under, or a new one.
    fn usage_process_id(
        &self,
        host: i64,
        app: i64,
        process: &UsageProcessFacts,
        at: i64,
    ) -> Result<i64> {
        // Two statements for the same reason as `usage_app_id`.
        self.conn
            .prepare_cached(
                "INSERT INTO usage_processes(host_id,app_id,pid,start_time_us,name,last_ms)
                 VALUES(?1,?2,?3,?4,?5,?6)
                 ON CONFLICT(host_id,app_id,pid,start_time_us)
                 DO UPDATE SET last_ms=max(last_ms,excluded.last_ms)",
            )?
            .execute(params![
                host,
                app,
                process.pid,
                process.start_time_us,
                &*process.name,
                at
            ])?;
        let id = self
            .conn
            .prepare_cached(
                "SELECT id FROM usage_processes
                 WHERE host_id=?1 AND pid=?2 AND start_time_us=?3 AND app_id=?4",
            )?
            .query_row(
                params![host, process.pid, process.start_time_us, app],
                |r| r.get(0),
            )?;
        Ok(id)
    }

    pub(super) fn usage_upsert(
        &mut self,
        table: &str,
        host: i64,
        width: i64,
        at: i64,
        blob: &[u8],
    ) -> Result<()> {
        let previous: Option<Vec<u8>> = self
            .conn
            .prepare_cached(&format!(
                "SELECT blob FROM {table} WHERE host_id=?1 AND width_ms=?2 AND bucket_ts=?3"
            ))?
            .query_row(params![host, width, at], |r| r.get(0))
            .optional()?;
        if previous.as_deref() == Some(blob) {
            return Ok(());
        }
        let seq = self.alloc_seq();
        self.conn.prepare_cached(&format!("INSERT INTO {table}(host_id,width_ms,bucket_ts,seq,blob) VALUES(?1,?2,?3,?4,?5) ON CONFLICT(host_id,width_ms,bucket_ts) DO UPDATE SET seq=excluded.seq,blob=excluded.blob"))?.execute(params![host,width,at,seq,blob])?;
        Ok(())
    }
}

fn signed(value: u64) -> Result<i64> {
    i64::try_from(value)
        .map_err(|_| StoreError::Usage("network count exceeds storage integer range".into()))
}

impl Writer {
    /// Queue complete finest-resolution usage facts, before any floor or ranking.
    /// Returns the bucket's ticket for [`Writer::usage_commits`].
    ///
    /// # Errors
    ///
    /// [`StoreError::Usage`] for a bucket whose times or facts are out of range, and the
    /// queue's error when the writer cannot take it.
    pub fn write_usage_bucket(
        &self,
        host: HostId,
        bucket: impl Into<Arc<UsageBucket>>,
    ) -> Result<u64> {
        let bucket = bucket.into();
        crate::usage::validate_bucket(&bucket)?;
        // Numbered and sent under one lock, so tickets reach the writer in order.
        let mut next = self.usage_tickets.next.lock_ok();
        *next += 1;
        self.queue(Op::Usage(host, bucket, *next))?;
        Ok(*next)
    }

    /// How far queued usage buckets are on disk.
    pub fn usage_commits(&self) -> UsageCommits {
        UsageCommits {
            committed: self.usage_tickets.committed.load(Ordering::Acquire),
            failed_through: self.usage_tickets.failed_through.load(Ordering::Acquire),
        }
    }
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::*;
    use crate::db;
    use crate::usage::UsageAppFacts;

    const HOST: HostId = HostId(uuid::Uuid::from_u128(1));

    /// A writer state on a new file with [`HOST`] registered.
    fn state(name: &str) -> (tempfile::TempDir, State) {
        let dir = crate::test_dir(name);
        let path = dir.path().join("h.sqlite");
        let (conn, _) = db::open_writer(&path, 0).unwrap();
        conn.execute(
            "INSERT INTO hosts(id,uuid,is_local,name,info,created_ms) VALUES(1,?1,1,'h',x'',0)",
            [HOST.to_string()],
        )
        .unwrap();
        let (_tx, rx) = std::sync::mpsc::channel();
        let state = State::new(conn, path, Duration::from_secs(3600), rx).unwrap();
        (dir, state)
    }

    /// The ten seconds from `at` in which only the app `name` ran, as one busy process.
    fn bucket(at: i64, name: &str) -> UsageBucket {
        let facts = UsageFacts {
            cpu_seconds: 5.0,
            present_ms: 10_000,
            ..UsageFacts::default()
        };
        UsageBucket {
            from_ms: at,
            to_ms: at + 10_000,
            source: UsageFacts::default().coverage,
            apps: vec![UsageAppFacts {
                name: name.into(),
                facts: facts.clone(),
            }],
            processes: vec![UsageProcessFacts {
                app_name: name.into(),
                pid: 42,
                start_time_us: 1_000,
                name: name.into(),
                facts,
            }],
            uncertain_network: Vec::new(),
        }
    }

    /// `(id, last_ms)` of every row of an identity table.
    fn identities(s: &State, table: &str) -> Vec<(i64, i64)> {
        s.conn
            .prepare(&format!("SELECT id,last_ms FROM {table} ORDER BY id"))
            .unwrap()
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap()
    }

    #[test]
    fn a_known_app_and_process_keep_their_ids_and_newest_sighting() {
        let (_dir, mut s) = state("usage-known-ids");
        s.write_usage(HOST, &bucket(20_000, "Editor")).unwrap();
        s.write_usage(HOST, &bucket(30_000, "Browser")).unwrap();
        // An older bucket of a known app must not move its last sighting back.
        s.write_usage(HOST, &bucket(10_000, "Editor")).unwrap();
        s.write_usage(HOST, &bucket(40_000, "Browser")).unwrap();

        let rows = [(1, 30_000), (2, 50_000)];
        assert_eq!(identities(&s, "usage_apps"), rows);
        assert_eq!(identities(&s, "usage_processes"), rows);
        let recorded: Vec<(i64, u64, u64)> = s
            .usage_pending
            .values()
            .flatten()
            .map(|(at, [apps, processes, _])| (*at, apps[0].0, processes[0].0))
            .collect();
        assert_eq!(
            recorded,
            [
                (10_000, 1, 1),
                (20_000, 1, 1),
                (30_000, 2, 2),
                (40_000, 2, 2)
            ]
        );
    }

    #[test]
    fn an_invalid_app_name_is_refused_and_leaves_nothing_behind() {
        let (_dir, mut s) = state("usage-invalid-name");
        for name in ["", "nul\0inside", &"x".repeat(1025)] {
            let refused = s.apply(|s| s.write_usage(HOST, &bucket(10_000, name)));
            assert!(
                matches!(&refused, Err(StoreError::Usage(m)) if m == "invalid app identity"),
                "{name:?}: {refused:?}"
            );
            assert_eq!(identities(&s, "usage_apps"), []);
            assert_eq!(identities(&s, "usage_processes"), []);
            assert!(s.usage_pending.is_empty());
        }
        s.apply(|s| s.write_usage(HOST, &bucket(10_000, &"x".repeat(1024))))
            .unwrap();
        assert_eq!(identities(&s, "usage_apps"), [(1, 20_000)]);
    }
}
