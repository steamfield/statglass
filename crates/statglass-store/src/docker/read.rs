//! Bounded read transactions. Call begin under the writer/ring coordination lock.
mod catalog;
mod coverage;

use super::*;
use crate::{Result, StoreError};
use rusqlite::{Connection, OptionalExtension, params};
use statglass_schema::{HostId, RangeError, TimeRange};
use std::cell::OnceCell;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant};
static READERS: AtomicUsize = AtomicUsize::new(0);
const MAX_READERS: usize = 4;
/// How long one snapshot may keep reading. A debug build under a loaded test run reads
/// far slower than the shipped one, so it gets longer.
pub(crate) const LIFETIME: Duration =
    Duration::from_secs(if cfg!(debug_assertions) { 60 } else { 2 });

pub struct DockerReadSnapshot<'a> {
    conn: &'a Connection,
    engine: Option<i64>,
    host: HostId,
    deadline: Instant,
    retained_range: OnceCell<Option<(i64, i64)>>,
    pub generation: i64,
    pub durable_revision: i64,
}
impl Drop for DockerReadSnapshot<'_> {
    fn drop(&mut self) {
        let _ = self.conn.execute_batch("ROLLBACK");
        READERS.fetch_sub(1, Ordering::AcqRel);
    }
}
pub(crate) fn begin<'a>(
    conn: &'a Connection,
    host: HostId,
    daemon: &str,
    lifetime: Duration,
) -> Result<DockerReadSnapshot<'a>> {
    if !conn.is_autocommit() {
        return Err(invalid("reader already has a snapshot"));
    }
    READERS
        .try_update(Ordering::AcqRel, Ordering::Acquire, |n| {
            (n < MAX_READERS).then_some(n + 1)
        })
        .map_err(|_| invalid("four Docker history readers are active"))?;
    let result = (|| {
        conn.execute_batch("BEGIN")?;
        // This SELECT actually establishes the WAL read snapshot. BEGIN alone does not.
        let row:Option<(i64,i64,i64)>=conn.query_row("SELECT e.id,e.generation,e.durable_revision FROM docker_engines e JOIN hosts h ON h.id=e.host_id WHERE h.uuid=?1 AND e.daemon_id=?2",params![host.to_string(),daemon],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).optional()?;
        let (engine, generation, durable_revision) =
            row.map(|(e, g, r)| (Some(e), g, r)).unwrap_or((None, 0, 0));
        Ok(DockerReadSnapshot {
            conn,
            host,
            engine,
            generation,
            durable_revision,
            deadline: Instant::now() + lifetime,
            retained_range: OnceCell::new(),
        })
    })();
    if result.is_err() {
        let _ = conn.execute_batch("ROLLBACK");
        READERS.fetch_sub(1, Ordering::AcqRel);
    }
    result
}
impl DockerReadSnapshot<'_> {
    fn check(&self, bytes: usize) -> Result<()> {
        if bytes > MAX_QUERY_BYTES {
            return Err(invalid("history exceeds response byte bound"));
        }
        if Instant::now() >= self.deadline {
            return Err(invalid("history snapshot expired"));
        }
        Ok(())
    }
    /// Latest metadata for each container with any retained bucket in the range.
    /// Reads all tiers in this transaction so stopped, removed and recreated names
    /// retain their original identities. The caller ranks before truncating.
    pub fn comparison_candidates(&self, start: i64, end: i64) -> Result<Vec<DockerEntity>> {
        bounds(start, end, 0)?;
        let mut stmt = self.conn.prepare("SELECT e.external_id,m.effective_ms,m.revision,m.name,m.image,m.project,m.service,m.lifecycle,m.explicit_limit,m.effective_limit,m.capacity,m.last_seen_ms,m.tombstone,m.extras FROM docker_entities e JOIN docker_metadata m ON m.rowid=(SELECT rowid FROM docker_metadata latest WHERE latest.entity_id=e.id ORDER BY latest.effective_ms DESC,latest.revision DESC LIMIT 1) WHERE e.engine_id=?1 AND e.kind='container' AND (EXISTS(SELECT 1 FROM docker_10s b WHERE b.entity_id=e.id AND b.bucket_ms>=?2 AND b.bucket_ms<?3) OR EXISTS(SELECT 1 FROM docker_1m b WHERE b.entity_id=e.id AND b.bucket_ms>=?2 AND b.bucket_ms<?3) OR EXISTS(SELECT 1 FROM docker_15m b WHERE b.entity_id=e.id AND b.bucket_ms>=?2 AND b.bucket_ms<?3)) ORDER BY e.external_id")?;
        let mut rows = stmt.query(params![self.engine, start, end])?;
        let mut result = Vec::new();
        let mut bytes = 0;
        while let Some(r) = rows.next()? {
            let entity = DockerEntity {
                external_id: r.get(0)?,
                effective_ms: r.get(1)?,
                revision: r.get(2)?,
                name: r.get(3)?,
                image: r.get(4)?,
                project: r.get(5)?,
                service: r.get(6)?,
                lifecycle: r.get(7)?,
                explicit_limit: r.get(8)?,
                effective_limit: r.get(9)?,
                capacity: r.get(10)?,
                last_seen_ms: r.get(11)?,
                tombstone: r.get(12)?,
                extras: r.get(13)?,
            };
            bytes += entity.extras.len() + entity.name.len() + entity.image.len() + 512;
            self.check(bytes)?;
            result.push(entity);
        }
        Ok(result)
    }
    fn entity(&self, id: &str) -> Result<Option<i64>> {
        Ok(self
            .conn
            .query_row(
                "SELECT id FROM docker_entities WHERE engine_id=?1 AND kind=?2 AND external_id=?3",
                params![
                    self.engine,
                    if id.is_empty() {
                        "aggregate"
                    } else {
                        "container"
                    },
                    id
                ],
                |r| r.get(0),
            )
            .optional()?)
    }
    /// The end of the engine aggregate's newest population segment: when the process
    /// that wrote this history last observed the engine.
    pub fn last_observed(&self) -> Result<Option<i64>> {
        self.check(0)?;
        Ok(self.conn.query_row("SELECT max(last) FROM (SELECT max(end_ms) last FROM docker_10s_populations WHERE engine_id=?1 UNION ALL SELECT max(end_ms) FROM docker_1m_populations WHERE engine_id=?1 UNION ALL SELECT max(end_ms) FROM docker_15m_populations WHERE engine_id=?1)", [self.engine], |r| r.get(0))?)
    }
    pub fn retained_range(&self) -> Result<Option<(i64, i64)>> {
        self.check(0)?;
        // Every candidate in a comparison shares this immutable WAL snapshot.
        if let Some(range) = self.retained_range.get() {
            return Ok(*range);
        }
        let (start,end):(Option<i64>,Option<i64>)=self.conn.query_row("SELECT min(first),max(last) FROM (SELECT min(bucket_ms) first,max(bucket_ms+10000) last FROM docker_10s WHERE engine_id=?1 UNION ALL SELECT min(bucket_ms),max(bucket_ms+60000) FROM docker_1m WHERE engine_id=?1 UNION ALL SELECT min(bucket_ms),max(bucket_ms+900000) FROM docker_15m WHERE engine_id=?1)",[self.engine],|r|Ok((r.get(0)?,r.get(1)?)))?;
        let range = start.zip(end);
        let _ = self.retained_range.set(range);
        Ok(range)
    }
    pub fn cursor(&self) -> Result<Option<DockerCursor>> {
        self.check(0)?;
        Ok(self
            .conn
            .query_row(
                "SELECT time_ns,event_key FROM docker_event_cursors WHERE engine_id=?1",
                [self.engine],
                |r| {
                    Ok(DockerCursor {
                        time_ns: r.get(0)?,
                        event_key: r.get(1)?,
                    })
                },
            )
            .optional()?)
    }
    pub fn history(&self, q: &DockerHistoryQuery) -> Result<DockerHistory> {
        bounds(q.start_ms, q.end_ms, 900_000)?;
        if q.max_points == 0 || q.max_points > MAX_POINTS {
            return Err(invalid("invalid point bound"));
        }
        let t = table(q.tier)?;
        let Some(entity) = self.entity(&q.entity)? else {
            return Ok(DockerHistory::default());
        };
        let mut out = DockerHistory::default();
        let mut bytes = 0;
        let mut stmt=self.conn.prepare_cached(&format!("SELECT bucket_ms,layout_id,revision,payload FROM {t} WHERE entity_id=?1 AND bucket_ms>=?2 AND bucket_ms<?3 ORDER BY bucket_ms,layout_id LIMIT ?4"))?;
        let mut rows = stmt.query(params![
            entity,
            q.start_ms,
            q.end_ms,
            (q.max_points + 1) as i64
        ])?;
        let mut bucket_keys = std::collections::HashMap::new();
        while let Some(r) = rows.next()? {
            let payload: Vec<u8> = r.get(3)?;
            bytes += payload.len();
            self.check(bytes)?;
            if out.buckets.len() == q.max_points {
                return Err(invalid("resolution exceeds point bound"));
            }
            let (version, metrics): (u8, Vec<WeightedMetric>) = unpack(&payload)?;
            if version != 1 {
                return Err(invalid("unknown bucket version"));
            }
            let time = r.get(0)?;
            let layout: i64 = r.get(1)?;
            bucket_keys.insert((time, layout), out.buckets.len());
            out.buckets.push(DockerBucket {
                entity: q.entity.clone(),
                tier: q.tier,
                bucket_ms: time,
                revision: r.get(2)?,
                metrics,
                populations: Vec::new(),
            });
        }
        // One bounded relation query, never one metadata/population lookup per bucket.
        let mut stmt=self.conn.prepare_cached(&format!("SELECT b.bucket_ms,b.layout_id,p.revision,b.start_ms,b.end_ms FROM {t}_populations b JOIN docker_populations p ON p.id=b.population_id WHERE b.entity_id=?1 AND b.bucket_ms>=?2 AND b.bucket_ms<?3 ORDER BY b.bucket_ms,b.layout_id,b.segment LIMIT ?4"))?;
        let mut rows = stmt.query(params![
            entity,
            q.start_ms,
            q.end_ms,
            (MAX_POINTS * 128 + 1) as i64
        ])?;
        while let Some(r) = rows.next()? {
            bytes += 64;
            self.check(bytes)?;
            let key = (r.get::<_, i64>(0)?, r.get::<_, i64>(1)?);
            if let Some(i) = bucket_keys.get(&key)
                && let Some(b) = out.buckets.get_mut(*i)
            {
                b.populations.push(PopulationSegment {
                    revision: r.get(2)?,
                    start_ms: r.get(3)?,
                    end_ms: r.get(4)?,
                });
            }
        }
        let mut stmt=self.conn.prepare_cached("SELECT effective_ms,revision,name,image,project,service,lifecycle,explicit_limit,effective_limit,capacity,last_seen_ms,tombstone,extras FROM docker_metadata WHERE entity_id=?1 AND ((effective_ms>=?2 AND effective_ms<?3) OR (effective_ms,revision)=(SELECT effective_ms,revision FROM docker_metadata WHERE entity_id=?1 AND effective_ms<?2 ORDER BY effective_ms DESC,revision DESC LIMIT 1)) ORDER BY effective_ms,revision LIMIT 10001")?;
        let mut rows = stmt.query(params![entity, q.start_ms, q.end_ms])?;
        while let Some(r) = rows.next()? {
            let e = DockerEntity {
                external_id: q.entity.clone(),
                effective_ms: r.get(0)?,
                revision: r.get(1)?,
                name: r.get(2)?,
                image: r.get(3)?,
                project: r.get(4)?,
                service: r.get(5)?,
                lifecycle: r.get(6)?,
                explicit_limit: r.get(7)?,
                effective_limit: r.get(8)?,
                capacity: r.get(9)?,
                last_seen_ms: r.get(10)?,
                tombstone: r.get(11)?,
                extras: r.get(12)?,
            };
            bytes += pack(&e)?.len();
            self.check(bytes)?;
            if out.metadata.len() >= 10_000 {
                return Err(invalid("metadata response count exceeded"));
            }
            out.metadata.push(e);
        }
        Ok(out)
    }
    pub fn events(&self, q: &DockerEventQuery) -> Result<Vec<DockerEventRow>> {
        bounds(q.start_ms, q.end_ms, 0)?;
        let limit = if q.limit == 0 { 200 } else { q.limit.min(1000) };
        let entity = q
            .entity
            .as_deref()
            .map(|e| self.entity(e))
            .transpose()?
            .flatten();
        if q.entity.is_some() && entity.is_none() {
            return Ok(Vec::new());
        }
        let (filter, id) = if entity.is_some() {
            ("v.entity_id", entity)
        } else {
            ("v.engine_id", self.engine)
        };
        let (after_time, after_id) = q.after.clone().unwrap_or((i64::MIN, String::new()));
        let mut stmt=self.conn.prepare_cached(&format!("SELECT v.id,v.event_key,v.time_ns,v.action,v.payload,e.external_id FROM docker_events v LEFT JOIN docker_entities e ON e.id=v.entity_id WHERE {filter}=?1 AND v.time_ms>=?2 AND v.time_ms<?3 AND (v.time_ns,v.event_key)>(?4,?5) ORDER BY v.time_ns,v.event_key LIMIT ?6"))?;
        let mut rows = stmt.query(params![
            id,
            q.start_ms,
            q.end_ms,
            after_time,
            after_id,
            limit as i64
        ])?;
        let mut out = Vec::new();
        let mut bytes = 0;
        while let Some(r) = rows.next()? {
            let payload: Vec<u8> = r.get(4)?;
            bytes += payload.len() + 256;
            self.check(bytes)?;
            out.push(DockerEventRow {
                id: r.get(0)?,
                event_key: r.get(1)?,
                event: DockerEvent {
                    time_ns: r.get(2)?,
                    action: r.get(3)?,
                    attributes: unpack(&payload)?,
                    entity: r.get(5)?,
                },
            });
        }
        Ok(out)
    }
}
fn bounds(start: i64, end: i64, alignment_slop: i64) -> Result<()> {
    TimeRange::new(start, end, MAX_RANGE_MS + alignment_slop).map_err(|e| {
        // The slop covers bucket alignment; the limit a caller can act on is 30 days.
        let e = match e {
            RangeError::TooLong { span_ms, .. } => RangeError::TooLong {
                span_ms,
                max_ms: MAX_RANGE_MS,
            },
            e @ RangeError::Empty { .. } => e,
        };
        StoreError::Docker(e.to_string())
    })?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// One container with a bucket, an event and an engine-wide coverage row at time 0.
    fn seed(conn: &Connection, host: HostId) {
        let bucket = pack(&(1u8, Vec::<WeightedMetric>::new())).unwrap();
        let attributes = pack(&std::collections::BTreeMap::<String, String>::new()).unwrap();
        conn.execute_batch(&format!(
            "INSERT INTO hosts(id,uuid,is_local,name,info,created_ms) VALUES(1,'{host}',1,'host',x'',0);
             INSERT INTO docker_engines(id,host_id,daemon_id,runtime,last_seen_ms,generation) VALUES(1,1,'daemon','OrbStack',0,1);
             INSERT INTO docker_entities(id,host_id,engine_id,kind,external_id) VALUES(1,1,1,'container','c');
             INSERT INTO docker_metadata(entity_id,engine_id,host_id,effective_ms,revision,name,image,lifecycle,last_seen_ms,tombstone,extras) VALUES(1,1,1,0,1,'c','image','running',0,0,x'');
             INSERT INTO docker_layouts(id,version,hash) VALUES(1,1,'layout');
             INSERT INTO docker_coverage(host_id,engine_id,start_ms,reason,revision,sampled_ms,expected_ms) VALUES(1,1,0,'gap',1,0,0);"
        ))
        .unwrap();
        conn.execute(
            "INSERT INTO docker_10s(entity_id,bucket_ms,layout_id,engine_id,host_id,revision,payload) VALUES(1,0,1,1,1,1,?1)",
            [bucket],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO docker_events(host_id,engine_id,entity_id,event_key,time_ns,time_ms,action,payload) VALUES(1,1,1,'key',0,0,'start',?1)",
            [attributes],
        )
        .unwrap();
    }

    /// The rows each read returns, or why it failed.
    fn read_all(snapshot: &DockerReadSnapshot<'_>) -> Vec<(&'static str, Result<usize>)> {
        let mut covered = 0;
        let coverage = snapshot.engine_coverage(0, 900_000, |_| {
            covered += 1;
            Ok(())
        });
        let history = snapshot.history(&DockerHistoryQuery {
            entity: "c".into(),
            start_ms: 0,
            end_ms: 900_000,
            tier: Tier::S10,
            max_points: 10,
        });
        let events = snapshot.events(&DockerEventQuery {
            entity: None,
            start_ms: 0,
            end_ms: 900_000,
            after: None,
            limit: 0,
        });
        let candidates = snapshot.comparison_candidates(0, 900_000);
        vec![
            ("range", snapshot.retained_range().map(|r| r.iter().count())),
            ("candidates", candidates.map(|rows| rows.len())),
            ("history", history.map(|h| h.buckets.len())),
            ("events", events.map(|rows| rows.len())),
            ("coverage", coverage.map(|()| covered)),
        ]
    }

    #[test]
    fn a_snapshot_returns_no_rows_after_its_lifetime() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("history.sqlite");
        let (conn, _) = crate::db::open_writer(&path, 0).unwrap();
        let host = HostId(uuid::Uuid::nil());
        seed(&conn, host);

        let readable = begin(&conn, host, "daemon", LIFETIME).unwrap();
        for (read, rows) in read_all(&readable) {
            assert_eq!(rows.unwrap(), 1, "{read}");
        }
        drop(readable);

        let expired = begin(&conn, host, "daemon", Duration::ZERO).unwrap();
        for (read, rows) in read_all(&expired) {
            assert!(
                matches!(&rows, Err(StoreError::Docker(reason)) if reason == "history snapshot expired"),
                "{read}: {rows:?}"
            );
        }
        let late =
            expired.engine_coverage(0, 900_000, |_| panic!("a row from an expired snapshot"));
        assert!(late.is_err());
    }

    #[test]
    fn a_long_range_names_the_30_day_limit_not_the_alignment_slop() {
        let error = bounds(0, MAX_RANGE_MS + 900_001, 900_000).unwrap_err();
        assert!(
            error.to_string().ends_with("longer than 30 days"),
            "{error}"
        );
        assert!(bounds(0, MAX_RANGE_MS + 900_000, 900_000).is_ok());
    }
}
