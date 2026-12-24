#![allow(clippy::unwrap_used)]
//! The public reader rejects corrupt compressed facts instead of inventing readings.
mod common;
use common::*;
use statglass_schema::durable_usage::*;
use statglass_store::{StoreError, usage::*};
use std::{
    io::{Read, Write},
    sync::Arc,
};

fn fixture() -> (TempDir, statglass_store::Store) {
    let dir = temp_dir("usage-codec");
    let store = open(&dir, "h.sqlite");
    let w = store.writer();
    w.upsert_host(host(1)).unwrap();
    let coverage = PerMetric::from_fn(|_| UsageSourceCoverage {
        supported: true,
        measured_ms: 10_000,
        causes: 0,
    });
    let facts = UsageFacts {
        cpu_seconds: 0.125,
        gpu_seconds: 0.375,
        energy_j: 0.0625,
        mem_peak_bytes: 999,
        mem_byte_ms: 1_212_500.0,
        present_ms: 10_000,
        network_rx_bytes: 123,
        network_tx_bytes: 456,
        coverage,
    };
    w.write_usage_bucket(
        host(1).id,
        UsageBucket {
            from_ms: T0,
            to_ms: T0 + 10_000,
            source: coverage,
            apps: vec![UsageAppFacts {
                name: Arc::from("Editor"),
                facts,
            }],
            processes: vec![],
            uncertain_network: vec![],
        },
    )
    .unwrap();
    w.flush().unwrap();
    (dir, store)
}
fn query(store: &statglass_store::Store) -> statglass_store::Result<HistoricalUsageReply> {
    store.reader().unwrap().historical_usage_after(
        &HistoricalUsageRequest {
            host: host(1).id,
            from_ms: T0,
            to_ms: T0 + 10_000,
            by: HistoricalUsageMetric::Cpu,
            app_names: vec![],
        },
        Vec::new,
    )
}
#[test]
fn fractional_integrals_and_nonzero_facts_survive_restart_losslessly() {
    let (dir, store) = fixture();
    store.close().unwrap();
    let store = open(&dir, "h.sqlite");
    let reply = query(&store).unwrap();
    let f = &reply.apps[0].figures;
    assert_eq!(f.cpu_avg_pct, Some(1.25));
    assert_eq!(f.gpu_avg_pct, Some(3.75));
    assert_eq!(f.energy_j, Some(0.0625));
    assert_eq!(f.cpu_power_w, Some(0.00625));
    assert_eq!(f.mem_avg_bytes, Some(121));
    assert_eq!(f.mem_peak_bytes, Some(999));
    assert_eq!(f.network_rx_bytes, Some(123));
    assert_eq!(f.network_tx_bytes, Some(456));
}
/// History on disk outlives the code that wrote it, so a resource's coverage has to stay in
/// the columns it was first written to.
#[test]
fn each_resource_keeps_its_own_stored_coverage_columns() {
    use HistoricalUsageMetric::{Cpu, Energy, Gpu, Memory, Network};
    let (_dir, store) = fixture();
    let covered = |supported, measured_ms, causes| UsageSourceCoverage {
        supported,
        measured_ms,
        causes,
    };
    let coverage = PerMetric::from_fn(|metric| match metric {
        Cpu => covered(true, 1_000, 1),
        Gpu => covered(false, 2_000, 2),
        Memory => covered(true, 3_000, 4),
        Energy => covered(false, 4_000, 8),
        Network => covered(true, 5_000, 16),
    });
    let writer = store.writer();
    writer
        .write_usage_bucket(
            host(1).id,
            UsageBucket {
                from_ms: T0,
                to_ms: T0 + 10_000,
                source: coverage,
                apps: vec![],
                processes: vec![],
                uncertain_network: vec![],
            },
        )
        .unwrap();
    writer.flush().unwrap();

    let blob: Vec<u8> = rusqlite::Connection::open(store.path())
        .unwrap()
        .query_row("SELECT blob FROM usage_coverage", [], |r| r.get(0))
        .unwrap();
    // One frame: its header (2 + 12 bytes), a chunk count and length, then the facts' own
    // version and row count. A single row's columns are its bytes in order.
    let mut row = vec![];
    flate2::read::ZlibDecoder::new(&blob[2 + 12 + 1 + 4 + 5..])
        .read_to_end(&mut row)
        .unwrap();
    assert_eq!(row.len(), 133);
    let measured: Vec<u64> = row[72..112]
        .as_chunks::<8>()
        .0
        .iter()
        .map(|b| u64::from_le_bytes(*b))
        .collect();
    let causes: Vec<u32> = row[112..132]
        .as_chunks::<4>()
        .0
        .iter()
        .map(|b| u32::from_le_bytes(*b))
        .collect();
    assert_eq!(measured, [1_000, 2_000, 3_000, 4_000, 5_000]);
    assert_eq!(causes, [1, 2, 4, 8, 16]);
    assert_eq!(row[132], 0b10101, "CPU, memory and network supported");

    let read: Vec<_> = query(&store)
        .unwrap()
        .range
        .coverage
        .into_iter()
        .map(|c| (c.metric, c.coverage.supported, c.coverage.measured_ms))
        .collect();
    assert_eq!(
        read,
        [
            (Cpu, true, 1_000),
            (Gpu, false, 2_000),
            (Memory, true, 3_000),
            (Energy, false, 4_000),
            (Network, true, 5_000),
        ]
    );
}
#[test]
fn unsupported_truncated_oversized_and_invalid_integral_facts_return_corruption() {
    for defect in ["version", "truncated", "count", "integral"] {
        let (_dir, store) = fixture();
        let db = rusqlite::Connection::open(store.path()).unwrap();
        let mut blob: Vec<u8> = db
            .query_row("SELECT blob FROM usage_app_buckets", [], |r| r.get(0))
            .unwrap();
        if blob.first() == Some(&2) {
            blob = blob[(7 + 12 * usize::from(blob[1]))..].to_vec();
        }
        match defect {
            "version" => blob[0] = 255,
            "truncated" => blob.truncate(blob.len() / 2),
            "count" => blob[1..5].copy_from_slice(&1_000_001_u32.to_le_bytes()),
            _ => {
                let mut raw = vec![];
                flate2::read::ZlibDecoder::new(&blob[5..])
                    .read_to_end(&mut raw)
                    .unwrap();
                raw[8..16].copy_from_slice(&f64::NAN.to_le_bytes());
                let mut e =
                    flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::default());
                e.write_all(&raw).unwrap();
                blob.truncate(5);
                blob.extend(e.finish().unwrap());
            }
        }
        db.execute("UPDATE usage_app_buckets SET blob=?1", [blob])
            .unwrap();
        assert!(
            matches!(query(&store), Err(StoreError::Corrupt(_))),
            "{defect}"
        );
    }
}

#[test]
fn malformed_batch_frame_headers_and_timestamps_return_corruption() {
    for defect in [
        "frame-count",
        "zero-frame-count",
        "frame-time",
        "chunk-count",
        "frame-rows",
    ] {
        let (_dir, store) = fixture();
        let db = rusqlite::Connection::open(store.path()).unwrap();
        let mut blob: Vec<u8> = db
            .query_row("SELECT blob FROM usage_app_buckets", [], |r| r.get(0))
            .unwrap();
        assert_eq!(blob[0], 2);
        match defect {
            "frame-count" => blob[1] = 31,
            "zero-frame-count" => blob = vec![2, 0, 0],
            "frame-time" => blob[2..10].copy_from_slice(&(T0 + 1000).to_le_bytes()),
            "chunk-count" => blob[14] = 0,
            _ => blob[10..14].copy_from_slice(&0_u32.to_le_bytes()),
        }
        db.execute("UPDATE usage_app_buckets SET blob=?1", [blob])
            .unwrap();
        assert!(
            matches!(query(&store), Err(StoreError::Corrupt(_))),
            "{defect}"
        );
    }
}
