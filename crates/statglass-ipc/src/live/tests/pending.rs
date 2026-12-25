//! Catch-up plans are stream facts, including a first catch-up deferred until show.
use super::*;

fn plans(msgs: &[LiveMsg]) -> Vec<(u32, Option<i64>)> {
    msgs.iter()
        .filter_map(|m| match m {
            LiveMsg::BackfillPlan {
                recent_rows,
                earlier_start_ms,
            } => Some((*recent_rows, *earlier_start_ms)),
            _ => None,
        })
        .collect()
}

fn seeded(rows: i64) -> (Arc<FakeFeed>, Arc<FrameLayout>) {
    let feed = FakeFeed::new();
    let l = layout(1, 1);
    for i in 1..=rows {
        feed.tick(&l, i * 1000, 1.0);
    }
    (feed, l)
}

fn plan_precedes_rows(msgs: &[LiveMsg]) {
    let plan = msgs
        .iter()
        .position(|m| matches!(m, LiveMsg::BackfillPlan { .. }))
        .unwrap();
    let rows = msgs
        .iter()
        .position(|m| matches!(m, LiveMsg::Backfill { .. }))
        .unwrap();
    assert!(plan < rows);
}

#[tokio::test(start_paused = true)]
async fn fresh_catch_up_announces_recent_rows_and_the_oldest_earlier_chunk() {
    let (feed, _) = seeded(1500);
    let reg = registry(&["main"]);
    let (s, rx, _) = sink();
    reg.subscribe("main", feed, s, req(3_600_000)).unwrap();
    let mut msgs = drain_raw(&rx).await;
    plan_precedes_rows(&msgs);
    tokio::time::advance(EARLIER_AFTER).await;
    msgs.extend(drain_raw(&rx).await);
    let recent = msgs
        .iter()
        .filter_map(|m| match m {
            LiveMsg::Backfill { rows, .. } => Some(rows.len() as u32),
            _ => None,
        })
        .sum();
    let first = msgs
        .iter()
        .filter_map(|m| match m {
            LiveMsg::BackfillEarlier { start_ms, .. } => Some(*start_ms),
            _ => None,
        })
        .min();
    assert_eq!(plans(&msgs), [(recent, first)]);
    assert_eq!(first, Some(1000));
}

#[tokio::test(start_paused = true)]
async fn short_catch_up_has_no_earlier_history() {
    let (feed, _) = seeded(60);
    let reg = registry(&["main"]);
    let (s, rx, _) = sink();
    reg.subscribe("main", feed, s, req(3_600_000)).unwrap();
    let msgs = drain_raw(&rx).await;
    assert_eq!(plans(&msgs), [(60, None)]);
    plan_precedes_rows(&msgs);
}

#[tokio::test(start_paused = true)]
async fn hidden_first_subscribe_waits_for_show_to_plan_and_backfill() {
    let (feed, _) = seeded(300);
    let reg = registry(&[]);
    let (s, rx, _) = sink();
    let info = reg.subscribe("main", feed, s, req(3_600_000)).unwrap();
    assert_eq!(info.backfill_rows, 0);
    let hidden = drain_raw(&rx).await;
    assert!(plans(&hidden).is_empty());
    assert!(!hidden.iter().any(|m| matches!(m, LiveMsg::Backfill { .. })));
    reg.window_visible("main", true);
    let shown = drain_raw(&rx).await;
    assert_eq!(plans(&shown), [(121, Some(1000))]);
    plan_precedes_rows(&shown);
}

#[tokio::test(start_paused = true)]
async fn hiding_sends_the_promised_earlier_chunks_at_once() {
    let (feed, l) = seeded(1500);
    let reg = registry(&["main"]);
    let (s, rx, _) = sink();
    let info = reg
        .subscribe("main", feed.clone(), s, req(3_600_000))
        .unwrap();
    assert!(info.earlier_rows > 0);
    let before = drain_raw(&rx).await;
    assert!(
        !before
            .iter()
            .any(|m| matches!(m, LiveMsg::BackfillEarlier { .. }))
    );
    // Hidden before `EARLIER_AFTER` has passed.
    reg.window_visible("main", false);
    let hidden = drain_raw(&rx).await;
    let rows: usize = hidden
        .iter()
        .filter_map(|m| match m {
            LiveMsg::BackfillEarlier { rows, .. } => Some(rows.len()),
            _ => None,
        })
        .sum();
    assert_eq!(rows, info.earlier_rows as usize);
    let mut floor = before
        .iter()
        .find_map(|m| match m {
            LiveMsg::Backfill { start_ms, .. } => Some(*start_ms),
            _ => None,
        })
        .unwrap();
    for message in &hidden {
        match message {
            LiveMsg::BackfillEarlier { start_ms, .. } => {
                assert!(*start_ms < floor);
                floor = *start_ms;
            }
            LiveMsg::Frame { .. } | LiveMsg::Backfill { .. } => panic!("rows sent on hide"),
            _ => {}
        }
    }
    feed.tick(&l, 1_501_000, 2.0);
    reg.window_visible("main", true);
    let shown = drain_raw(&rx).await;
    assert!(shown.iter().any(|m| matches!(m, LiveMsg::Backfill { .. })));
    for message in shown {
        match message {
            LiveMsg::BackfillPlan { .. } | LiveMsg::BackfillEarlier { .. } => {
                panic!("history restarted on show")
            }
            LiveMsg::Backfill { start_ms, .. } => assert!(start_ms > 1_500_000),
            _ => {}
        }
    }
}

#[tokio::test(start_paused = true)]
async fn plain_resume_does_not_plan_again() {
    let (feed, l) = seeded(60);
    let reg = registry(&["main"]);
    let (s, rx, _) = sink();
    reg.subscribe("main", feed.clone(), s, req(3_600_000))
        .unwrap();
    drain_raw(&rx).await;
    reg.window_visible("main", false);
    settle().await;
    feed.tick(&l, 61_000, 1.0);
    reg.window_visible("main", true);
    let msgs = drain_raw(&rx).await;
    assert!(plans(&msgs).is_empty());
    assert!(msgs.iter().any(|m| matches!(m, LiveMsg::Backfill { .. })));
}

#[tokio::test(start_paused = true)]
async fn clock_step_cancels_the_promised_earlier_chunks() {
    let (feed, l) = seeded(1500);
    let reg = registry(&["main"]);
    let (s, rx, _) = sink();
    reg.subscribe("main", feed.clone(), s, req(3_600_000))
        .unwrap();
    assert_eq!(plans(&drain_raw(&rx).await), [(121, Some(1000))]);
    feed.step();
    feed.tick(&l, 500_000, 2.0);
    let mut msgs = drain_raw(&rx).await;
    plan_precedes_rows(&msgs);
    assert_eq!(plans(&msgs), [(1, None)]);
    tokio::time::advance(EARLIER_AFTER).await;
    msgs.extend(drain_raw(&rx).await);
    assert!(
        !msgs
            .iter()
            .any(|m| matches!(m, LiveMsg::BackfillEarlier { .. }))
    );
}

#[tokio::test(start_paused = true)]
async fn no_anchor_sends_no_plan_but_an_anchored_window_does() {
    let (feed, l) = seeded(0);
    let reg = registry(&["main"]);
    let (s, rx, _) = sink();
    reg.subscribe("main", feed.clone(), s, req(0)).unwrap();
    assert!(plans(&drain_raw(&rx).await).is_empty());
    feed.tick(&l, 1000, 1.0);
    let (s, rx, _) = sink();
    reg.subscribe("main", feed, s, req(0)).unwrap();
    assert_eq!(plans(&drain_raw(&rx).await), [(1, None)]);
}

#[tokio::test(start_paused = true)]
async fn hiding_while_display_idle_still_drains_promised_chunks() {
    let (feed, _) = seeded(1500);
    let reg = registry(&["main"]);
    let (s, rx, _) = sink();
    let info = reg
        .subscribe("main", feed.clone(), s, req(3_600_000))
        .unwrap();
    drain_raw(&rx).await;
    feed.set_status(|s| s.display_idle = true);
    let idle = drain_raw(&rx).await;
    assert!(
        idle.iter()
            .any(|m| matches!(m, LiveMsg::Status(s) if s.display_idle))
    );
    reg.window_visible("main", false);
    let hidden = drain_raw(&rx).await;
    let rows: usize = hidden
        .iter()
        .filter_map(|m| match m {
            LiveMsg::BackfillEarlier { rows, .. } => Some(rows.len()),
            _ => None,
        })
        .sum();
    assert!(rows > 0);
    assert_eq!(rows, info.earlier_rows as usize);
    assert!(
        !hidden
            .iter()
            .any(|m| matches!(m, LiveMsg::Frame { .. } | LiveMsg::Backfill { .. }))
    );
}

/// Until a window watches a remote host, its ring holds summary frames, which measure
/// nothing, for as long as it has been connected. The first window waits for the stored
/// hour: it isn't told that those rows are its history.
#[tokio::test(start_paused = true)]
async fn a_window_waits_for_the_refill_when_the_ring_measured_nothing() {
    let feed = FakeFeed::new();
    let l = layout(1, 1);
    feed.hub.set_pending_refill(Refill::Promised);
    for i in 1..=120 {
        feed.frame(&l, i * 5_000, vec![f32::NAN].into(), vec![3.0].into());
    }
    let reg = registry(&["dashboard"]);
    let (s, rx, _) = sink();
    reg.subscribe("dashboard", feed, s, req(3_600_000)).unwrap();
    tokio::time::advance(EARLIER_AFTER).await;
    let msgs = drain_raw(&rx).await;
    assert_eq!(plans(&msgs), [(25, Some(600_000 - 3_600_000))]);
    assert!(
        !msgs
            .iter()
            .any(|m| matches!(m, LiveMsg::BackfillEarlier { .. })),
        "empty rows would pass for the history the window waits for"
    );
}

/// Two stored 10 s rows, as a refill brings them.
fn stored() -> statglass_store::HistoryResult {
    statglass_store::HistoryResult {
        tier: statglass_schema::Tier::S10,
        bucket_ms: 10_000,
        series: vec![statglass_store::SeriesPoints {
            key: SeriesKey::bare(MetricId::from_static("cpu.total")),
            points: [0, 10_000]
                .map(|t| statglass_store::Point {
                    t,
                    min: 20.0,
                    max: 20.0,
                    avg: 20.0,
                })
                .to_vec(),
        }],
        gaps: Vec::new(),
    }
}

/// Measured rows are history, even with a refill to come: a window that comes back to a
/// host draws them as soon as they arrive.
#[tokio::test(start_paused = true)]
async fn measured_rows_are_sent_while_a_refill_is_pending() {
    let (feed, _) = seeded(300);
    feed.hub.set_pending_refill(Refill::Promised);
    let reg = registry(&["dashboard"]);
    let (s, rx, _) = sink();
    let info = reg.subscribe("dashboard", feed, s, req(3_600_000)).unwrap();
    assert_eq!(info.earlier_rows, 179);
    assert_eq!(plans(&drain_raw(&rx).await), [(121, Some(1000))]);
}

/// A window opened while the host is still being dialed waits from the start: the first
/// frames don't end the wait, and the refill does.
#[tokio::test(start_paused = true)]
async fn a_window_opened_before_the_first_frame_waits_for_the_refill() {
    let feed = FakeFeed::new();
    let l = layout(1, 1);
    feed.hub.set_pending_refill(Refill::Promised);
    let reg = registry(&["dashboard"]);
    let (s, rx, _) = sink();
    reg.subscribe("dashboard", feed.clone(), s, req(3_600_000))
        .unwrap();
    assert!(matches!(plans(&drain_raw(&rx).await)[..], [(0, Some(_))]));

    feed.hub.set_pending_refill(Refill::Coming);
    feed.tick(&l, 40_000, 1.0);
    feed.tick(&l, 41_000, 1.0);
    assert!(plans(&drain_raw(&rx).await).is_empty());

    feed.step();
    assert_eq!(feed.hub.refill(&stored(), 1), 2);
    feed.hub.set_pending_refill(Refill::None);
    assert_eq!(plans(&drain_raw(&rx).await), [(4, None)]);
}

/// The bound on a promise counts from the first frame, not from a dial of any length.
#[tokio::test(start_paused = true)]
async fn a_promise_made_while_dialing_is_bounded_from_the_first_frame() {
    let feed = FakeFeed::new();
    let l = layout(1, 1);
    feed.hub.set_pending_refill(Refill::Promised);
    let reg = registry(&["dashboard"]);
    let (s, rx, _) = sink();
    reg.subscribe("dashboard", feed.clone(), s, req(3_600_000))
        .unwrap();
    drain_raw(&rx).await;
    feed.tick(&l, 20_000, 1.0);
    feed.tick(&l, 20_000 + REFILL_WAIT_MS - 1_000, 1.0);
    assert!(plans(&drain_raw(&rx).await).is_empty());
    feed.tick(&l, 20_000 + REFILL_WAIT_MS, 1.0);
    assert_eq!(plans(&drain_raw(&rx).await), [(0, None)]);
}

/// A host that can't be reached sends no frames, so its word alone ends the wait; when
/// it answers after all, the window that still shows nothing waits again.
#[tokio::test(start_paused = true)]
async fn a_failed_connection_ends_the_wait_and_a_later_one_starts_it_again() {
    let feed = FakeFeed::new();
    feed.hub.set_pending_refill(Refill::Promised);
    let reg = registry(&["dashboard"]);
    let (s, rx, _) = sink();
    reg.subscribe("dashboard", feed.clone(), s, req(3_600_000))
        .unwrap();
    drain_raw(&rx).await;
    feed.hub.set_pending_refill(Refill::None);
    assert_eq!(plans(&drain_raw(&rx).await), [(0, None)]);
    feed.hub.set_pending_refill(Refill::Promised);
    assert!(matches!(plans(&drain_raw(&rx).await)[..], [(0, Some(_))]));
}

/// The source says when a refill it is fetching fails, so a slow link gets the time it
/// needs instead of a chart that gives up and then fills in.
#[tokio::test(start_paused = true)]
async fn a_refill_on_its_way_is_waited_for_until_it_lands_or_fails() {
    let feed = FakeFeed::new();
    let l = layout(1, 1);
    feed.hub.set_pending_refill(Refill::Coming);
    feed.tick(&l, 20_000, 1.0);
    let reg = registry(&["dashboard"]);
    let (s, rx, _) = sink();
    reg.subscribe("dashboard", feed.clone(), s, req(3_600_000))
        .unwrap();
    drain_raw(&rx).await;
    feed.tick(&l, 20_000 + 3 * REFILL_WAIT_MS, 1.0);
    assert!(plans(&drain_raw(&rx).await).is_empty());
    feed.hub.set_pending_refill(Refill::None);
    assert_eq!(plans(&drain_raw(&rx).await), [(0, None)]);
}

/// The refill can fail while its window is hidden, with nothing sent since.
#[tokio::test(start_paused = true)]
async fn a_wait_that_ended_while_hidden_is_over_on_show() {
    let feed = FakeFeed::new();
    feed.hub.set_pending_refill(Refill::Promised);
    let reg = registry(&["dashboard"]);
    let (s, rx, _) = sink();
    reg.subscribe("dashboard", feed.clone(), s, req(3_600_000))
        .unwrap();
    reg.window_visible("dashboard", false);
    drain_raw(&rx).await;
    feed.hub.set_pending_refill(Refill::None);
    assert!(drain_raw(&rx).await.is_empty());
    reg.window_visible("dashboard", true);
    assert_eq!(plans(&drain_raw(&rx).await), [(0, None)]);
}
