//! The in-memory head: 10 s rows shown while the durable 10 s tier is hours behind.
use super::*;
use statglass_store::{HistoryQuery, TierChoice};

const S10: i64 = 10_000;
const MIN: i64 = 60_000;
const HOUR: i64 = 60 * MIN;
/// The newest row of the durable 10 s tier in [`hours_behind`].
const DURABLE_TO: i64 = TS - 9 * HOUR;

/// A 10 s row with `avg` as its average.
fn row_at(bucket_ts: i64, avg: f32) -> WireBucket {
    WireBucket {
        bucket_ts,
        stats: vec![0., 100., avg],
        ..row()
    }
}

/// Rows for every bucket starting in `[from, to)`.
fn rows(from: i64, to: i64, avg: f32) -> Vec<WireBucket> {
    (from..to)
        .step_by(10_000)
        .map(|ts| row_at(ts, avg))
        .collect()
}

fn s10_page(epoch: Uuid, rows: Vec<WireBucket>, more: bool) -> SyncPage {
    SyncPage {
        rows,
        more,
        ..page(epoch)
    }
}

/// A mirror whose minutes are current and whose 10 s tier stops nine hours before `TS`.
struct Behind {
    dir: tempfile::TempDir,
    mirror: Mirror,
    epoch: Uuid,
}

fn hours_behind() -> Behind {
    let dir = tempfile::tempdir().unwrap();
    let mirror = mirror(dir.path(), 2);
    let epoch = Uuid::from_u128(9);
    mirror.cursor(Tier::S10, epoch, SyncKinds::ALL).unwrap();
    let minutes = SyncPage {
        tier: Tier::M1,
        ..s10_page(
            epoch,
            vec![row_at(TS - 24 * HOUR, 60.), row_at(TS - MIN, 60.)],
            false,
        )
    };
    mirror.ingest(minutes, SyncKinds::ALL).unwrap();
    let tens = s10_page(epoch, vec![row_at(DURABLE_TO, 10.)], true);
    mirror.ingest(tens, SyncKinds::ALL).unwrap();
    Behind { dir, mirror, epoch }
}

impl Behind {
    /// Holds a full head: the hour before `TS`, in two pages.
    fn with_head(self) -> Self {
        let half = TS - HOUR / 2;
        self.head(rows(TS - HOUR, half, 20.), true, true).unwrap();
        self.head(rows(half, TS, 20.), false, false).unwrap();
        self
    }

    fn head(&self, rows: Vec<WireBucket>, first: bool, more: bool) -> Result<(), MirrorError> {
        self.mirror.head(s10_page(self.epoch, rows, more), first)
    }

    fn snapshot(&self, from: i64, to: i64, avg: f32) {
        self.mirror
            .recent(
                self.epoch,
                Tier::S10,
                to,
                vec![layout()],
                rows(from, to, avg),
            )
            .unwrap();
    }

    fn sync_s10(&self, rows: Vec<WireBucket>) {
        self.mirror
            .ingest(s10_page(self.epoch, rows, true), SyncKinds::ALL)
            .unwrap();
    }

    /// What a chart of `[from, to)` shows: its tier and points.
    fn chart(&self, from: i64, to: i64) -> (Tier, Vec<(i64, f32)>) {
        chart(&self.mirror, from, to)
    }

    fn held(&self) -> Vec<i64> {
        held(&self.mirror)
    }
}

fn chart(mirror: &Mirror, from_ms: i64, to_ms: i64) -> (Tier, Vec<(i64, f32)>) {
    let query = HistoryQuery {
        host: mirror.host,
        selectors: vec![statglass_schema::SeriesSelector {
            metric: keys()[0].metric.clone(),
            labels: Default::default(),
        }],
        from_ms,
        to_ms,
        tier: TierChoice::Auto,
        max_points: 10_000,
    };
    let read = mirror
        .history
        .history_through_now(&query, || mirror.recent_rows(from_ms, to_ms))
        .unwrap();
    let points = read
        .series
        .first()
        .map(|s| s.points.iter().map(|p| (p.t, p.avg)).collect())
        .unwrap_or_default();
    (read.tier, points)
}

/// Bucket starts of every row held in memory.
fn held(mirror: &Mirror) -> Vec<i64> {
    let mut held: Vec<i64> = mirror
        .recent_rows(i64::MIN + HOUR, i64::MAX)
        .iter()
        .map(|r| r.bucket_ts)
        .collect();
    held.sort_unstable();
    held
}

fn buckets(from: i64, to: i64) -> Vec<i64> {
    (from..to).step_by(10_000).collect()
}

#[test]
fn the_last_hour_comes_from_the_head_while_the_durable_tier_is_hours_behind() {
    let m = hours_behind().with_head();
    let (tier, points) = m.chart(TS - HOUR, TS);
    assert_eq!(tier, Tier::S10);
    let expected: Vec<_> = buckets(TS - HOUR, TS)
        .into_iter()
        .map(|t| (t, 20.))
        .collect();
    assert_eq!(points, expected);
    assert_eq!(
        m.chart(TS - 24 * HOUR, TS).0,
        Tier::M1,
        "a day starts before the head"
    );
}

#[test]
fn the_last_hour_comes_from_minutes_without_a_head() {
    let m = hours_behind().with_head();
    m.mirror.history.close();
    let restarted = mirror(m.dir.path(), 2);
    assert_eq!(
        chart(&restarted, TS - HOUR, TS),
        (Tier::M1, vec![(TS - MIN, 60.)])
    );
}

#[test]
fn a_replacement_mirror_on_the_same_store_does_not_inherit_the_head() {
    let m = hours_behind().with_head();
    let replacement = Mirror::new(m.mirror.store(), m.mirror.host, 100);
    assert_eq!(chart(&replacement, TS - HOUR, TS).0, Tier::M1);
}

#[test]
fn a_head_still_arriving_does_not_answer_yet() {
    let m = hours_behind();
    m.head(rows(TS - HOUR, TS - HOUR / 2, 20.), true, true)
        .unwrap();
    assert_eq!(m.chart(TS - HOUR, TS).0, Tier::M1);
}

#[test]
fn the_first_page_of_a_new_head_drops_the_old_one() {
    let m = hours_behind().with_head();
    m.head(rows(TS + HOUR, TS + HOUR + MIN, 30.), true, false)
        .unwrap();
    assert_eq!(m.held(), buckets(TS + HOUR, TS + HOUR + MIN));
}

#[test]
fn the_snapshot_wins_over_the_head_and_continues_it() {
    let m = hours_behind().with_head();
    m.snapshot(TS - MIN, TS + 4 * MIN, 30.);
    let (tier, points) = m.chart(TS - HOUR, TS + 4 * MIN);
    assert_eq!(tier, Tier::S10);
    let expected: Vec<_> = buckets(TS - HOUR, TS + 4 * MIN)
        .into_iter()
        .map(|t| (t, if t < TS - MIN { 20. } else { 30. }))
        .collect();
    assert_eq!(points, expected);
}

/// Each snapshot holds five minutes, so a sync longer than that would otherwise open a hole
/// between the head and the snapshot.
#[test]
fn a_long_sync_keeps_the_rows_that_leave_the_snapshot() {
    let m = hours_behind().with_head();
    for minute in (0..=60).step_by(4) {
        let now = TS + minute * MIN;
        m.snapshot(now - 5 * MIN, now, 30.);
    }
    let now = TS + HOUR;
    assert_eq!(
        m.chart(now - HOUR, now),
        (
            Tier::S10,
            buckets(TS, now).into_iter().map(|t| (t, 30.)).collect()
        )
    );
    let held = m.held().len();
    assert!(held <= 400, "an hour and the snapshot, not {held} rows");
}

#[test]
fn rows_never_received_between_head_and_snapshot_end_the_ten_second_answer() {
    let m = hours_behind().with_head();
    let now = TS + 20 * MIN;
    m.snapshot(now - 5 * MIN, now, 30.);
    assert_eq!(m.chart(now - HOUR, now).0, Tier::M1, "15 minutes missing");
    assert_eq!(
        m.chart(now - 5 * MIN, now).0,
        Tier::S10,
        "the snapshot alone"
    );
}

#[test]
fn a_head_never_holds_more_than_its_limit() {
    let m = hours_behind();
    let second = WireLayout {
        layout_no: 1,
        series: vec![statglass_schema::SeriesKey::parse("mem.used").unwrap()],
    };
    let mut both = rows(TS - HOUR, TS, 20.);
    both.extend(
        both.clone()
            .into_iter()
            .map(|r| WireBucket { layout_no: 1, ..r }),
    );
    let page = SyncPage {
        layouts: vec![layout(), second],
        ..s10_page(m.epoch, both, false)
    };
    m.mirror.head(page, true).unwrap();
    let kept_from = TS - 200 * S10;
    assert_eq!(m.held().len(), 400);
    assert_eq!(m.held().first(), Some(&kept_from), "the newest are kept");
    assert_eq!(m.chart(kept_from, TS).0, Tier::S10);
    let allowed_lead = 5 * MIN;
    assert_eq!(m.chart(kept_from - allowed_lead - S10, TS).0, Tier::M1);
}

#[test]
fn durable_rows_take_over_from_the_head() {
    let m = hours_behind().with_head();
    let half = TS - HOUR / 2;
    m.sync_s10(rows(TS - HOUR, half, 20.));
    assert_eq!(m.held(), buckets(half, TS), "committed rows left the head");
    assert_eq!(
        m.chart(TS - HOUR, TS),
        (
            Tier::S10,
            buckets(TS - HOUR, TS)
                .into_iter()
                .map(|t| (t, 20.))
                .collect()
        ),
        "half stored, half in memory"
    );
    m.sync_s10(rows(half, TS, 20.));
    assert_eq!(m.held(), Vec::<i64>::new());
}

/// The durable tier can pass the head without repeating each of its rows.
#[test]
fn the_head_clears_once_the_durable_tier_passes_its_newest_row() {
    let m = hours_behind().with_head();
    m.sync_s10(vec![row_at(TS, 20.)]);
    assert_eq!(m.held(), Vec::<i64>::new());
}

#[test]
fn a_head_the_durable_tier_already_covers_is_not_kept() {
    let m = hours_behind();
    m.sync_s10(vec![row_at(TS, 20.)]);
    m.head(rows(TS - HOUR, TS, 20.), true, false).unwrap();
    assert_eq!(m.held(), Vec::<i64>::new());
}

#[test]
fn the_head_never_moves_the_watermark_or_the_cursor() {
    let m = hours_behind();
    let cursor = m.mirror.cursor(Tier::S10, m.epoch, SyncKinds::ALL).unwrap();
    let m = m.with_head();
    let watermark = m.mirror.sync_watermark().unwrap();
    assert_eq!(watermark.s10_ms, Some(DURABLE_TO + S10));
    assert_eq!(m.mirror.recent_watermark().unwrap(), Some(DURABLE_TO + S10));
    assert_eq!(
        m.mirror.cursor(Tier::S10, m.epoch, SyncKinds::ALL).unwrap(),
        cursor
    );
    assert_eq!(m.held().len(), 360, "the same epoch keeps the head");
}

#[test]
fn an_epoch_change_drops_the_head() {
    let m = hours_behind().with_head();
    m.mirror
        .cursor(Tier::S10, Uuid::from_u128(10), SyncKinds::ALL)
        .unwrap();
    assert_eq!(m.held(), Vec::<i64>::new());
    assert_eq!(m.chart(TS - HOUR, TS).0, Tier::M1);
}

#[test]
fn pruning_drops_a_head_older_than_the_tier_keeps() {
    let m = hours_behind().with_head();
    m.mirror.prune(TS + 23 * HOUR).unwrap();
    assert_eq!(m.held().len(), 360, "still inside a day");
    m.mirror.prune(TS + 25 * HOUR).unwrap();
    assert_eq!(m.held(), Vec::<i64>::new());
}

#[test]
fn the_live_ring_refills_from_the_head() {
    let m = hours_behind().with_head();
    let ring = m.mirror.ring_history(TS).unwrap();
    assert_eq!(ring.bucket_ms, 10_000);
    assert_eq!(ring.series[0].points.len(), 360);
}

/// Each bad page would start a new head; the one already held stays as it was.
#[test]
fn a_rejected_head_page_changes_nothing() {
    let m = hours_behind().with_head();
    let before = m.chart(TS - HOUR, TS);
    let good = || s10_page(m.epoch, vec![row_at(TS, 50.)], false);
    let mut bad: Vec<(&str, SyncPage)> = Vec::new();
    bad.push((
        "wrong epoch",
        SyncPage {
            epoch: Uuid::from_u128(10),
            ..good()
        },
    ));
    bad.push((
        "wrong tier",
        SyncPage {
            tier: Tier::M1,
            ..good()
        },
    ));
    bad.push((
        "unknown layout",
        SyncPage {
            layouts: vec![],
            ..good()
        },
    ));
    let mut short = good();
    short.rows[0].stats.pop();
    bad.push(("missing stat", short));
    let mut off_grid = good();
    off_grid.rows[0].bucket_ts += 1;
    bad.push(("off the grid", off_grid));
    let mut too_long = good();
    too_long.rows.push(row_at(TS - HOUR - S10, 50.));
    bad.push(("over an hour", too_long));
    let mut oversized = good();
    oversized.rows = vec![row_at(TS, 50.); 2001];
    bad.push(("too many rows", oversized));

    for (case, page) in bad {
        let error = m.mirror.head(page, true).unwrap_err();
        match case {
            "wrong epoch" => assert!(matches!(error, MirrorError::EpochChanged { .. })),
            "too many rows" => assert!(matches!(error, MirrorError::ResourceLimit(_))),
            _ => assert!(matches!(error, MirrorError::InvalidInput(_)), "{case}"),
        }
        assert_eq!(m.chart(TS - HOUR, TS), before, "{case}");
        assert_eq!(m.held().len(), 360, "{case}");
    }
}

#[test]
fn head_rows_keep_the_series_caps() {
    let m = hours_behind();
    let (layout, row) = over_cap_layout();
    let page = SyncPage {
        layouts: vec![layout.clone()],
        ..s10_page(m.epoch, vec![row], false)
    };
    m.mirror.head(page, true).unwrap();
    let held = m.mirror.recent_rows(TS, TS + S10);
    assert_eq!(held[0].series.as_ref(), &layout.series[..33]);
    assert_eq!(held[0].stats.len(), 33 * 3);
}

/// Everything a chart cannot show yet is marked, and nothing else.
#[test]
fn the_stretch_between_the_durable_rows_and_the_head_is_unsynced() {
    let host = hours_behind();
    let through = DURABLE_TO + S10;
    let spans = |tier| host.mirror.unsynced(tier, TS, false).unwrap();
    assert_eq!(spans(Tier::S10), [(through, TS)], "nothing in memory");
    assert_eq!(spans(Tier::M1), [], "the minutes are current");

    host.head(rows(TS - HOUR, TS, 20.), true, false).unwrap();
    assert_eq!(spans(Tier::S10), [(through, TS - HOUR)]);

    let halfway = TS - 5 * HOUR;
    host.sync_s10(rows(through, halfway, 30.));
    assert_eq!(spans(Tier::S10), [(halfway, TS - HOUR)]);
    host.sync_s10(rows(halfway, TS - HOUR, 30.));
    assert_eq!(spans(Tier::S10), [], "the durable rows reached the head");
}

/// The head holds 10 s rows, which a read of the minutes never shows.
#[test]
fn a_head_does_not_cover_minutes_that_have_not_arrived() {
    let host = hours_behind();
    let later = TS + 5 * HOUR;
    host.head(rows(later - HOUR, later, 20.), true, false)
        .unwrap();
    for tier in [Tier::M1, Tier::M15] {
        assert_eq!(
            host.mirror.unsynced(tier, later, false).unwrap(),
            [(TS, later)]
        );
    }
}

#[test]
fn a_host_out_of_reach_is_unsynced_from_its_last_row_on() {
    let host = hours_behind();
    host.head(rows(TS - HOUR, TS, 20.), true, false).unwrap();
    let hole = (DURABLE_TO + S10, TS - HOUR);
    let at = |tier, minutes| {
        let now = TS + minutes * MIN;
        host.mirror.unsynced(tier, now, false).unwrap()
    };
    // Rows committed every 5 minutes, copied every 5 on battery, and an open minute.
    assert_eq!(at(Tier::S10, 11), [hole], "a current mirror's lag");
    assert_eq!(at(Tier::M1, 11), [], "a current mirror's lag");
    let away = (TS, TS + 13 * MIN);
    assert_eq!(at(Tier::S10, 13), [hole, away]);
    assert_eq!(at(Tier::M1, 13), [away]);
}

/// Hosts write 15-minute rows only for minutes about to be dropped, so that tier always
/// ends about a week ago while the minutes carry on.
#[test]
fn a_fifteen_minute_read_counts_the_minutes_that_continue_it() {
    let host = hours_behind();
    let week_ago = TS - 7 * 24 * HOUR;
    let quarters = SyncPage {
        tier: Tier::M15,
        ..s10_page(
            host.epoch,
            vec![row_at(week_ago - week_ago.rem_euclid(15 * MIN), 5.)],
            false,
        )
    };
    host.mirror.ingest(quarters, SyncKinds::ALL).unwrap();
    assert_eq!(host.mirror.unsynced(Tier::M15, TS, false).unwrap(), []);
}

#[test]
fn a_mirror_without_rows_does_not_guess_how_far_back_history_goes() {
    let dir = tempfile::tempdir().unwrap();
    let empty = mirror(dir.path(), 2);
    assert_eq!(empty.unsynced(Tier::M1, TS, false).unwrap(), []);
}

/// The first minutes with a new host: its charts wait for history, they have no gap.
#[test]
fn a_mirror_without_rows_is_unsynced_up_to_its_head_while_a_round_copies_them() {
    let epoch = Uuid::from_u128(9);
    let dir = tempfile::tempdir().unwrap();
    let empty = mirror(dir.path(), 2);
    empty.cursor(Tier::S10, epoch, SyncKinds::ALL).unwrap();
    let unsynced = |tier| empty.unsynced(tier, TS, true).unwrap();
    assert_eq!(unsynced(Tier::S10), [(0, TS)]);
    empty
        .head(s10_page(epoch, rows(TS - HOUR, TS, 20.), false), true)
        .unwrap();
    assert_eq!(unsynced(Tier::S10), [(0, TS - HOUR)]);
    assert_eq!(unsynced(Tier::M1), [(0, TS)]);
}

/// The newest hour arrives oldest page first, between the durable rows and the last
/// minutes the host sent on connecting. Its last hole is shorter than ordinary lag.
#[test]
fn the_last_hole_in_the_newest_hour_is_unsynced_until_its_page_lands() {
    let host = hours_behind();
    host.head(rows(TS - HOUR, TS - 12 * MIN, 20.), true, false)
        .unwrap();
    host.head(rows(TS - 5 * MIN, TS, 20.), false, false)
        .unwrap();
    let older = (DURABLE_TO + S10, TS - HOUR);
    let hole = (TS - 12 * MIN, TS - 5 * MIN);
    let spans = |copying| host.mirror.unsynced(Tier::S10, TS, copying).unwrap();
    assert_eq!(spans(true), [older, hole]);
    assert_eq!(spans(false), [older], "nothing is on its way");

    host.head(rows(TS - 12 * MIN, TS - 5 * MIN, 20.), false, false)
        .unwrap();
    assert_eq!(spans(true), [older]);
}
