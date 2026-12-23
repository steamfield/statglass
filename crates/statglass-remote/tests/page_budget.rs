//! A host's sync replies stay inside the viewer's byte limit, measured with the real
//! encoder (the store estimates sizes and cannot see the wire format).

#![allow(clippy::unwrap_used)]

use std::sync::Arc;

use statglass_engine::{HistoryStore, LiveHub};
use statglass_proto::{Message, RemoteInterest, SyncPage, SyncRequest, encode_message};
use statglass_remote::{HostServer, ServedHost, ServerProvider};
use statglass_schema::{
    Capabilities, Cursor, Gap, GapReason, HostRecord, SeriesKey, SyncKinds, Tier,
};
use statglass_store::{BucketRow, Writer};

#[path = "support/history_seed.rs"]
#[allow(dead_code)] // Only the host record is needed here.
mod history_seed;
use history_seed::host_record;

const T0: i64 = 1_788_220_800_000;
const MIN: i64 = 60_000;
const CAPS: [u32; 4] = [1_024, 4_096, 32 * 1_024, 256 * 1_024];

struct Host(LiveHub);

impl ServedHost for Host {
    fn record(&self) -> HostRecord {
        host_record()
    }
    fn capabilities(&self) -> Capabilities {
        Capabilities::default()
    }
    fn hub(&self) -> &LiveHub {
        &self.0
    }
    fn set_remote_interest(&self, _: u64, _: RemoteInterest) {}
}

/// A server whose history is what `fill` writes.
fn server(fill: impl FnOnce(&Writer)) -> (tempfile::TempDir, HostServer<Host>) {
    let dir = tempfile::tempdir().unwrap();
    let store = Arc::new(HistoryStore::open(dir.path()));
    let writer = store.register_host(&host_record()).unwrap();
    fill(&writer);
    writer.flush().unwrap();
    (
        dir,
        HostServer::new(Arc::new(Host(LiveHub::default())), store),
    )
}

fn wide_layout(tag: usize, series: usize) -> Arc<[SeriesKey]> {
    (0..series)
        .map(|i| {
            SeriesKey::parse(&format!("docker.cpu{{container=layout-{tag}-service-{i}}}")).unwrap()
        })
        .collect()
}

/// Values that need all four bytes of a float, as measured ones do.
fn write_row(w: &Writer, tier: Tier, i: i64, series: &Arc<[SeriesKey]>) {
    w.write_bucket(BucketRow {
        host: host_record().id,
        tier,
        bucket_ts: T0 + i * tier.bucket_ms().unwrap(),
        series: Arc::clone(series),
        stats: (0..series.len() * 3).map(|n| n as f32 + 0.1).collect(),
    })
    .unwrap();
}

/// Pages `tier` to the end under `cap`, checking every reply against it. Returns the
/// encoded size of each page and how many items came in all.
fn sync_all(server: &HostServer<Host>, tier: Tier, cap: u32) -> (Vec<usize>, usize) {
    let (mut sizes, mut total, mut after) = (Vec::new(), 0, None);
    loop {
        let request = SyncRequest {
            tier,
            after,
            max_rows: 2_000,
            from_ms: None,
            max_bytes: Some(cap),
        };
        let reply = server.sync(&request, SyncKinds::ALL).unwrap();
        let size = encode_message(&reply).unwrap().len();
        let Message::SyncPage(page) = reply else {
            panic!("expected a page, got {reply:?}");
        };
        let items = count(&page);
        assert!(items > 0, "a page must advance");
        assert!(
            size <= cap as usize || items == 1,
            "{size} bytes for {items} items under a cap of {cap}"
        );
        sizes.push(size);
        total += items;
        if !page.more {
            return (sizes, total);
        }
        after = Some(Cursor {
            epoch: page.epoch,
            seq: page.last_seq,
        });
    }
}

fn count(page: &SyncPage) -> usize {
    page.rows.len() + page.gaps.len() + page.events.len()
}

#[test]
fn pages_of_rows_fill_the_cap_without_passing_it() {
    let layout = wide_layout(0, 60);
    let (_dir, server) = server(|w| {
        for i in 0..600 {
            write_row(w, Tier::S10, i, &layout);
        }
    });
    for cap in CAPS {
        let (sizes, total) = sync_all(&server, Tier::S10, cap);
        assert_eq!(total, 600, "cap {cap}");
        // An estimate far above the real size would waste a round trip per page.
        if cap >= 32 * 1_024 {
            for size in &sizes[..sizes.len() - 1] {
                assert!(size * 2 > cap as usize, "{size} bytes under a cap of {cap}");
            }
        }
    }
}

/// Containers coming and going change the layout every few rows, and each layout is
/// larger than a row.
#[test]
fn pages_with_a_new_layout_per_row_stay_inside_the_cap() {
    let (_dir, server) = server(|w| {
        for i in 0..60 {
            write_row(w, Tier::S10, i, &wide_layout(i as usize, 40));
        }
    });
    for cap in CAPS {
        assert_eq!(sync_all(&server, Tier::S10, cap).1, 60, "cap {cap}");
    }
}

#[test]
fn pages_of_gaps_and_events_stay_inside_the_cap() {
    let host = host_record().id;
    let (_dir, server) = server(|w| {
        for i in 0..400 {
            let at = T0 + i * MIN;
            let gap = Gap::host(at, Some(at + 30_000), GapReason::Stalled).unwrap();
            w.write_gap(host, gap).unwrap();
            // 0xff is two bytes as an integer: a payload must travel, and be counted, as
            // one byte string.
            w.write_event(host, at, "alert", vec![0xff; (i as usize % 7) * 300])
                .unwrap();
        }
    });
    for cap in CAPS {
        assert_eq!(sync_all(&server, Tier::M1, cap).1, 800, "cap {cap}");
    }
}

/// One row no page can carry is an error the viewer can show, not an oversized reply.
#[test]
fn a_row_no_page_can_carry_is_refused() {
    let layout = wide_layout(0, 9_000);
    let (_dir, server) = server(|w| write_row(w, Tier::S10, 0, &layout));
    let request = SyncRequest {
        tier: Tier::S10,
        after: None,
        max_rows: 2_000,
        from_ms: None,
        max_bytes: Some(256 * 1_024),
    };
    assert_eq!(
        server.sync(&request, SyncKinds::ALL),
        Err("A history row exceeds the maximum page size".into())
    );
}
