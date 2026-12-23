//! Sync pages bounded by size (`Reader::read_page`): what a viewer receives must not
//! depend on how small its pages are.

#![allow(clippy::unwrap_used)]

mod common;

use common::*;
use statglass_schema::{Cursor, Gap, GapReason, HostId, SyncKinds, Tier};
use statglass_store::{CursorPage, CursorRead, PageLimit, Reader, Store};

/// Everything a page carries, in the order the sender numbered it. A row names its series
/// rather than the page-local layout number, so pages of different sizes compare equal.
#[derive(Clone, Debug, PartialEq)]
enum Item {
    Row(i64, i64, Vec<String>, Vec<f32>),
    Gap(i64, Gap),
    Event(i64, i64, Vec<u8>),
}

impl Item {
    fn seq(&self) -> i64 {
        match self {
            Item::Row(seq, ..) | Item::Gap(seq, _) | Item::Event(seq, ..) => *seq,
        }
    }
}

fn items(page: &CursorPage) -> Vec<Item> {
    let mut items: Vec<Item> = page
        .rows
        .iter()
        .map(|r| {
            let layout = page
                .layouts
                .iter()
                .find(|l| l.layout_no == r.layout_no)
                .expect("a page carries every layout its rows use");
            let series = layout.series.iter().map(ToString::to_string).collect();
            Item::Row(r.seq, r.bucket_ts, series, r.stats.clone())
        })
        .chain(page.gaps.iter().map(|g| Item::Gap(g.seq, g.gap)))
        .chain(
            page.events
                .iter()
                .map(|e| Item::Event(e.seq, e.ts_ms, e.payload.clone())),
        )
        .collect();
    items.sort_by_key(Item::seq);
    items
}

/// Minutes under two layouts with a gap and an event between every few of them, so any
/// cut lands beside a different kind of item.
fn mixed_history(name: &str) -> (TempDir, Store, HostId) {
    let dir = temp_dir(name);
    let store = open(&dir, "h.sqlite");
    let h = host(1);
    let w = store.writer();
    w.upsert_host(h.clone()).unwrap();
    let layouts = [
        layout(&["cpu.total", "mem.used"]),
        layout(&["cpu.total", "disk.used{vol=/}", "net.rx", "net.tx"]),
    ];
    for i in 0..24_i64 {
        let ts = T0 + i * MIN;
        let series = &layouts[usize::from(i % 5 == 0)];
        w.write_bucket(bucket(h.id, Tier::M1, ts, series, i as f32 + 0.1))
            .unwrap();
        if i % 3 == 0 {
            let gap = Gap::host(ts, Some(ts + 1_000 + i), GapReason::Sleep).unwrap();
            w.write_gap(h.id, gap).unwrap();
        }
        if i % 4 == 0 {
            let payload = vec![0x5a; 40 * i as usize];
            w.write_event(h.id, ts, "fans_ramped", payload).unwrap();
        }
    }
    w.flush().unwrap();
    (dir, store, h.id)
}

fn read(r: &mut Reader, host: HostId, after: Option<Cursor>, limit: PageLimit) -> CursorPage {
    match r
        .read_page(host, Tier::M1, after, limit, SyncKinds::ALL, None)
        .unwrap()
    {
        CursorRead::Page(page) => page,
        other @ CursorRead::Truncated { .. } => panic!("expected a page, got {other:?}"),
    }
}

const UNBOUNDED: PageLimit = PageLimit {
    max_rows: 2000,
    max_bytes: usize::MAX,
};

/// Pages from the start until `more` is false.
fn page_through(r: &mut Reader, host: HostId, limit: PageLimit) -> Vec<CursorPage> {
    let mut pages: Vec<CursorPage> = Vec::new();
    loop {
        let after = pages.last().map(|p| Cursor {
            epoch: p.epoch,
            seq: p.last_seq,
        });
        let page = read(r, host, after, limit);
        assert!(!items(&page).is_empty(), "{limit:?}: a page must advance");
        assert_eq!(
            page.last_seq,
            items(&page).last().unwrap().seq(),
            "{limit:?}: the cursor is the last item sent"
        );
        let more = page.more;
        pages.push(page);
        if !more {
            return pages;
        }
        assert!(pages.len() < 200, "{limit:?}: paging does not end");
    }
}

#[test]
fn every_page_size_delivers_the_same_history_in_order() {
    let (_dir, store, host) = mixed_history("page-sizes");
    let mut r = store.reader().unwrap();
    let whole = read(&mut r, host, None, UNBOUNDED);
    let expected = items(&whole);
    assert_eq!(expected.len(), 24 + 8 + 6);
    assert!(!whole.more);

    for limit in [
        PageLimit {
            max_bytes: 0,
            ..UNBOUNDED
        },
        PageLimit {
            max_bytes: 300,
            ..UNBOUNDED
        },
        PageLimit {
            max_bytes: 1_000,
            ..UNBOUNDED
        },
        PageLimit {
            max_bytes: 3_000,
            ..UNBOUNDED
        },
        PageLimit {
            max_rows: 0,
            ..UNBOUNDED
        },
        PageLimit {
            max_rows: 7,
            ..UNBOUNDED
        },
        PageLimit {
            max_rows: 38,
            ..UNBOUNDED
        },
        PageLimit {
            max_rows: 5,
            max_bytes: 600,
        },
    ] {
        let pages = page_through(&mut r, host, limit);
        let got: Vec<Item> = pages.iter().flat_map(items).collect();
        assert_eq!(got, expected, "{limit:?}");
    }
}

/// The first item goes out whatever it costs, alone: otherwise a viewer asking for small
/// pages would never get past a large one.
#[test]
fn an_item_over_the_budget_is_sent_alone() {
    let (_dir, store, host) = mixed_history("page-over");
    let mut r = store.reader().unwrap();
    let limit = PageLimit {
        max_bytes: 1,
        ..UNBOUNDED
    };
    let pages = page_through(&mut r, host, limit);
    assert_eq!(pages.len(), 38);
    assert!(pages.iter().all(|p| items(p).len() == 1));
}

/// A smaller budget must return less: the whole point of the bound.
#[test]
fn a_smaller_budget_returns_fewer_items() {
    let (_dir, store, host) = mixed_history("page-smaller");
    let mut r = store.reader().unwrap();
    let count = |r: &mut Reader, max_bytes| {
        items(&read(
            r,
            host,
            None,
            PageLimit {
                max_bytes,
                ..UNBOUNDED
            },
        ))
        .len()
    };
    let (small, large) = (count(&mut r, 600), count(&mut r, 2_400));
    assert!(small < large && large < 38, "{small} then {large} of 38");
}

/// Asking past the end is an empty page that keeps the cursor where it was.
#[test]
fn a_page_past_the_end_is_empty_and_keeps_the_cursor() {
    let (_dir, store, host) = mixed_history("page-end");
    let mut r = store.reader().unwrap();
    let whole = read(&mut r, host, None, UNBOUNDED);
    let end = Cursor {
        epoch: whole.epoch,
        seq: whole.last_seq,
    };
    let page = read(
        &mut r,
        host,
        Some(end),
        PageLimit {
            max_bytes: 0,
            ..UNBOUNDED
        },
    );
    assert_eq!(items(&page), []);
    assert_eq!((page.last_seq, page.more), (end.seq, false));
}
