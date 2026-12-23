//! Where a byte-bounded sync page (`Reader::read_page`) starts and ends: foreign cursors,
//! the retention floor, and tables that stop at different places.

#![allow(clippy::unwrap_used)]

mod common;

use common::*;
use statglass_schema::{Cursor, Gap, GapReason, HostId, SyncKinds, Tier};
use statglass_store::{CursorPage, CursorRead, PageLimit, Reader, Store};
use uuid::Uuid;

/// A budget that holds a few small items and no large one.
const SMALL_PAGE: PageLimit = PageLimit {
    max_rows: 2000,
    max_bytes: 700,
};

fn page_of(read: CursorRead) -> CursorPage {
    match read {
        CursorRead::Page(page) => page,
        other @ CursorRead::Truncated { .. } => panic!("expected a page, got {other:?}"),
    }
}

/// `(kind, seq)` of every item, in `seq` order.
fn sent(page: &CursorPage) -> Vec<(&'static str, i64)> {
    let mut sent: Vec<_> = page
        .rows
        .iter()
        .map(|r| ("row", r.seq))
        .chain(page.gaps.iter().map(|g| ("gap", g.seq)))
        .chain(page.events.iter().map(|e| ("event", e.seq)))
        .collect();
    sent.sort_by_key(|&(_, seq)| seq);
    sent
}

/// Follows the cursor to the end, returning what each page carried.
fn follow(r: &mut Reader, host: HostId, limit: PageLimit) -> Vec<Vec<(&'static str, i64)>> {
    let mut pages = Vec::new();
    let mut after = None;
    loop {
        let read = r
            .read_page(host, Tier::M1, after, limit, SyncKinds::ALL, None)
            .unwrap();
        let page = page_of(read);
        pages.push(sent(&page));
        if !page.more {
            return pages;
        }
        assert!(pages.len() < 100, "paging does not end");
        after = Some(Cursor {
            epoch: page.epoch,
            seq: page.last_seq,
        });
    }
}

fn store_with_host(name: &str) -> (TempDir, Store, HostId) {
    let dir = temp_dir(name);
    let store = open(&dir, "h.sqlite");
    let record = host(1);
    store.writer().upsert_host(record.clone()).unwrap();
    (dir, store, record.id)
}

/// The event table stops at its first large event while the gap table still has room, so
/// the gaps numbered after that event must wait for it.
#[test]
fn a_table_that_stops_early_holds_back_later_items_of_the_others() {
    let (_dir, store, host) = store_with_host("page-hold-back");
    let w = store.writer();
    let gap = |at: i64| Gap::host(at, Some(at + 1), GapReason::Paused).unwrap();
    w.write_event(host, T0, "small", vec![1]).unwrap();
    w.write_event(host, T0 + 1, "large", vec![1; 5_000])
        .unwrap();
    w.write_gap(host, gap(T0 + 2)).unwrap();
    w.write_gap(host, gap(T0 + 4)).unwrap();
    w.flush().unwrap();

    let pages = follow(&mut store.reader().unwrap(), host, SMALL_PAGE);
    let kinds: Vec<Vec<&str>> = pages
        .iter()
        .map(|page| page.iter().map(|&(kind, _)| kind).collect())
        .collect();
    assert_eq!(kinds, [vec!["event"], vec!["event"], vec!["gap", "gap"]]);
}

/// A large last item fills its page alone and leaves nothing behind.
#[test]
fn a_single_oversized_item_reports_no_more() {
    let (_dir, store, host) = store_with_host("page-last-large");
    let w = store.writer();
    w.write_event(host, T0, "large", vec![1; 5_000]).unwrap();
    w.flush().unwrap();
    let pages = follow(&mut store.reader().unwrap(), host, SMALL_PAGE);
    assert_eq!(pages.len(), 1);
    assert_eq!(pages[0].len(), 1);
}

#[test]
fn a_cursor_from_another_epoch_starts_a_bounded_page_from_the_first_row() {
    let (_dir, store, host) = store_with_host("page-foreign");
    let w = store.writer();
    let series = layout(&["cpu.total"]);
    for i in 0..30 {
        w.write_bucket(bucket(host, Tier::M1, T0 + i * MIN, &series, 1.1))
            .unwrap();
    }
    w.flush().unwrap();
    let mut r = store.reader().unwrap();
    let foreign = Cursor {
        epoch: Uuid::from_u128(77),
        seq: i64::MAX,
    };
    let mut read = |after| {
        let read = r.read_page(host, Tier::M1, after, SMALL_PAGE, SyncKinds::ALL, None);
        page_of(read.unwrap())
    };
    let from_foreign = read(Some(foreign));
    assert_eq!(from_foreign.rows[0].bucket_ts, T0);
    assert!(from_foreign.more);
    assert_eq!(from_foreign, read(None));
}

#[test]
fn a_bounded_page_starts_at_the_retention_floor() {
    let (_dir, store, host) = store_with_host("page-floor");
    let w = store.writer();
    let series = layout(&["cpu.total"]);
    for i in 0..30 {
        let at = T0 + i * MIN;
        w.write_bucket(bucket(host, Tier::M1, at, &series, 1.1))
            .unwrap();
        w.write_event(host, at, "small", vec![1]).unwrap();
    }
    w.flush().unwrap();
    let floor = T0 + 20 * MIN;
    let read = store.reader().unwrap().read_page(
        host,
        Tier::M1,
        None,
        SMALL_PAGE,
        SyncKinds::ALL,
        Some(floor),
    );
    let page = page_of(read.unwrap());
    assert_eq!(page.rows[0].bucket_ts, floor);
    assert_eq!(page.events[0].ts_ms, floor);
    assert!(page.more);
}
