//! A source on a slow, distant link: the order its history arrives in, and what keeps the
//! session alive meanwhile.
use super::phone_tests::{Phone, WAIT, eof, greet, history_available, read, send, silence};
use super::*;
use crate::MirrorError;
use statglass_proto::{HostSummary, SyncPage, SyncRequest, WireBucket, WireLayout};
use statglass_schema::{Cursor, MetricId, SeriesKey};
use std::collections::HashMap;
use tokio::{
    io::DuplexStream,
    sync::oneshot,
    time::{advance, sleep, timeout},
};

const HOST_NOW: i64 = 1_800_000_000_000;
const MINUTE: i64 = 60_000;
const HOUR: i64 = 60 * MINUTE;
const TIERS: &[Tier] = &[Tier::S10, Tier::M1, Tier::M15];

fn epoch() -> uuid::Uuid {
    crate::test_support::fixture_hello().db_instance_uuid
}

fn cursor(seq: i64) -> Cursor {
    Cursor {
        epoch: epoch(),
        seq,
    }
}

/// Records what a session stores, and where.
#[derive(Default)]
struct FarMirror {
    cursors: Mutex<HashMap<Tier, Cursor>>,
    s10_through: Mutex<Option<i64>>,
    /// The `last_seq` and `first` of each page of the newest hour.
    heads: Mutex<Vec<(i64, bool)>>,
    stored: Mutex<Vec<(Tier, i64)>>,
    truncations: AtomicU32,
    refuses_head: bool,
    ring_reads: AtomicU32,
    /// The stored rows the live ring needs can't be read.
    unreadable_ring: bool,
    /// Reports that the next stored page reached the disk, then holds it until released.
    slow_disk: Mutex<Option<(oneshot::Sender<()>, std::sync::mpsc::Receiver<()>)>>,
}

impl FarMirror {
    /// A mirror with a cursor on every tier whose 10 s rows end `behind_ms` ago.
    fn synced(behind_ms: i64) -> Self {
        Self {
            cursors: Mutex::new(TIERS.iter().map(|tier| (*tier, cursor(5))).collect()),
            s10_through: Mutex::new(Some(HOST_NOW - behind_ms)),
            ..Default::default()
        }
    }
}

impl MirrorSink for FarMirror {
    fn cursor(
        &self,
        tier: Tier,
        _: uuid::Uuid,
        _: SyncKinds,
    ) -> std::result::Result<Option<Cursor>, MirrorError> {
        Ok(self.cursors.lock_ok().get(&tier).copied())
    }

    fn recent_watermark(&self) -> std::result::Result<Option<i64>, MirrorError> {
        Ok(*self.s10_through.lock_ok())
    }

    fn ingest(&self, page: SyncPage, _: SyncKinds) -> std::result::Result<(), MirrorError> {
        let slow_disk = self.slow_disk.lock_ok().take();
        if let Some((reached, release)) = slow_disk {
            reached.send(()).unwrap();
            let _ = release.recv();
        }
        self.stored.lock_ok().push((page.tier, page.last_seq));
        self.cursors
            .lock_ok()
            .insert(page.tier, cursor(page.last_seq));
        Ok(())
    }

    fn head(&self, page: SyncPage, first: bool) -> std::result::Result<(), MirrorError> {
        if self.refuses_head {
            return Err(MirrorError::InvalidInput("bad head row"));
        }
        self.heads.lock_ok().push((page.last_seq, first));
        Ok(())
    }

    fn truncated(&self, _: Tier, _: uuid::Uuid, _: i64) -> std::result::Result<(), MirrorError> {
        self.truncations.fetch_add(1, Ordering::SeqCst);
        Ok(())
    }

    fn ring_history(&self, _: i64) -> Option<statglass_store::HistoryResult> {
        self.ring_reads.fetch_add(1, Ordering::SeqCst);
        (!self.unreadable_ring).then(|| statglass_store::HistoryResult {
            tier: Tier::S10,
            bucket_ms: 10_000,
            series: vec![],
            gaps: vec![],
        })
    }
}

fn rows(from_ms: i64, count: i64, width: i64, floats: usize) -> Vec<WireBucket> {
    (0..count)
        .map(|i| WireBucket {
            seq: i + 1,
            bucket_ts: from_ms + i * width,
            layout_no: 0,
            stats: vec![0.1; floats],
        })
        .collect()
}

fn page(tier: Tier, last_seq: i64, more: bool, rows: Vec<WireBucket>) -> Message {
    Message::SyncPage(SyncPage {
        tier,
        epoch: epoch(),
        layouts: vec![],
        rows,
        gaps: vec![],
        events: vec![],
        last_seq,
        more,
    })
}

fn no_recent_rows() -> Message {
    Message::RecentRows {
        epoch: epoch(),
        tier: Tier::S10,
        complete_to_ms: HOST_NOW,
        layouts: vec![],
        rows: vec![],
    }
}

fn pong(ping: &Message) -> Message {
    let Message::Ping { nonce, t0_ms } = ping else {
        panic!("expected Ping, received {ping:?}");
    };
    Message::Pong {
        nonce: *nonce,
        t0_ms: *t0_ms,
        t_remote_ms: HOST_NOW,
    }
}

/// The host's end of the link, driven by the test one reply at a time.
struct Host(DuplexStream);

impl Host {
    async fn connect(phone: &mut Phone) -> Self {
        Self::connect_over(phone, Duration::ZERO).await
    }

    /// Connects with a first heartbeat that takes `rtt`, which is how the session learns it.
    async fn connect_over(phone: &mut Phone, rtt: Duration) -> Self {
        let mut peer = phone.next_dial().await.peer;
        greet(&mut peer).await;
        assert!(matches!(read(&mut peer).await, Message::Interest(_)));
        let ping = read(&mut peer).await;
        sleep(rtt).await;
        send(&mut peer, pong(&ping)).await;
        history_available(&mut peer).await;
        Self(peer)
    }

    async fn reply(&mut self, message: Message) {
        send(&mut self.0, message).await;
    }

    /// The next history request, answering heartbeats on the way to it.
    async fn asked(&mut self) -> Message {
        loop {
            let message = timeout(Duration::from_secs(40), codec::read(&mut self.0))
                .await
                .expect("the session should ask for history")
                .unwrap();
            match message {
                Message::Ping { .. } => self.reply(pong(&message)).await,
                Message::Interest(_) => {}
                asked => return asked,
            }
        }
    }

    async fn sync_asked(&mut self, tier: Tier) -> SyncRequest {
        match self.asked().await {
            Message::SyncRequest(request) if request.tier == tier => request,
            other => panic!("expected a {tier:?} sync, received {other:?}"),
        }
    }

    async fn recent_asked(&mut self) {
        let asked = self.asked().await;
        assert!(
            matches!(asked, Message::RecentRequest { .. }),
            "expected recent rows, received {asked:?}"
        );
    }
}

/// The Hosts page has just asked for recent rows when a host is opened from it. The
/// window it opens waits for its refill, so the next request doesn't sit out the page's
/// period.
#[tokio::test(start_paused = true)]
async fn opening_a_host_asks_for_its_refill_within_seconds_of_the_hosts_page_asking() {
    let mirror = Arc::new(FarMirror::synced(0));
    let mut desktop = Phone::new(Route::Lan, Some(mirror.clone()));
    let handle = desktop.start();
    desktop.source.set_recent_interest(true);
    let mut host = Host::connect(&mut desktop).await;
    host.recent_asked().await;
    host.reply(no_recent_rows()).await;
    for tier in [Tier::M15, Tier::M1, Tier::S10] {
        host.sync_asked(tier).await;
        host.reply(page(tier, 6, false, vec![])).await;
    }
    silence(&mut host.0).await;
    assert_eq!(desktop.live.pending_refill(), Refill::Promised);

    let opened = Instant::now();
    handle.control().set_detail_interest(true);
    loop {
        match host.asked().await {
            Message::RecentRequest { .. } => break,
            Message::SyncRequest(request) => {
                host.reply(page(request.tier, 7, false, vec![])).await;
            }
            other => panic!("expected a history request, received {other:?}"),
        }
    }
    assert!(
        opened.elapsed() <= Duration::from_secs(5),
        "asked after {:?}",
        opened.elapsed()
    );
    assert_eq!(desktop.live.pending_refill(), Refill::Coming);
    assert_eq!(mirror.ring_reads.load(Ordering::SeqCst), 0);
    host.reply(no_recent_rows()).await;
    silence(&mut host.0).await;
    assert_eq!(mirror.ring_reads.load(Ordering::SeqCst), 1);
    assert_eq!(desktop.live.pending_refill(), Refill::None);
}

/// A refill that fails says so, or the windows waiting for it would load forever. A later
/// one, for a hole in the live frames, is announced again.
#[tokio::test(start_paused = true)]
async fn a_refill_that_fails_is_withdrawn() {
    let refused = Message::Error {
        code: statglass_proto::ErrorCode::Internal,
        message: "disk read failed".into(),
    };
    for (case, unreadable_ring, reply) in [
        ("the host refuses", false, Some(refused)),
        ("the reply never comes", false, None),
        ("the mirror can't be read", true, Some(no_recent_rows())),
    ] {
        let mirror = FarMirror {
            unreadable_ring,
            ..FarMirror::synced(0)
        };
        let mut desktop = Phone::new(Route::Lan, Some(Arc::new(mirror)));
        let handle = desktop.start();
        handle.control().set_detail_interest(true);
        let mut host = Host::connect(&mut desktop).await;
        host.recent_asked().await;
        assert_eq!(desktop.live.pending_refill(), Refill::Coming, "{case}");
        let mut published = desktop.live.subscribe();
        // An answered request fails at once. Later history requests go unanswered here and
        // would time out, which withdraws the refill for a reason of their own.
        let limit = if let Some(reply) = reply {
            host.reply(reply).await;
            Duration::from_secs(5)
        } else {
            policy::REPLY_LIMIT + Duration::from_secs(30)
        };
        // The withdrawal goes out with a status, which is what wakes a waiting window.
        // Heartbeats are answered meanwhile, so the session itself stays up.
        let withdrawn = async {
            while desktop.live.pending_refill() != Refill::None {
                published.recv_event().await;
            }
        };
        tokio::select! {
            () = withdrawn => {}
            () = async { loop { host.asked().await; } } => {}
            () = sleep(limit) => panic!("{case}: still coming"),
        }
        assert!(desktop.status.borrow().connected, "{case}");

        host.reply(cpu_layout()).await;
        live_frame(&mut host, 0).await;
        live_frame(&mut host, 40).await;
        sleep(Duration::from_secs(1)).await;
        assert_eq!(desktop.live.pending_refill(), Refill::Coming, "{case}");
    }
}

/// The host's clock runs on real time in these tests, a few milliseconds past `HOST_NOW`.
fn assert_about(actual: Option<i64>, expected: i64) {
    let actual = actual.unwrap();
    assert!(
        (expected..expected + MINUTE).contains(&actual),
        "{actual} is not just after {expected}"
    );
}

#[tokio::test(start_paused = true)]
async fn the_newest_hour_comes_after_recent_rows_and_before_every_tier_coarsest_first() {
    let mirror = Arc::new(FarMirror::synced(5 * HOUR));
    let mut phone = Phone::new(Route::Lan, Some(mirror.clone()));
    let handle = phone.start();
    handle.control().set_detail_interest(true);
    let mut host = Host::connect(&mut phone).await;

    host.recent_asked().await;
    host.reply(no_recent_rows()).await;

    let first = host.sync_asked(Tier::S10).await;
    assert_eq!(first.after, None);
    assert_about(first.from_ms, HOST_NOW - HOUR);
    assert_eq!(first.max_bytes, Some(64 * 1024));
    host.reply(page(Tier::S10, 900, true, vec![])).await;
    let second = host.sync_asked(Tier::S10).await;
    assert_eq!(second.after, Some(cursor(900)));
    assert_eq!(second.from_ms, first.from_ms);
    host.reply(page(Tier::S10, 960, false, vec![])).await;

    for tier in [Tier::M15, Tier::M1, Tier::S10] {
        let request = host.sync_asked(tier).await;
        assert_eq!(request.after, Some(cursor(5)), "{tier:?} resumes durably");
        host.reply(page(tier, 6, false, vec![])).await;
    }
    silence(&mut host.0).await;
    assert_eq!(*mirror.heads.lock_ok(), [(900, true), (960, false)]);
    assert_eq!(
        *mirror.stored.lock_ok(),
        [(Tier::M15, 6), (Tier::M1, 6), (Tier::S10, 6)]
    );
}

#[tokio::test(start_paused = true)]
async fn the_newest_hour_is_skipped_when_the_mirror_is_less_than_an_hour_behind() {
    let pruned_empty = FarMirror {
        s10_through: Mutex::new(None),
        ..FarMirror::synced(0)
    };
    for (case, mirror, first) in [
        ("59 minutes", FarMirror::synced(59 * MINUTE), Tier::M15),
        ("61 minutes", FarMirror::synced(61 * MINUTE), Tier::S10),
        ("never synced", FarMirror::default(), Tier::S10),
        ("every row pruned", pruned_empty, Tier::S10),
    ] {
        let mut phone = Phone::new(Route::Lan, Some(Arc::new(mirror)));
        let _handle = phone.start();
        let mut host = Host::connect(&mut phone).await;
        let Message::SyncRequest(request) = host.asked().await else {
            panic!("{case}: expected a sync");
        };
        assert_eq!(request.tier, first, "{case}");
    }
}

#[tokio::test(start_paused = true)]
async fn a_reconnect_starts_the_newest_hour_again() {
    let mirror = Arc::new(FarMirror::synced(5 * HOUR));
    let mut phone = Phone::new(Route::Lan, Some(mirror.clone()));
    let _handle = phone.start();
    let mut host = Host::connect(&mut phone).await;
    host.sync_asked(Tier::S10).await;
    host.reply(page(Tier::S10, 900, true, vec![])).await;
    host.sync_asked(Tier::S10).await;
    drop(host);

    let mut host = Host::connect(&mut phone).await;
    assert_eq!(host.sync_asked(Tier::S10).await.after, None);
    host.reply(page(Tier::S10, 950, false, vec![])).await;
    host.sync_asked(Tier::M15).await;
    assert_eq!(*mirror.heads.lock_ok(), [(900, true), (950, true)]);
}

#[tokio::test(start_paused = true)]
async fn a_newest_hour_that_fails_is_reported_and_the_tiers_sync_without_it() {
    let truncated = Message::Truncated {
        tier: Tier::S10,
        earliest_ts_ms: HOST_NOW,
        epoch: epoch(),
    };
    let failed = Message::Error {
        code: statglass_proto::ErrorCode::Internal,
        message: "disk read failed".into(),
    };
    for (reply, refuses_head, reported) in [
        (truncated, false, "pruned the newest hour"),
        (failed, false, "disk read failed"),
        (page(Tier::S10, 900, true, vec![]), true, "bad head row"),
    ] {
        let mirror = Arc::new(FarMirror {
            refuses_head,
            ..FarMirror::synced(5 * HOUR)
        });
        let mut phone = Phone::new(Route::Lan, Some(mirror.clone()));
        let _handle = phone.start();
        let mut host = Host::connect(&mut phone).await;
        host.sync_asked(Tier::S10).await;
        host.reply(reply).await;
        host.sync_asked(Tier::M15).await;
        let error = phone.status.borrow().history_error.clone().unwrap();
        assert!(error.contains(reported), "{error}");
        host.reply(page(Tier::M15, 6, false, vec![])).await;
        host.sync_asked(Tier::M1).await;
        host.reply(page(Tier::M1, 6, false, vec![])).await;
        assert_eq!(host.sync_asked(Tier::S10).await.after, Some(cursor(5)));
        assert_eq!(mirror.truncations.load(Ordering::SeqCst), 0);
        assert!(mirror.heads.lock_ok().is_empty());
    }
}

#[tokio::test(start_paused = true)]
async fn recent_rows_are_asked_for_between_two_pages_of_a_long_sync() {
    let mirror = Arc::new(FarMirror::synced(30 * MINUTE));
    let mut phone = Phone::new(Route::Lan, Some(mirror));
    let handle = phone.start();
    handle.control().set_detail_interest(true);
    let mut host = Host::connect(&mut phone).await;
    let mut asks = Vec::new();
    for seq in 6..15 {
        let asked = host.asked().await;
        // One request at a time: nothing more until this one is answered.
        sleep(Duration::from_secs(8)).await;
        let reply = match asked {
            Message::RecentRequest { .. } => {
                asks.push("recent");
                no_recent_rows()
            }
            Message::SyncRequest(request) => {
                asks.push("page");
                page(request.tier, seq, true, vec![])
            }
            other => panic!("unexpected {other:?}"),
        };
        let queued = timeout(Duration::from_millis(1), codec::read(&mut host.0)).await;
        match queued {
            Err(_) => {}
            Ok(Ok(message)) => match message {
                Message::Ping { .. } => host.reply(pong(&message)).await,
                Message::Interest(_) => {}
                other => panic!("asked before the reply: {other:?}"),
            },
            Ok(Err(error)) => panic!("{error}"),
        }
        host.reply(reply).await;
    }
    assert_eq!(
        asks,
        [
            "recent", "page", "page", "page", "recent", "page", "page", "page", "recent"
        ],
        "recent rows every 30 s, between pages of one tier"
    );
}

#[tokio::test(start_paused = true)]
async fn a_slow_disk_does_not_shrink_the_next_page() {
    let (reached, page_at_disk) = oneshot::channel();
    let (release, held) = std::sync::mpsc::channel();
    let mirror = FarMirror::synced(30 * MINUTE);
    *mirror.slow_disk.lock_ok() = Some((reached, held));
    let mut phone = Phone::new(Route::Lan, Some(Arc::new(mirror)));
    let _handle = phone.start();
    let mut host = Host::connect(&mut phone).await;
    let budget = host.sync_asked(Tier::M15).await.max_bytes.unwrap();
    let full = rows(HOST_NOW - HOUR, 4, 15 * MINUTE, budget as usize / 4 / 5);
    host.reply(page(Tier::M15, 9, true, full)).await;
    page_at_disk.await.unwrap();
    advance(Duration::from_secs(10)).await;
    release.send(()).unwrap();
    let next = host.sync_asked(Tier::M15).await.max_bytes.unwrap();
    assert_eq!(next, 2 * budget);
}

/// A host with rows on every tier behind a link of `rtt` and `bytes_per_s`. It answers one
/// message at a time, Pongs included, as 0.17.0 does.
async fn serve_history(
    mut peer: DuplexStream,
    rtt: Duration,
    bytes_per_s: f64,
    asks: Arc<Mutex<Vec<SyncRequest>>>,
) {
    let history: HashMap<Tier, Vec<WireBucket>> = TIERS
        .iter()
        .map(|tier| {
            let width = tier.bucket_ms().unwrap();
            let held = 3 * HOUR;
            (*tier, rows(HOST_NOW - held, held / width, width, 600))
        })
        .collect();
    loop {
        let reply = match codec::read(&mut peer).await {
            Ok(message @ Message::Ping { .. }) => pong(&message),
            Ok(Message::RecentRequest { .. }) => no_recent_rows(),
            Ok(Message::SyncRequest(request)) => {
                asks.lock_ok().push(request.clone());
                let budget = request.max_bytes.unwrap() as usize;
                let (after, floor) = (request.after.map_or(0, |c| c.seq), request.from_ms.unwrap());
                let mut left: Vec<_> = history[&request.tier]
                    .iter()
                    .filter(|row| row.seq > after && row.bucket_ts >= floor)
                    .cloned()
                    .collect();
                let fits = (budget / (600 * 5 + 60)).max(1);
                let more = left.len() > fits;
                left.truncate(fits);
                let last = left.last().map_or(after, |row| row.seq);
                page(request.tier, last, more, left)
            }
            Ok(_) => continue,
            Err(_) => return,
        };
        let bytes = statglass_proto::encode_message(&reply).unwrap().len();
        sleep(rtt + Duration::from_secs_f64(bytes as f64 / bytes_per_s)).await;
        if codec::write(&mut peer, &reply).await.is_err() {
            return;
        }
    }
}

#[tokio::test(start_paused = true)]
async fn a_0_17_0_host_far_away_syncs_to_the_end_and_reports_how_far_it_is() {
    let mirror = Arc::new(FarMirror::default());
    let mut phone = Phone::new(Route::Lan, Some(mirror.clone()));
    let _handle = phone.start();
    let host = Host::connect(&mut phone).await;
    let asks = Arc::new(Mutex::new(Vec::new()));
    let link = tokio::spawn(serve_history(
        host.0,
        Duration::from_millis(250),
        1e6,
        asks.clone(),
    ));
    let started = Instant::now();
    for settled in [false, true] {
        let changed = phone
            .status
            .wait_for(|status| status.catching_up != settled);
        timeout(Duration::from_secs(60), changed)
            .await
            .expect("the sync should start, then end")
            .unwrap();
    }
    assert!(started.elapsed() < Duration::from_secs(20));

    assert_eq!(mirror.cursors.lock_ok()[&Tier::S10], cursor(1080));
    assert_eq!(mirror.cursors.lock_ok()[&Tier::M1], cursor(180));
    assert_eq!(mirror.cursors.lock_ok()[&Tier::M15], cursor(12));
    let largest = asks.lock_ok().iter().filter_map(|ask| ask.max_bytes).max();
    assert!(largest >= Some(128 * 1024), "{largest:?}");

    let percents: Vec<_> = phone
        .published
        .lock_ok()
        .iter()
        .skip_while(|status| !status.catching_up)
        .map(|status| status.sync_percent)
        .collect();
    let (last, during) = percents.split_last().unwrap();
    assert_eq!(*last, None, "the round is over");
    let during: Vec<u8> = during.iter().map(|percent| percent.unwrap()).collect();
    assert_eq!(during[0], 0);
    assert!(during.is_sorted(), "{during:?}");
    assert!(
        during.iter().any(|percent| (20..90).contains(percent)),
        "{during:?}"
    );
    link.abort();
}

#[tokio::test(start_paused = true)]
async fn distance_alone_does_not_shrink_a_sessions_pages() {
    let rtt = Duration::from_millis(900);
    let mut phone = Phone::new(Route::Lan, Some(Arc::new(FarMirror::default())));
    let _handle = phone.start();
    let host = Host::connect_over(&mut phone, rtt).await;
    let asks = Arc::new(Mutex::new(Vec::new()));
    let link = tokio::spawn(serve_history(host.0, rtt, 200e3, asks.clone()));
    sleep(Duration::from_secs(30)).await;
    let largest = asks.lock_ok().iter().filter_map(|ask| ask.max_bytes).max();
    assert!(largest >= Some(128 * 1024), "{largest:?}");
    link.abort();
}

#[tokio::test(start_paused = true)]
async fn a_short_catch_up_reports_no_percentage() {
    let mirror = Arc::new(FarMirror::synced(2 * MINUTE));
    let mut phone = Phone::new(Route::Lan, Some(mirror.clone()));
    let _handle = phone.start();
    let mut host = Host::connect(&mut phone).await;
    for tier in [Tier::M15, Tier::M1, Tier::S10] {
        host.sync_asked(tier).await;
        // A closed 15-minute bucket began long before the two missing minutes.
        let newest = rows(HOST_NOW - 16 * MINUTE, 1, MINUTE, 3);
        host.reply(page(tier, 6, false, newest)).await;
    }
    timeout(WAIT, phone.status.wait_for(|status| !status.catching_up))
        .await
        .unwrap()
        .unwrap();
    let published = phone.published.lock_ok();
    assert!(published.iter().any(|status| status.catching_up));
    assert!(published.iter().all(|status| status.sync_percent.is_none()));
}

fn summary() -> Message {
    Message::HostSummary(HostSummary {
        ts_ms: HOST_NOW,
        online: true,
        headline: vec![],
    })
}

/// Waits for the next heartbeat and leaves it unanswered.
async fn unanswered_ping(host: &mut Host) -> Message {
    let ping = timeout(Duration::from_secs(16), codec::read(&mut host.0))
        .await
        .unwrap()
        .unwrap();
    assert!(matches!(ping, Message::Ping { .. }));
    ping
}

#[tokio::test(start_paused = true)]
async fn a_pong_held_behind_other_messages_does_not_end_the_session_or_turn_the_clock_back() {
    let mut phone = Phone::new(Route::Lan, None);
    let _handle = phone.start();
    let mut host = Host::connect(&mut phone).await;
    let ping = unanswered_ping(&mut host).await;
    for _ in 0..8 {
        sleep(Duration::from_secs(5)).await;
        host.reply(summary()).await;
    }
    let Message::Pong { nonce, t0_ms, .. } = pong(&ping) else {
        unreachable!()
    };
    let read_before_the_queue = HOST_NOW - 40_000;
    host.reply(Message::Pong {
        nonce,
        t0_ms,
        t_remote_ms: read_before_the_queue,
    })
    .await;
    // The next heartbeat shows the Pong was taken and the session went on.
    unanswered_ping(&mut host).await;
    assert!(phone.status.borrow().connected);
    assert!(phone.dial.try_recv().is_err());
    assert_about(phone.source.clock().now_ms(), HOST_NOW);
}

#[tokio::test(start_paused = true)]
async fn thirty_silent_seconds_after_a_ping_end_the_session() {
    let mut phone = Phone::new(Route::Lan, None);
    let _handle = phone.start();
    let mut host = Host::connect(&mut phone).await;
    unanswered_ping(&mut host).await;
    sleep(Duration::from_secs(10)).await;
    host.reply(summary()).await;
    let heard = Instant::now();
    sleep(Duration::from_secs(29)).await;
    assert!(phone.status.borrow().connected);
    eof(&mut host.0).await;
    assert!(heard.elapsed() <= Duration::from_secs(32));
    assert_eq!(
        phone.status.borrow().error.as_deref(),
        Some("remote application heartbeat timed out")
    );
}

#[tokio::test(start_paused = true)]
async fn a_pong_two_minutes_late_ends_the_session_whatever_else_arrives() {
    let mut phone = Phone::new(Route::Lan, None);
    let _handle = phone.start();
    let mut host = Host::connect(&mut phone).await;
    unanswered_ping(&mut host).await;
    let sent = Instant::now();
    while codec::write(&mut host.0, &summary()).await.is_ok() {
        assert!(sent.elapsed() < Duration::from_secs(130));
        sleep(Duration::from_secs(5)).await;
    }
    assert!(sent.elapsed() > Duration::from_secs(119));
}

async fn live_frame(host: &mut Host, seconds: i64) {
    host.reply(Message::Live(statglass_proto::LiveFrame {
        ts_ms: HOST_NOW + seconds * 1000,
        layout_no: 0,
        values: vec![1.0],
        held: vec![1.0],
        interval_ms: 1000,
        timeline: 0,
        holds: vec![2500],
    }))
    .await;
}

fn cpu_layout() -> Message {
    Message::LayoutDef(WireLayout {
        layout_no: 0,
        series: vec![SeriesKey::bare(MetricId::from_static("cpu.total"))],
    })
}

#[tokio::test(start_paused = true)]
async fn a_hole_in_the_live_stream_refills_the_ring_once() {
    let mirror = Arc::new(FarMirror::synced(0));
    let mut phone = Phone::new(Route::Lan, Some(mirror.clone()));
    let handle = phone.start();
    handle.control().set_detail_interest(true);
    let mut host = Host::connect(&mut phone).await;
    host.reply(cpu_layout()).await;
    let mut ring_reads = Vec::new();
    // Frame times ahead of each recent snapshot: steady, 11 s apart (within what a frame
    // may take), a 12 s hole, steady again.
    for frames in [[0, 1], [2, 13], [14, 26], [27, 28]] {
        loop {
            match host.asked().await {
                Message::SyncRequest(request) => {
                    let seq = request.after.unwrap().seq + 1;
                    host.reply(page(request.tier, seq, false, vec![])).await;
                }
                Message::RecentRequest { .. } => break,
                other => panic!("unexpected {other:?}"),
            }
        }
        for seconds in frames {
            live_frame(&mut host, seconds).await;
        }
        host.reply(no_recent_rows()).await;
        sleep(Duration::from_secs(1)).await;
        ring_reads.push(mirror.ring_reads.load(Ordering::SeqCst));
    }
    assert_eq!(ring_reads, [1, 1, 2, 2]);
}

#[tokio::test(start_paused = true)]
async fn a_phone_asks_for_recent_rows_again_after_a_live_hole() {
    let mut phone = Phone::new(Route::Lan, None);
    let handle = phone.start();
    handle.control().set_detail_interest(true);
    let mut host = Host::connect(&mut phone).await;
    host.reply(cpu_layout()).await;
    host.recent_asked().await;
    host.reply(no_recent_rows()).await;
    live_frame(&mut host, 0).await;
    live_frame(&mut host, 1).await;
    sleep(Duration::from_secs(6)).await;
    silence(&mut host.0).await;
    live_frame(&mut host, 40).await;
    host.recent_asked().await;
    host.reply(no_recent_rows()).await;
    live_frame(&mut host, 41).await;
    sleep(Duration::from_secs(1)).await;
    silence(&mut host.0).await;
}

#[tokio::test(start_paused = true)]
async fn the_ring_refills_again_once_the_newest_hour_has_landed() {
    let mirror = Arc::new(FarMirror::synced(5 * HOUR));
    let mut phone = Phone::new(Route::Lan, Some(mirror.clone()));
    let handle = phone.start();
    handle.control().set_detail_interest(true);
    let mut host = Host::connect(&mut phone).await;
    host.recent_asked().await;
    host.reply(no_recent_rows()).await;
    host.sync_asked(Tier::S10).await;
    assert_eq!(mirror.ring_reads.load(Ordering::SeqCst), 1);
    host.reply(page(Tier::S10, 900, false, vec![])).await;
    for tier in [Tier::M15, Tier::M1, Tier::S10] {
        host.sync_asked(tier).await;
        host.reply(page(tier, 6, false, vec![])).await;
    }
    for _ in 0..2 {
        host.recent_asked().await;
        host.reply(no_recent_rows()).await;
        sleep(Duration::from_secs(1)).await;
        assert_eq!(mirror.ring_reads.load(Ordering::SeqCst), 2);
    }
}

/// Ring reads after each of three recent snapshots, the first before the opening round
/// and the others after it, for a mirror `behind_ms` behind.
async fn ring_reads_around_a_round(behind_ms: i64) -> [u32; 3] {
    let mirror = Arc::new(FarMirror::synced(behind_ms));
    let mut phone = Phone::new(Route::Lan, Some(mirror.clone()));
    let handle = phone.start();
    handle.control().set_detail_interest(true);
    let mut host = Host::connect(&mut phone).await;
    let mut reads = [0; 3];
    for reads in &mut reads {
        loop {
            match host.asked().await {
                Message::SyncRequest(request) => {
                    let seq = request.after.unwrap().seq + 1;
                    host.reply(page(request.tier, seq, false, vec![])).await;
                }
                Message::RecentRequest { .. } => break,
                other => panic!("unexpected {other:?}"),
            }
        }
        host.reply(no_recent_rows()).await;
        sleep(Duration::from_secs(1)).await;
        *reads = mirror.ring_reads.load(Ordering::SeqCst);
    }
    reads
}

#[tokio::test(start_paused = true)]
async fn the_ring_refills_again_once_minutes_older_than_the_snapshot_have_landed() {
    assert_eq!(ring_reads_around_a_round(40 * MINUTE).await, [1, 2, 2]);
    assert_eq!(ring_reads_around_a_round(4 * MINUTE).await, [1, 1, 1]);
}

#[tokio::test(start_paused = true)]
async fn a_failed_round_does_not_forget_the_minutes_the_ring_misses() {
    let mirror = Arc::new(FarMirror::synced(40 * MINUTE));
    let mut phone = Phone::new(Route::Lan, Some(mirror.clone()));
    let handle = phone.start();
    handle.control().set_detail_interest(true);
    let mut host = Host::connect(&mut phone).await;
    host.recent_asked().await;
    host.reply(no_recent_rows()).await;
    for tier in [Tier::M15, Tier::M1] {
        host.sync_asked(tier).await;
        host.reply(page(tier, 6, false, vec![])).await;
    }
    host.sync_asked(Tier::S10).await;
    host.reply(page(Tier::S10, 6, true, vec![])).await;
    host.sync_asked(Tier::S10).await;
    // Most of the rows have landed when the host fails to read the rest.
    *mirror.s10_through.lock_ok() = Some(HOST_NOW - MINUTE);
    host.reply(Message::Error {
        code: statglass_proto::ErrorCode::Internal,
        message: "disk read failed".into(),
    })
    .await;
    let mut tiers = 0;
    while tiers < 3 {
        match host.asked().await {
            Message::SyncRequest(request) => {
                let seq = request.after.unwrap().seq + 1;
                host.reply(page(request.tier, seq, false, vec![])).await;
                tiers += 1;
            }
            Message::RecentRequest { .. } => host.reply(no_recent_rows()).await,
            other => panic!("unexpected {other:?}"),
        }
    }
    assert_eq!(mirror.ring_reads.load(Ordering::SeqCst), 1);
    host.recent_asked().await;
    host.reply(no_recent_rows()).await;
    sleep(Duration::from_secs(1)).await;
    assert_eq!(mirror.ring_reads.load(Ordering::SeqCst), 2);
}
