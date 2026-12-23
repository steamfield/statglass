//! Sync pages: rows, gaps and events after a cursor, bounded by count and by estimated
//! wire size, so a small page costs a small read.
//!
//! Each table is stepped on its own until it holds one item more than its page could
//! carry, then the tables are merged by `seq` and cut. The extra item is what makes the
//! cut safe: it marks where that table's unread rows begin, and the merged page never
//! reaches past it.

use std::collections::{HashMap, HashSet};

use rusqlite::{Row, params};
use statglass_schema::{Cursor, HostId, SyncKinds, SyncRowKind, Tier};

use super::{Reader, gap_from_row, load_layout};
use crate::blob;
use crate::db::{self, tier_table};
use crate::error::Result;
use crate::types::{CursorPage, CursorRead, PageEvent, PageGap, PageLayout, PageLimit, PageRow};

/// Most items one page carries, whatever the caller asks for.
const MAX_PAGE_ROWS: u32 = 2000;

const GAPS_SQL: &str = "SELECT start_ts, end_ts, module, reason, seq, export_id FROM gaps
     WHERE host_id = ?1 AND seq > ?2 AND (end_ts IS NULL OR end_ts >= ?4)
     ORDER BY seq LIMIT ?3";

const EVENTS_SQL: &str = "SELECT seq, export_id, ts, kind, payload FROM events
     WHERE host_id = ?1 AND seq > ?2 AND ts >= ?4 ORDER BY seq LIMIT ?3";

/// Which rows of a host a page may take from each table.
struct Span {
    host_ref: i64,
    after_seq: i64,
    /// Oldest timestamp to export, ms epoch.
    floor_ms: i64,
}

/// A bucket row as stored: its layout by database id and its stats still packed.
struct StoredRow {
    seq: i64,
    bucket_ts: i64,
    layout_id: u32,
    stats: Vec<u8>,
}

enum PageItem {
    Row(StoredRow),
    Gap(PageGap),
    Event(PageEvent),
}

impl PageItem {
    fn seq(&self) -> i64 {
        match self {
            Self::Row(row) => row.seq,
            Self::Gap(gap) => gap.seq,
            Self::Event(event) => event.seq,
        }
    }

    /// Encoded size of the item alone, without the layout a row refers to.
    fn wire_cost(&self) -> usize {
        match self {
            Self::Row(row) => wire::row(row.stats.len() / size_of::<f32>()),
            Self::Gap(gap) => wire::gap(gap),
            Self::Event(event) => wire::event(event),
        }
    }
}

/// An item and what it adds to a page, including its layout when it is the first to use it.
struct CostedItem {
    item: PageItem,
    cost: usize,
}

/// Counts items into a page until the next one would not fit.
struct PageBudget {
    limit: PageLimit,
    items: u32,
    bytes: usize,
}

impl PageBudget {
    fn new(limit: PageLimit) -> Self {
        Self {
            limit,
            items: 0,
            bytes: wire::ENVELOPE,
        }
    }

    /// Takes an item of `cost` bytes if it fits. The first item always does.
    fn admit(&mut self, cost: usize) -> bool {
        let bytes = self.bytes.saturating_add(cost);
        let fits = self.items < self.limit.max_rows && bytes <= self.limit.max_bytes;
        if self.items > 0 && !fits {
            return false;
        }
        self.items += 1;
        self.bytes = bytes;
        true
    }
}

impl Reader {
    /// As [`Reader::read_after_since`], stopping before the page's estimated encoded size
    /// passes `limit.max_bytes`. A page holds at least one item when one exists.
    ///
    /// Fails with [`crate::StoreError::UnknownHost`] for a host this store has not seen and
    /// [`crate::StoreError::Corrupt`] when a row names a layout that is missing.
    pub fn read_page(
        &mut self,
        host: HostId,
        tier: Tier,
        after: Option<Cursor>,
        limit: PageLimit,
        kinds: SyncKinds,
        from_ms: Option<i64>,
    ) -> Result<CursorRead> {
        let limit = PageLimit {
            max_rows: limit.max_rows.clamp(1, MAX_PAGE_ROWS),
            ..limit
        };
        // One snapshot for every table: a gap committed after the bucket rows were read
        // would otherwise move `last_seq` past buckets of the same commit, for good.
        self.with_history_snapshot(|reader| {
            reader.page_in_snapshot(host, tier, after, limit, kinds, from_ms)
        })
    }

    fn page_in_snapshot(
        &mut self,
        host: HostId,
        tier: Tier,
        after: Option<Cursor>,
        limit: PageLimit,
        kinds: SyncKinds,
        from_ms: Option<i64>,
    ) -> Result<CursorRead> {
        let host_ref = self.host_ref(host)?;
        let bucket_table = tier_table(tier)?;
        // A cursor into another database says nothing about this one's rows.
        let resume = after.filter(|cursor| cursor.epoch == self.epoch);
        if let Some(cursor) = resume
            && let Some(earliest_ts_ms) = self.pruned_past(host_ref, tier, kinds, cursor.seq)?
        {
            return Ok(CursorRead::Truncated {
                tier,
                earliest_ts_ms,
                epoch: self.epoch,
            });
        }
        let span = Span {
            host_ref,
            after_seq: resume.map_or(0, |cursor| cursor.seq),
            floor_ms: from_ms.unwrap_or(i64::MIN),
        };
        let mut items = self.step_tables(bucket_table, tier, &span, limit, kinds)?;
        items.sort_by_key(|costed| costed.item.seq());
        let more = cut_to_budget(&mut items, limit);

        let page = CursorPage {
            tier,
            epoch: self.epoch,
            kinds,
            layouts: Vec::new(),
            rows: Vec::new(),
            gaps: Vec::new(),
            events: Vec::new(),
            last_seq: items.last().map_or(span.after_seq, |last| last.item.seq()),
            more,
        };
        Ok(CursorRead::Page(self.fill_page(page, items)?))
    }

    /// The start of what is left when pruning removed rows after `seq`, or `None` when the
    /// cursor is still good.
    fn pruned_past(
        &self,
        host_ref: i64,
        tier: Tier,
        kinds: SyncKinds,
        seq: i64,
    ) -> Result<Option<i64>> {
        let cutoff_after = |mark: Option<(i64, i64)>| {
            mark.filter(|&(pruned_seq, _)| pruned_seq > seq)
                .map(|(_, cutoff_ms)| cutoff_ms)
        };
        let pruned = cutoff_after(self.pruned(host_ref, tier)?);
        // Minutes rolled into M15 are gone for a receiver that cannot take M15 rows.
        if tier == Tier::M1 && !kinds.contains(SyncRowKind::M15) {
            let rolled = cutoff_after(self.pruned_key(host_ref, db::M1_ROLLED)?);
            return Ok(pruned.max(rolled));
        }
        Ok(pruned)
    }

    /// Steps every table that `tier` and `kinds` put on the page, one after the other.
    fn step_tables(
        &mut self,
        bucket_table: &str,
        tier: Tier,
        span: &Span,
        limit: PageLimit,
        kinds: SyncKinds,
    ) -> Result<Vec<CostedItem>> {
        let bucket_kind = if tier == Tier::M15 {
            SyncRowKind::M15
        } else {
            SyncRowKind::Buckets
        };
        let mut items = Vec::new();
        if kinds.contains(bucket_kind) {
            let sql = format!(
                "SELECT seq, bucket_ts, layout_id, blob FROM {bucket_table}
                 WHERE host_id = ?1 AND seq > ?2 AND bucket_ts >= ?4 ORDER BY seq LIMIT ?3"
            );
            items = self.step_table(&sql, span, limit, bucket_from_row)?;
        }
        #[cfg(test)]
        if let Some(hook) = self.after_page_buckets.take() {
            hook();
        }
        if tier == Tier::M1 && kinds.contains(SyncRowKind::Gaps) {
            items.extend(self.step_table(GAPS_SQL, span, limit, page_gap_from_row)?);
        }
        if tier == Tier::M1 && kinds.contains(SyncRowKind::Events) {
            items.extend(self.step_table(EVENTS_SQL, span, limit, event_from_row)?);
        }
        Ok(items)
    }

    /// The items of one table that would fit a page by themselves, plus the first that
    /// would not.
    fn step_table(
        &mut self,
        sql: &str,
        span: &Span,
        limit: PageLimit,
        read_item: fn(&Row<'_>) -> rusqlite::Result<PageItem>,
    ) -> Result<Vec<CostedItem>> {
        let row_limit = i64::from(limit.max_rows) + 1;
        let mut stmt = self.conn.prepare_cached(sql)?;
        let mut rows = stmt.query(params![
            span.host_ref,
            span.after_seq,
            row_limit,
            span.floor_ms
        ])?;
        let mut budget = PageBudget::new(limit);
        let mut charged_layouts = HashSet::new();
        let mut items = Vec::new();
        while let Some(row) = rows.next()? {
            #[cfg(test)]
            {
                self.page_rows_stepped += 1;
            }
            let item = read_item(row)?;
            let mut cost = item.wire_cost();
            if let PageItem::Row(StoredRow { layout_id, .. }) = item
                && charged_layouts.insert(layout_id)
            {
                cost += wire::layout(&load_layout(&self.conn, &mut self.layouts, layout_id)?);
            }
            items.push(CostedItem { item, cost });
            if !budget.admit(cost) {
                break;
            }
        }
        Ok(items)
    }

    /// Adds `items` to `page`, numbering each layout at its first use.
    fn fill_page(&mut self, mut page: CursorPage, items: Vec<CostedItem>) -> Result<CursorPage> {
        let mut layout_nos: HashMap<u32, u32> = HashMap::new();
        for CostedItem { item, .. } in items {
            match item {
                PageItem::Row(row) => {
                    let layout_no = match layout_nos.get(&row.layout_id) {
                        Some(&known) => known,
                        None => {
                            let next = page.layouts.len() as u32;
                            page.layouts.push(PageLayout {
                                layout_no: next,
                                series: self.layout(row.layout_id)?.to_vec(),
                            });
                            layout_nos.insert(row.layout_id, next);
                            next
                        }
                    };
                    page.rows.push(PageRow {
                        seq: row.seq,
                        bucket_ts: row.bucket_ts,
                        layout_no,
                        stats: blob::unpack_f32s(&row.stats)?,
                    });
                }
                PageItem::Gap(gap) => page.gaps.push(gap),
                PageItem::Event(event) => page.events.push(event),
            }
        }
        Ok(page)
    }
}

/// Drops what does not fit from items in `seq` order, and says whether anything was.
///
/// This covers rows never read too. A table that stopped early carries an item over its own
/// budget, and items of other tables only add to the cost before it, so the cut always
/// falls at or before that item.
fn cut_to_budget(items: &mut Vec<CostedItem>, limit: PageLimit) -> bool {
    let mut budget = PageBudget::new(limit);
    let kept = items
        .iter()
        .take_while(|costed| budget.admit(costed.cost))
        .count();
    let more = kept < items.len();
    items.truncate(kept);
    more
}

fn bucket_from_row(r: &Row<'_>) -> rusqlite::Result<PageItem> {
    Ok(PageItem::Row(StoredRow {
        seq: r.get(0)?,
        bucket_ts: r.get(1)?,
        layout_id: r.get(2)?,
        stats: r.get(3)?,
    }))
}

fn page_gap_from_row(r: &Row<'_>) -> rusqlite::Result<PageItem> {
    Ok(PageItem::Gap(PageGap {
        source_id: Some(r.get(5)?),
        seq: r.get(4)?,
        gap: gap_from_row(r)?,
    }))
}

fn event_from_row(r: &Row<'_>) -> rusqlite::Result<PageItem> {
    Ok(PageItem::Event(PageEvent {
        seq: r.get(0)?,
        source_id: Some(r.get(1)?),
        ts_ms: r.get(2)?,
        kind: r.get(3)?,
        payload: r.get(4)?,
    }))
}

/// Upper bounds on the CBOR size of a page's parts. The store cannot see the protocol
/// crate, so the field names here repeat `SyncPage`, `WireLayout`, `WireBucket`, `WireGap`
/// and `WireEvent`; `statglass-remote`'s `page_budget` test holds them to the real encoder.
mod wire {
    use statglass_schema::SeriesKey;

    use crate::types::{PageEvent, PageGap};

    /// A 64-bit integer with its header.
    const INT: usize = 9;
    /// A 32-bit integer or float with its header.
    const WORD: usize = 5;
    /// The header of an array or map whose length is not known yet.
    const COUNT: usize = 5;
    /// `true`, `false` or `null`, or the header of a map with under 24 fields.
    const BYTE: usize = 1;
    const UUID: usize = header(16) + 16;
    /// Room for the text of any tier.
    const TIER: usize = text_len(16);

    /// The message with an empty page: `{"t": "SyncPage", "c": {...}}`.
    pub const ENVELOPE: usize = BYTE
        + field("t", text_len("SyncPage".len()))
        + field("c", BYTE)
        + field("tier", TIER)
        + field("epoch", UUID)
        + field("layouts", COUNT)
        + field("rows", COUNT)
        + field("gaps", COUNT)
        + field("events", COUNT)
        + field("last_seq", INT)
        + field("more", BYTE);

    /// The header of a text, byte string or array of `len`.
    const fn header(len: usize) -> usize {
        match len {
            0..=23 => 1,
            24..=0xff => 2,
            0x100..=0xffff => 3,
            0x1_0000..=0xffff_ffff => 5,
            _ => 9,
        }
    }

    const fn text_len(len: usize) -> usize {
        header(len) + len
    }

    /// A map entry: the field's name and a value of `value` bytes.
    const fn field(name: &str, value: usize) -> usize {
        text_len(name.len()) + value
    }

    /// A bucket row holding `stats` floats.
    pub const fn row(stats: usize) -> usize {
        BYTE + field("seq", INT)
            + field("bucket_ts", INT)
            + field("layout_no", WORD)
            + field("stats", header(stats) + stats * WORD)
    }

    pub fn layout(series: &[SeriesKey]) -> usize {
        let keys: usize = series.iter().map(series_key).sum();
        BYTE + field("layout_no", WORD) + field("series", header(series.len()) + keys)
    }

    fn series_key(key: &SeriesKey) -> usize {
        let pairs: usize = key
            .labels
            .iter()
            .map(|(name, value)| header(2) + text_len(name.len()) + text_len(value.len()))
            .sum();
        BYTE + field("metric", text_len(key.metric.as_str().len()))
            + field("labels", header(key.labels.len()) + pairs)
    }

    pub fn gap(gap: &PageGap) -> usize {
        let module = gap
            .gap
            .module
            .map_or(BYTE, |module| text_len(module.as_str().len()));
        BYTE + field("source_id", INT)
            + field("seq", INT)
            + field("start_ms", INT)
            + field("end_ms", INT)
            + field("module", module)
            + field("reason", text_len(gap.gap.reason.as_str().len()))
    }

    pub fn event(event: &PageEvent) -> usize {
        BYTE + field("source_id", INT)
            + field("seq", INT)
            + field("ts_ms", INT)
            + field("kind", text_len(event.kind.len()))
            + field("payload", text_len(event.payload.len()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{BucketRow, Store, StoreConfig, StoreError};
    use statglass_schema::{Gap, GapReason, HostInfo, HostRecord, OsKind, SeriesKey};
    use uuid::Uuid;

    const HOST: HostId = HostId(Uuid::nil());
    const MIN: i64 = 60_000;
    const ITEMS_PER_TABLE: usize = 40;

    /// Forty minutes, each with a bucket, a gap and an event.
    fn history(name: &str) -> (tempfile::TempDir, Store) {
        let dir = crate::test_dir(name);
        let store = Store::open(StoreConfig::new(dir.path().join("h.sqlite"))).unwrap();
        let writer = store.writer();
        writer
            .upsert_host(HostRecord {
                id: HOST,
                is_local: true,
                display_name: "fixture".into(),
                info: HostInfo {
                    os: OsKind::Linux,
                    os_version: "1".into(),
                    model: None,
                    chip: None,
                    chip_known: false,
                    cpu_topology: Vec::new(),
                    mem_total_bytes: 0,
                    boot_time_ms: 0,
                    gpu_dvfs_mhz: Vec::new(),
                    kernel: None,
                    boot_mounts: Vec::new(),
                },
            })
            .unwrap();
        let series = [SeriesKey::parse("cpu.total").unwrap()].into();
        for minute in 0..ITEMS_PER_TABLE as i64 {
            let ts = minute * MIN;
            writer
                .write_bucket(BucketRow {
                    host: HOST,
                    tier: Tier::M1,
                    bucket_ts: ts,
                    series: std::sync::Arc::clone(&series),
                    stats: vec![0.1, 0.3, 0.2],
                })
                .unwrap();
            let gap = Gap::host(ts, Some(ts + 1), GapReason::Paused).unwrap();
            writer.write_gap(HOST, gap).unwrap();
            writer
                .write_event(HOST, ts, "fans_ramped", vec![0; 50])
                .unwrap();
        }
        writer.flush().unwrap();
        (dir, store)
    }

    fn read(reader: &mut Reader, limit: PageLimit, kinds: SyncKinds) -> Result<CursorPage> {
        match reader.read_page(HOST, Tier::M1, None, limit, kinds, None)? {
            CursorRead::Page(page) => Ok(page),
            CursorRead::Truncated { .. } => panic!("nothing was pruned"),
        }
    }

    #[test]
    fn a_table_is_stepped_at_most_one_row_past_the_page() {
        let (_dir, store) = history("page-lazy");
        for kind in [SyncRowKind::Buckets, SyncRowKind::Gaps, SyncRowKind::Events] {
            for (max_rows, max_bytes) in [(2000, 0), (2000, 1_000), (5, usize::MAX)] {
                let limit = PageLimit {
                    max_rows,
                    max_bytes,
                };
                let mut reader = store.reader().unwrap();
                let page = read(&mut reader, limit, SyncKinds::NONE.with(kind)).unwrap();
                let kept = page.rows.len() + page.gaps.len() + page.events.len();
                assert!((1..20).contains(&kept), "{kind:?} {limit:?}: kept {kept}");
                assert_eq!(reader.page_rows_stepped, kept + 1, "{kind:?} {limit:?}");
                assert!(page.more, "{kind:?} {limit:?}");
            }
        }
    }

    /// The writer commits a minute and a later gap while a page is between its tables.
    #[test]
    fn a_commit_during_a_page_read_is_left_whole_for_the_next_page() {
        let (_dir, store) = history("page-snapshot");
        let limit = PageLimit {
            max_rows: 2000,
            max_bytes: usize::MAX,
        };
        let mut reader = store.reader().unwrap();
        let writer = store.writer();
        let new_ts = ITEMS_PER_TABLE as i64 * MIN;
        reader.after_page_buckets = Some(Box::new(move || {
            writer
                .write_bucket(BucketRow {
                    host: HOST,
                    tier: Tier::M1,
                    bucket_ts: new_ts,
                    series: [SeriesKey::parse("cpu.total").unwrap()].into(),
                    stats: vec![0.1, 0.3, 0.2],
                })
                .unwrap();
            let gap = Gap::host(new_ts, Some(new_ts + 1), GapReason::Paused).unwrap();
            writer.write_gap(HOST, gap).unwrap();
            writer.flush().unwrap();
        }));

        let first = read(&mut reader, limit, SyncKinds::ALL).unwrap();
        assert!(!reader.in_transaction());
        let after = Cursor {
            epoch: first.epoch,
            seq: first.last_seq,
        };
        let next = reader
            .read_page(HOST, Tier::M1, Some(after), limit, SyncKinds::ALL, None)
            .unwrap();
        let CursorRead::Page(next) = next else {
            panic!("nothing was pruned")
        };
        let starts: Vec<_> = next.rows.iter().map(|row| row.bucket_ts).collect();
        assert_eq!(starts, [new_ts]);
        assert_eq!(next.gaps.len(), 1);
    }

    #[test]
    fn a_row_naming_a_missing_layout_is_corrupt() {
        let (_dir, store) = history("page-missing-layout");
        let raw = rusqlite::Connection::open(store.path()).unwrap();
        raw.execute_batch("PRAGMA foreign_keys = OFF; DELETE FROM layouts;")
            .unwrap();
        let limit = PageLimit {
            max_rows: 2000,
            max_bytes: 0,
        };
        let error = read(&mut store.reader().unwrap(), limit, SyncKinds::ALL).unwrap_err();
        assert!(
            matches!(&error, StoreError::Corrupt(what) if what.contains("missing layout")),
            "{error:?}"
        );
    }
}
