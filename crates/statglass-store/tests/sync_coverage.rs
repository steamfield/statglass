//! Which tier an Auto read answers from while a mirror's tiers are still arriving.
#![allow(clippy::unwrap_used)] // A failed fixture write should fail the test at once.
mod common;

use common::{DAY, HOUR, MIN, T0, TempDir, bucket, host, layout, open, temp_dir};
use statglass_schema::{HostId, Labels, MetricId, SeriesSelector, SyncKinds, Tier};
use statglass_store::{
    CursorPage, ExportQuery, HistoryQuery, PageLayout, PageRow, Reader, Store, TierChoice,
};
use uuid::Uuid;

const QUARTER: i64 = 15 * MIN;
/// Now, on the mirrored host's clock.
const NOW: i64 = T0;

/// A store that mirrors one remote host.
struct Mirror {
    _dir: TempDir,
    store: Store,
    host: HostId,
}

impl Mirror {
    fn new(name: &str) -> Self {
        let dir = temp_dir(name);
        let store = open(&dir, "h.sqlite");
        let remote = host(2);
        store.writer().upsert_host(remote.clone()).unwrap();
        Self {
            _dir: dir,
            store,
            host: remote.id,
        }
    }

    /// Syncs a page of `tier`: its first and last rows, enough to say how far it reaches.
    /// `newest_ts` is the start of the last one.
    fn sync(&self, tier: Tier, oldest_ts: i64, newest_ts: i64) {
        let row = |seq, bucket_ts| PageRow {
            seq,
            bucket_ts,
            layout_no: 0,
            stats: vec![1., 3., 2.],
        };
        let page = CursorPage {
            tier,
            epoch: Uuid::from_u128(5),
            kinds: SyncKinds::ALL,
            layouts: vec![PageLayout {
                layout_no: 0,
                series: layout(&["cpu.total"]).to_vec(),
            }],
            rows: vec![row(1, oldest_ts), row(2, newest_ts)],
            gaps: vec![],
            events: vec![],
            last_seq: 2,
            more: false,
        };
        self.store
            .writer()
            .ingest_page_durable(self.host, page)
            .unwrap();
    }

    fn reader(&self) -> Reader {
        self.store.reader().unwrap()
    }

    /// The tier the last `span` of history answers from, as both the read and the
    /// tier lookup report it.
    fn tier_of_last(&self, span: i64) -> Tier {
        auto_tier(&mut self.reader(), self.host, NOW - span)
    }
}

fn query(host: HostId, from_ms: i64) -> HistoryQuery {
    HistoryQuery {
        host,
        selectors: vec![SeriesSelector {
            metric: MetricId::from_static("cpu.total"),
            labels: Labels::new(),
        }],
        from_ms,
        to_ms: NOW,
        tier: TierChoice::Auto,
        max_points: 10_000,
    }
}

fn auto_tier(reader: &mut Reader, host: HostId, from_ms: i64) -> Tier {
    let read = reader.history(&query(host, from_ms)).unwrap().tier;
    assert_eq!(reader.auto_tier_for(host, from_ms, NOW).unwrap(), read);
    read
}

#[test]
fn a_day_answers_from_minutes_until_the_ten_second_tier_catches_up() {
    let m = Mirror::new("day-midway");
    m.sync(Tier::M15, NOW - 30 * DAY, NOW - 7 * DAY);
    m.sync(Tier::M1, NOW - 7 * DAY, NOW - 2 * MIN);
    assert_eq!(m.tier_of_last(DAY), Tier::M1, "no 10 s row yet");
    m.sync(Tier::S10, NOW - DAY, NOW - 9 * HOUR);
    assert_eq!(m.tier_of_last(DAY), Tier::M1, "10 s rows hours behind");
    m.sync(Tier::S10, NOW - 9 * HOUR, NOW - MIN);
    assert_eq!(m.tier_of_last(DAY), Tier::S10, "caught up");
}

#[test]
fn a_week_answers_from_quarters_until_the_minutes_catch_up() {
    let m = Mirror::new("week-midway");
    m.sync(Tier::M15, NOW - 30 * DAY, NOW - QUARTER);
    m.sync(Tier::M1, NOW - 7 * DAY, NOW - 3 * DAY);
    assert_eq!(m.tier_of_last(7 * DAY), Tier::M15);
    m.sync(Tier::M1, NOW - 3 * DAY, NOW - MIN);
    assert_eq!(m.tier_of_last(7 * DAY), Tier::M1);
}

#[test]
fn a_first_sync_with_only_quarters_answers_from_them() {
    let m = Mirror::new("only-quarters");
    m.sync(Tier::M15, NOW - 30 * DAY, NOW - QUARTER);
    for span in [HOUR, DAY, 7 * DAY] {
        assert_eq!(m.tier_of_last(span), Tier::M15, "span {span}");
    }
}

#[test]
fn a_finer_tier_is_kept_when_the_coarser_ones_hold_no_rows() {
    let m = Mirror::new("coarser-empty");
    m.sync(Tier::S10, NOW - DAY, NOW - 9 * HOUR);
    assert_eq!(m.tier_of_last(DAY), Tier::S10);
}

#[test]
fn the_newest_rows_may_trail_by_the_allowed_lag_and_no_more() {
    for (behind, tier) in [
        (MIN, Tier::S10),
        (5 * MIN, Tier::S10),
        (5 * MIN + 10_000, Tier::M1),
    ] {
        let m = Mirror::new("s10-lag");
        m.sync(Tier::M1, NOW - DAY, NOW - MIN);
        m.sync(Tier::S10, NOW - DAY, NOW - MIN - behind);
        assert_eq!(m.tier_of_last(HOUR), tier, "10 s rows {behind} ms behind");
    }
    for (behind, tier) in [(QUARTER, Tier::M1), (QUARTER + MIN, Tier::M15)] {
        let m = Mirror::new("m1-lag");
        m.sync(Tier::M15, NOW - 30 * DAY, NOW - QUARTER);
        m.sync(Tier::M1, NOW - 7 * DAY, NOW - QUARTER - behind);
        assert_eq!(m.tier_of_last(7 * DAY), tier, "minutes {behind} ms behind");
    }
}

#[test]
fn a_range_inside_the_rows_held_in_memory_reads_the_ten_second_tier() {
    let m = Mirror::new("memory-from");
    m.sync(Tier::M1, NOW - 7 * DAY, NOW - MIN);
    m.sync(Tier::S10, NOW - DAY, NOW - 9 * HOUR);
    let mut reader = m.reader();
    assert_eq!(auto_tier(&mut reader, m.host, NOW - HOUR), Tier::M1);

    reader.set_memory_from(Some(NOW - HOUR));
    for (before_held_rows, tier) in [
        (0, Tier::S10),
        (5 * MIN, Tier::S10),
        (5 * MIN + 1, Tier::M1),
    ] {
        let from = NOW - HOUR - before_held_rows;
        assert_eq!(
            auto_tier(&mut reader, m.host, from),
            tier,
            "{before_held_rows}"
        );
    }

    // Ends where the held rows start, so none of them can answer it.
    let before_held_rows = HistoryQuery {
        to_ms: NOW - HOUR,
        ..query(m.host, NOW - HOUR - 5 * MIN)
    };
    assert_eq!(reader.history(&before_held_rows).unwrap().tier, Tier::M1);

    reader.set_memory_from(None);
    assert_eq!(auto_tier(&mut reader, m.host, NOW - HOUR), Tier::M1);
}

/// A CSV export writes stored rows only, so rows held in memory cannot answer it.
#[test]
fn an_export_ignores_the_rows_held_in_memory() {
    let m = Mirror::new("export-memory");
    m.sync(Tier::M1, NOW - 7 * DAY, NOW - MIN);
    m.sync(Tier::S10, NOW - DAY, NOW - 9 * HOUR);
    let mut reader = m.reader();
    reader.set_memory_from(Some(NOW - HOUR));
    let q = query(m.host, NOW - HOUR);
    let export = ExportQuery {
        host: q.host,
        selectors: q.selectors,
        from_ms: q.from_ms,
        to_ms: q.to_ms,
        tier: q.tier,
    };
    let summary = reader.export_csv(&export, &mut Vec::new()).unwrap();
    assert_eq!((summary.tier, summary.rows), (Tier::M1, 1));
}

#[test]
fn fixed_choices_ignore_what_has_synced() {
    let m = Mirror::new("fixed");
    m.sync(Tier::M1, NOW - 7 * DAY, NOW - MIN);
    m.sync(Tier::S10, NOW - DAY, NOW - 9 * HOUR);
    let q = HistoryQuery {
        tier: TierChoice::Fixed(Tier::S10),
        ..query(m.host, NOW - DAY)
    };
    assert_eq!(m.reader().history(&q).unwrap().tier, Tier::S10);
}

/// The same rows that move a mirror to a coarser tier leave a host this store samples alone.
#[test]
fn a_host_without_cursors_never_changes_tier() {
    let dir = temp_dir("local-host");
    let store = open(&dir, "h.sqlite");
    let writer = store.writer();
    let local = host(1);
    writer.upsert_host(local.clone()).unwrap();
    let series = layout(&["cpu.total"]);
    for (tier, ts) in [
        (Tier::S10, NOW - 9 * HOUR),
        (Tier::M1, NOW - 3 * HOUR),
        (Tier::M15, NOW - QUARTER),
    ] {
        writer
            .write_bucket(bucket(local.id, tier, ts, &series, 2.))
            .unwrap();
    }
    writer.flush().unwrap();
    let mut reader = store.reader().unwrap();
    assert_eq!(auto_tier(&mut reader, local.id, NOW - DAY), Tier::S10);
    assert_eq!(auto_tier(&mut reader, local.id, NOW - 7 * DAY), Tier::M1);
}
