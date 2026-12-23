//! What a viewer on a slow link, or one whose history reads are slow, still gets from a
//! host: its pongs and live frames on time, its history in the order asked, and a session
//! that lasts.

#![allow(clippy::unwrap_used)]

use std::{
    sync::{Arc, Mutex},
    time::Duration,
};

use statglass_engine::{BusMsg, FrameLayout, LiveFrame, LiveHub, ProcessBatch};
use statglass_proto::{Answer, Hello, Message, Offer, Query, RemoteInterest, SyncRequest};
use statglass_remote::{RemoteError, ServerProvider, serve_connection};
use statglass_schema::{Capabilities, MetricId, SeriesKey, SyncKinds, Tier};
use statglass_session::codec;
use tokio::{
    io::DuplexStream,
    sync::{mpsc, oneshot},
    task::JoinHandle,
    time::timeout,
};
use uuid::Uuid;

#[path = "support/history_seed.rs"]
#[allow(dead_code)] // Only the host record is needed here.
mod history_seed;

/// A ceiling for a loaded machine; every wait returns as soon as its message arrives.
const DEADLINE: Duration = Duration::from_secs(5);

/// What a history read does once the test lets it go.
enum Outcome {
    Reply,
    Fail,
    Panic,
}

/// A history read the host started and is now blocked in.
struct Read {
    what: &'static str,
    finish: oneshot::Sender<Outcome>,
}

struct Host {
    hub: LiveHub,
    reads: mpsc::UnboundedSender<Read>,
    log: Mutex<Vec<&'static str>>,
}

impl Host {
    fn new() -> (Arc<Self>, mpsc::UnboundedReceiver<Read>) {
        let (reads, started) = mpsc::unbounded_channel();
        let host = Arc::new(Self {
            hub: LiveHub::default(),
            reads,
            log: Mutex::default(),
        });
        (host, started)
    }

    /// Blocks its thread until the test finishes the read, as slow SQLite would.
    fn blocked(&self, what: &'static str, reply: Message) -> Result<Message, String> {
        let (finish, finished) = oneshot::channel();
        self.reads.send(Read { what, finish }).unwrap();
        let outcome = finished.blocking_recv().unwrap_or(Outcome::Reply);
        self.log.lock().unwrap().push("read done");
        match outcome {
            Outcome::Reply => Ok(reply),
            Outcome::Fail => Err("the disk is gone".into()),
            Outcome::Panic => panic!("a read panicked (expected by this test)"),
        }
    }

    fn frame(&self, ts_ms: i64, layout_no: u32) {
        self.hub.publish(BusMsg::Frame(Arc::new(LiveFrame {
            ts_ms,
            interval_ms: 1000,
            timeline: 0,
            layout: Arc::new(FrameLayout {
                layout_no,
                series: vec![SeriesKey::bare(MetricId::from_static("cpu.total"))].into(),
            }),
            values: vec![1.0].into(),
            held: vec![1.0].into(),
            holds: vec![2500].into(),
        })));
    }

    fn processes(&self, ts_ms: i64) {
        self.hub.publish(BusMsg::Processes(Arc::new(ProcessBatch {
            ts_ms,
            gpu_span_ms: None,
            rows: vec![],
        })));
    }
}

impl ServerProvider for Host {
    fn capabilities(&self) -> statglass_schema::Capabilities {
        self.hello().capabilities
    }
    fn hello(&self) -> Hello {
        Hello {
            proto_version: statglass_proto::PROTO_VERSION,
            min_compatible: statglass_proto::MIN_COMPATIBLE,
            app_version: "fixture".into(),
            host: history_seed::host_record().identity(),
            db_instance_uuid: Uuid::nil(),
            capabilities: Capabilities::default(),
            features: statglass_proto::local_features(),
        }
    }
    fn live(&self) -> LiveHub {
        self.hub.clone()
    }
    fn set_interest(&self, _: u64, _: RemoteInterest) {}
    fn sync(&self, request: &SyncRequest, _: SyncKinds) -> Result<Message, String> {
        self.blocked(
            "sync",
            Message::SyncPage(statglass_proto::SyncPage {
                tier: request.tier,
                epoch: Uuid::nil(),
                layouts: vec![],
                rows: vec![],
                gaps: vec![],
                events: vec![],
                last_seq: request.after.map_or(0, |c| c.seq),
                more: false,
            }),
        )
    }
    fn recent(&self, _: i64, to_ms: i64) -> Result<Message, String> {
        self.blocked(
            "recent",
            Message::RecentRows {
                epoch: Uuid::nil(),
                tier: Tier::S10,
                complete_to_ms: to_ms,
                layouts: vec![],
                rows: vec![],
            },
        )
    }
    fn answer(&self, _: u64, _: Query) -> Answer {
        Answer::Done
    }
    fn end_session(&self, _: u64) {
        self.log.lock().unwrap().push("session ended");
    }
}

type SessionTask = JoinHandle<statglass_remote::Result<()>>;

async fn receive(client: &mut DuplexStream) -> Message {
    timeout(DEADLINE, codec::read(client))
        .await
        .expect("the host must keep sending")
        .expect("read a message")
}

async fn send(client: &mut DuplexStream, message: Message) {
    codec::write(client, &message).await.unwrap();
}

/// A connected viewer showing this host in detail, with process rows.
async fn viewer(host: &Arc<Host>) -> (DuplexStream, SessionTask) {
    let (mut client, server) = tokio::io::duplex(64 * 1024);
    let task = tokio::spawn(serve_connection(server, host.clone()));
    let Message::Hello(hello) = receive(&mut client).await else {
        panic!("expected Hello");
    };
    let ack = statglass_proto::negotiate(
        &Offer::local(statglass_proto::local_features()),
        &Offer::from(&*hello),
    )
    .unwrap()
    .ack();
    send(&mut client, Message::HelloAck(ack)).await;
    let interest = RemoteInterest {
        detail: true,
        process_period_ms: Some(0),
        ..RemoteInterest::default()
    };
    send(&mut client, Message::Interest(interest)).await;
    for _ in 0..2 {
        assert!(matches!(
            receive(&mut client).await,
            Message::SourceStatus(_)
        ));
    }
    (client, task)
}

fn sync() -> Message {
    Message::SyncRequest(SyncRequest {
        tier: Tier::M1,
        after: None,
        max_rows: 2_000,
        from_ms: None,
        max_bytes: None,
    })
}

const RECENT: Message = Message::RecentRequest {
    from_ms: 0,
    to_ms: 60_000,
};

async fn started(
    reads: &mut mpsc::UnboundedReceiver<Read>,
    what: &str,
) -> oneshot::Sender<Outcome> {
    let read = timeout(DEADLINE, reads.recv())
        .await
        .expect("a history read must start")
        .unwrap();
    assert_eq!(read.what, what);
    read.finish
}

async fn expect_pong(client: &mut DuplexStream, nonce: u64) {
    send(client, Message::Ping { nonce, t0_ms: 0 }).await;
    match receive(client).await {
        Message::Pong { nonce: got, .. } => assert_eq!(got, nonce),
        other => panic!("expected the pong, got {other:?}"),
    }
}

async fn ended(task: SessionTask) -> RemoteError {
    timeout(DEADLINE, task)
        .await
        .expect("the session must end")
        .expect("join session")
        .expect_err("a session ends with its reason")
}

#[tokio::test]
async fn pongs_and_frames_arrive_while_a_history_read_is_stuck() {
    let (host, mut reads) = Host::new();
    let (mut client, _task) = viewer(&host).await;
    for (request, what) in [(sync(), "sync"), (RECENT, "recent")] {
        send(&mut client, request).await;
        let finish = started(&mut reads, what).await;

        expect_pong(&mut client, 7).await;
        host.frame(1_000, if what == "sync" { 1 } else { 2 });
        assert!(matches!(receive(&mut client).await, Message::LayoutDef(_)));
        assert!(matches!(receive(&mut client).await, Message::Live(f) if f.ts_ms == 1_000));

        assert!(finish.send(Outcome::Reply).is_ok());
        assert!(matches!(
            receive(&mut client).await,
            Message::SyncPage(_) | Message::RecentRows { .. }
        ));
    }
}

/// History replies carry no request id, so the viewer matches them by order alone.
#[tokio::test]
async fn history_is_answered_in_the_order_asked() {
    let (host, mut reads) = Host::new();
    let (mut client, _task) = viewer(&host).await;
    send(&mut client, sync()).await;
    send(&mut client, RECENT).await;
    let finish = started(&mut reads, "sync").await;
    // Both requests have reached the host once this returns.
    expect_pong(&mut client, 1).await;
    assert!(reads.try_recv().is_err(), "one history read at a time");

    assert!(finish.send(Outcome::Reply).is_ok());
    assert!(matches!(receive(&mut client).await, Message::SyncPage(_)));
    let finish = started(&mut reads, "recent").await;
    assert!(finish.send(Outcome::Reply).is_ok());
    assert!(matches!(
        receive(&mut client).await,
        Message::RecentRows { .. }
    ));
}

/// A viewer has one request outstanding. One that keeps asking is broken, and queuing for
/// it without bound would cost the host memory.
#[tokio::test]
async fn a_viewer_that_piles_up_history_requests_is_disconnected() {
    let (host, mut reads) = Host::new();
    let (mut client, task) = viewer(&host).await;
    send(&mut client, sync()).await;
    let _stuck = started(&mut reads, "sync").await;
    for _ in 0..4 {
        send(&mut client, sync()).await;
    }
    expect_pong(&mut client, 1).await;
    send(&mut client, sync()).await;
    assert!(matches!(ended(task).await, RemoteError::Protocol(_)));
}

#[tokio::test]
async fn a_failed_read_is_reported_and_the_session_goes_on() {
    let (host, mut reads) = Host::new();
    let (mut client, _task) = viewer(&host).await;
    send(&mut client, sync()).await;
    let finish = started(&mut reads, "sync").await;
    assert!(finish.send(Outcome::Fail).is_ok());
    assert!(matches!(
        receive(&mut client).await,
        Message::Error { message, .. } if message == "the disk is gone"
    ));

    send(&mut client, sync()).await;
    let finish = started(&mut reads, "sync").await;
    assert!(finish.send(Outcome::Reply).is_ok());
    assert!(matches!(receive(&mut client).await, Message::SyncPage(_)));
}

/// Otherwise the viewer would wait for a reply that never comes.
#[tokio::test]
async fn a_read_that_panics_ends_the_session() {
    let (host, mut reads) = Host::new();
    let (mut client, task) = viewer(&host).await;
    send(&mut client, sync()).await;
    let finish = started(&mut reads, "sync").await;
    assert!(finish.send(Outcome::Panic).is_ok());
    assert!(matches!(ended(task).await, RemoteError::Transport(_)));
}

/// The provider releases what the session held (a disk scan, its interest) only once
/// nothing of the session is still running.
#[tokio::test]
async fn the_provider_sees_the_session_end_after_its_last_read() {
    let (host, mut reads) = Host::new();
    let (mut client, task) = viewer(&host).await;
    send(&mut client, sync()).await;
    let finish = started(&mut reads, "sync").await;
    drop(client);
    ended(task).await;
    assert!(host.log.lock().unwrap().is_empty());

    assert!(finish.send(Outcome::Reply).is_ok());
    timeout(DEADLINE, async {
        while host.log.lock().unwrap().len() < 2 {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    })
    .await
    .expect("the session must end for the provider");
    assert_eq!(*host.log.lock().unwrap(), ["read done", "session ended"]);
}

/// A viewer that stops reading for minutes misses the oldest frames and catches up.
/// Reconnecting instead would cost it a new handshake over the same slow link.
#[tokio::test]
async fn a_viewer_that_falls_behind_catches_up_without_reconnecting() {
    let (host, _reads) = Host::new();
    let (mut client, _task) = viewer(&host).await;
    // Published without yielding, so the session sees none of them until all are there:
    // more than the bus keeps, under a new layout from the 150th on.
    for i in 1..=300 {
        host.frame(i * 1_000, if i < 150 { 1 } else { 2 });
    }

    let (mut layout, mut last, mut frames) = (None, 0, 0);
    let (mut status, mut capabilities) = (false, false);
    while last < 300_000 {
        match receive(&mut client).await {
            Message::LayoutDef(def) => layout = Some(def.layout_no),
            Message::Live(frame) => {
                assert_eq!(layout, Some(frame.layout_no), "at {}", frame.ts_ms);
                assert!(frame.ts_ms > last, "{} after {last}", frame.ts_ms);
                last = frame.ts_ms;
                frames += 1;
            }
            // Either may have been among the messages it missed.
            Message::SourceStatus(_) => status = true,
            Message::CapabilitiesChanged(_) => capabilities = true,
            other => panic!("unexpected {other:?}"),
        }
    }
    assert!((100..300).contains(&frames), "{frames} frames");
    assert!(status && capabilities, "{status} {capabilities}");
    expect_pong(&mut client, 3).await;
}

/// Process rows are most of the stream and only the newest are shown, so a slow viewer
/// gets every frame and the last process batch.
#[tokio::test]
async fn a_slow_viewer_gets_every_frame_and_only_the_newest_processes() {
    let (host, _reads) = Host::new();
    let (mut client, _task) = viewer(&host).await;
    for i in 1..=50 {
        host.processes(i * 1_000);
        host.frame(i * 1_000, 1);
    }

    let (mut frames, mut processes) = (Vec::new(), Vec::new());
    while processes.last() != Some(&50_000) || frames.last() != Some(&50_000) {
        match receive(&mut client).await {
            Message::Live(frame) => frames.push(frame.ts_ms),
            Message::LiveProcesses(batch) => processes.push(batch.ts_ms),
            Message::LayoutDef(_) => {}
            other => panic!("unexpected {other:?}"),
        }
    }
    assert_eq!(frames, (1..=50).map(|i| i * 1_000).collect::<Vec<_>>());
    assert_eq!(processes, [50_000]);
}
