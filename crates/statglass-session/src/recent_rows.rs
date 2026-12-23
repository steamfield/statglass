//! A host's recent-history snapshot (`RecentRows`) as store bucket rows. The mirror keeps
//! them beside its durable rows; a session without a mirror refills its live ring from
//! them directly.
use crate::MirrorError;
use statglass_proto::{WireBucket, WireLayout};
use statglass_schema::{Catalog, HostId, SeriesKey, Tier};
use statglass_store::BucketRow;
use std::collections::HashMap;
use std::ops::RangeInclusive;
use std::sync::Arc;

/// The most rows or layouts one snapshot may carry.
const MAX_SNAPSHOT_ITEMS: usize = 2000;

/// Checked snapshot rows, and how many series the cardinality caps dropped.
pub(crate) struct RecentBuckets {
    pub rows: Vec<BucketRow>,
    pub capped: usize,
}

/// Validates a snapshot and converts its rows. Only S10 snapshots are accepted: they are
/// what the live ring refills from. Every row must name a known layout, carry three stats
/// per series, sit on the 10 s grid and fall within `RECENT_ROWS_MS` before
/// `complete_to_ms` (the open bucket beginning at `complete_to_ms` included).
pub(crate) fn recent_buckets(
    catalog: &Catalog,
    host: HostId,
    tier: Tier,
    complete_to_ms: i64,
    mut layouts: Vec<WireLayout>,
    mut rows: Vec<WireBucket>,
) -> Result<RecentBuckets, MirrorError> {
    if tier != Tier::S10 {
        return Err(MirrorError::InvalidInput(
            "Unsupported or oversized recent-history snapshot",
        ));
    }
    if rows.len() > MAX_SNAPSHOT_ITEMS || layouts.len() > MAX_SNAPSHOT_ITEMS {
        return Err(MirrorError::ResourceLimit(
            "Unsupported or oversized recent-history snapshot",
        ));
    }
    let capped = crate::pages::cap_layouts(catalog, &mut layouts, &mut rows);
    let floor = complete_to_ms.saturating_sub(statglass_engine::RECENT_ROWS_MS);
    let rows = s10_buckets(
        host,
        layouts.into_iter().map(|l| (l.layout_no, l.series)),
        rows.into_iter()
            .map(|r| (r.bucket_ts, r.layout_no, r.stats)),
        floor..=complete_to_ms,
    )?;
    Ok(RecentBuckets { rows, capped })
}

/// 10 s store rows from wire parts: `(layout_no, series)` layouts and `(bucket_ts,
/// layout_no, stats)` rows. Rows of one layout share its series.
///
/// Fails with [`MirrorError::InvalidInput`] when a row names no given layout, does not
/// carry three stats per series, is off the 10 s grid or starts outside `span`.
pub(crate) fn s10_buckets(
    host: HostId,
    layouts: impl Iterator<Item = (u32, Vec<SeriesKey>)>,
    rows: impl Iterator<Item = (i64, u32, Vec<f32>)>,
    span: RangeInclusive<i64>,
) -> Result<Vec<BucketRow>, MirrorError> {
    let mut series_of: HashMap<u32, Arc<[SeriesKey]>> = HashMap::new();
    for (layout_no, series) in layouts {
        series_of.entry(layout_no).or_insert_with(|| series.into());
    }
    rows.map(|(bucket_ts, layout_no, stats)| {
        let series = series_of
            .get(&layout_no)
            .ok_or(MirrorError::InvalidInput("Unknown recent layout"))?;
        if stats.len() != series.len().saturating_mul(3)
            || !span.contains(&bucket_ts)
            || Tier::S10.bucket_start(bucket_ts) != Some(bucket_ts)
        {
            return Err(MirrorError::InvalidInput("Invalid recent row"));
        }
        Ok(BucketRow {
            host,
            tier: Tier::S10,
            bucket_ts,
            series: Arc::clone(series),
            stats,
        })
    })
    .collect()
}
