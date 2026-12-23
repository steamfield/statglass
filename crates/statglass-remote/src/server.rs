//! Serves this host to remote viewers: accepts their connections, does the handshake, and
//! runs one select loop per session.

mod connection;
mod history_lane;
mod live;
mod session_log;

use crate::{RemoteError, Result, SessionScope, answering::Answering, codec, read_preface, socket};
use connection::Connection;
use history_lane::{HistoryLane, next_reply};
use live::ProcessPacing;
pub use live::{headline_metrics, headline_series};
use session_log::SessionLog;
use statglass_engine::{LiveHub, Recv, Subscriber};
use statglass_proto::{Hello, HelloAck, Message, RemoteInterest, SourceStatus, SyncRequest};
use statglass_schema::{Capabilities, SyncKinds};
use statglass_session::wire::status_to_wire;
use std::{
    convert::Infallible,
    path::PathBuf,
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
    },
    time::Duration,
};
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWrite, WriteHalf},
    sync::{mpsc, watch},
};

const HANDSHAKE_DEADLINE: Duration = Duration::from_secs(5);
const SUMMARY_PERIOD: Duration = Duration::from_secs(5);

pub trait ServerProvider: Send + Sync + 'static {
    fn hello(&self) -> Hello;
    fn live(&self) -> LiveHub;
    /// The host's capabilities now. Called on the session loop, so it must not block.
    fn capabilities(&self) -> Capabilities;
    /// Replace this session's interest. Default interest releases all collection demand.
    fn set_interest(&self, session: u64, interest: RemoteInterest);
    fn sync(&self, request: &SyncRequest, kinds: SyncKinds)
    -> std::result::Result<Message, String>;
    fn recent(&self, _from: i64, _to: i64) -> std::result::Result<Message, String> {
        Err("recent history unavailable".into())
    }
    fn status(&self) -> SourceStatus {
        status_to_wire(&self.live().status(), false)
    }
    /// Answers one remote query (D-117). Runs on the blocking pool.
    fn answer(&self, session: u64, query: statglass_proto::Query) -> statglass_proto::Answer;
    /// Admission for history jobs, including their time waiting for a worker and encoding.
    fn history_limits(&self) -> Option<&crate::history_query::limits::HistoryLimits> {
        None
    }
    /// The session ended: release what its queries hold.
    fn end_session(&self, session: u64);
    /// Where restricted connections record their device's last-seen time; `None` keeps
    /// no log (the default). Full sessions never record to it.
    fn device_seen(&self) -> Option<&crate::DeviceSeenLog> {
        None
    }
}
static NEXT_SESSION: AtomicU64 = AtomicU64::new(1);
struct Release {
    provider: Arc<dyn ServerProvider>,
    session: u64,
}
impl Drop for Release {
    fn drop(&mut self) {
        self.provider
            .set_interest(self.session, RemoteInterest::default());
        self.provider.end_session(self.session);
    }
}

pub async fn serve_metrics(
    path: PathBuf,
    provider: Arc<dyn ServerProvider>,
    mut shutdown: watch::Receiver<bool>,
) -> Result<()> {
    let listener = socket::bind_private(&path)?;
    let _cleanup = socket::SocketCleanup(path);
    let mut sessions = tokio::task::JoinSet::new();
    loop {
        tokio::select! {
            _=shutdown.changed()=>break,
            accepted=listener.accept()=>{
                accept_metrics(accepted, &provider, &mut sessions).await?;
            },
            _=sessions.join_next(),if !sessions.is_empty()=>{}
        }
    }
    sessions.abort_all();
    while sessions.join_next().await.is_some() {}
    Ok(())
}
async fn accept_metrics(
    accepted: std::io::Result<(tokio::net::UnixStream, tokio::net::unix::SocketAddr)>,
    provider: &Arc<dyn ServerProvider>,
    sessions: &mut tokio::task::JoinSet<()>,
) -> Result<()> {
    let (stream, _) = match accepted {
        Ok(connection) => connection,
        Err(error) => {
            tracing::warn!(%error, "remote metrics socket accept failed; retrying");
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
            return Ok(());
        }
    };
    if socket::same_uid(&stream).is_err() || sessions.len() >= 16 {
        return Ok(());
    }
    let provider = provider.clone();
    sessions.spawn(async move {
        // `serve_connection` logs why it ended.
        let _ = serve_connection(stream, provider).await;
    });
    Ok(())
}
/// Serves one viewer until it leaves or fails, and logs the session's start and end.
///
/// # Errors
///
/// Always returns why the session ended; a viewer that hangs up is an end of file.
pub async fn serve_connection<S: AsyncRead + AsyncWrite + Unpin + Send + 'static>(
    stream: S,
    provider: Arc<dyn ServerProvider>,
) -> Result<()> {
    let hello = provider.hello();
    let viewer = handshake(stream, &hello, &provider)
        .await
        .inspect_err(|error| {
            tracing::debug!(
                error = error as &dyn std::error::Error,
                "remote handshake failed"
            );
        })?;
    let session = NEXT_SESSION.fetch_add(1, Ordering::Relaxed);
    let log = SessionLog::start(session, viewer.scope, viewer.ack.features.len());
    let headline = headline_metrics(hello.host.info.os);
    let Err(error) = serve_viewer(viewer, provider, session, headline).await;
    log.ended(&error);
    Err(error)
}

/// A peer past the handshake.
struct Viewer<S> {
    input: mpsc::Receiver<Result<Message>>,
    reader: codec::AbortOnDrop,
    writer: WriteHalf<S>,
    scope: SessionScope,
    ack: HelloAck,
}

async fn handshake<S: AsyncRead + AsyncWrite + Unpin + Send + 'static>(
    stream: S,
    hello: &Hello,
    provider: &Arc<dyn ServerProvider>,
) -> Result<Viewer<S>> {
    let (mut reader, mut writer) = tokio::io::split(stream);
    codec::write(&mut writer, &Message::Hello(Box::new(hello.clone()))).await?;
    let (scope, ack) = tokio::time::timeout(HANDSHAKE_DEADLINE, read_ack(&mut reader))
        .await
        .map_err(|_| RemoteError::Transport("handshake deadline".into()))??;
    let Message::HelloAck(ack) = ack else {
        return Err(RemoteError::Protocol("expected HelloAck".into()));
    };
    if ack.proto_version < hello.min_compatible
        || ack.proto_version > hello.proto_version
        || !ack.features.is_subset(&hello.features)
        || !ack.features.contains("rows.stable-ids")
    {
        return Err(RemoteError::Incompatible(
            "unsupported acknowledgement/features".into(),
        ));
    }
    record_device(scope, provider).await;
    let (input, task) = codec::reader_task(reader);
    Ok(Viewer {
        input,
        reader: codec::AbortOnDrop(task),
        writer,
        scope,
        ack,
    })
}

/// Notes when a restricted device was last here. A failure costs only that note.
async fn record_device(scope: SessionScope, provider: &Arc<dyn ServerProvider>) {
    let SessionScope::Restricted { device } = scope else {
        return;
    };
    if provider.device_seen().is_none() {
        return;
    }
    let provider = provider.clone();
    let now_ms = statglass_engine::wall_ms();
    let recorded = tokio::task::spawn_blocking(move || {
        if let Some(log) = provider.device_seen() {
            log.record(device, now_ms);
        }
    })
    .await;
    if let Err(error) = recorded {
        tracing::warn!(%device, error = &error as &dyn std::error::Error, "recording device connection");
    }
}

async fn read_ack(reader: &mut (impl AsyncRead + Unpin)) -> Result<(SessionScope, Message)> {
    let (scope, prefix) = read_preface(reader).await.map_err(|error| match error {
        crate::ScopeError::Io(error) => error.into(),
        crate::ScopeError::Preface(..) => RemoteError::Protocol(error.to_string()),
    })?;
    let prefix = prefix.as_ref().map_or(&[][..], |bytes| bytes.as_slice());
    let ack = codec::read(&mut prefix.chain(reader)).await?;
    Ok((scope, ack))
}

/// Runs the session's select loop. It never waits for a provider's read: queries and
/// history run beside it and hand back encoded replies.
async fn serve_viewer<S: AsyncRead + AsyncWrite + Unpin + Send + 'static>(
    viewer: Viewer<S>,
    provider: Arc<dyn ServerProvider>,
    session: u64,
    headline: &'static [&'static str],
) -> Result<Infallible> {
    // Also held by each query and history read, so the session's end comes after them.
    let release: Arc<dyn Send + Sync> = Arc::new(Release {
        provider: provider.clone(),
        session,
    });
    let hub = provider.live();
    let bus = hub.subscribe();
    let _reader = viewer.reader;
    let mut writer = viewer.writer;
    codec::write(&mut writer, &Message::SourceStatus(provider.status())).await?;
    let kinds = SyncKinds::from_features(viewer.ack.features.iter().map(String::as_str));
    let (history, history_replies) = HistoryLane::new(provider.clone(), kinds, release.clone());
    let (answering, answers) = Answering::new(provider.clone(), session, release);
    let mut summary = tokio::time::interval(SUMMARY_PERIOD);
    summary.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    let mut sources = Sources {
        input: viewer.input,
        bus,
        answers,
        history: history_replies,
        summary,
    };
    let mut connection = Connection {
        answering,
        history,
        provider,
        hub,
        headline,
        writer,
        session,
        scope: viewer.scope,
        interest: RemoteInterest::default(),
        last_layout: None,
        processes: ProcessPacing::default(),
    };
    loop {
        let turn = tokio::select! {
            biased;
            turn = sources.next(!connection.interest.detail) => turn,
            // Process rows are most of the stream, so they only use a link nothing else
            // wants. Once this task has spent its tokio budget the sources look idle while
            // they still have messages; `consume_budget` is pending then too.
            () = tokio::task::consume_budget(), if connection.processes.is_holding() => {
                Turn::Processes
            }
        };
        connection.take(turn).await?;
    }
}

/// What the session does next.
enum Turn {
    Incoming(Option<Result<Message>>),
    Event(Recv),
    Answer(Vec<u8>),
    History(Result<Vec<u8>>),
    Summary,
    Processes,
}

/// Everything a session waits on besides its own held process batch.
struct Sources {
    input: mpsc::Receiver<Result<Message>>,
    bus: Subscriber,
    answers: mpsc::Receiver<Vec<u8>>,
    history: mpsc::Receiver<Result<Vec<u8>>>,
    summary: tokio::time::Interval,
}

impl Sources {
    /// The next turn. Unbiased, so none of several ready sources starves another. Safe to
    /// cancel, since every source is.
    async fn next(&mut self, summaries: bool) -> Turn {
        tokio::select! {
            incoming = self.input.recv() => Turn::Incoming(incoming),
            event = self.bus.recv_event() => Turn::Event(event),
            // Never closes: the session's `Answering` holds a sender.
            Some(answer) = self.answers.recv() => Turn::Answer(answer),
            reply = next_reply(&mut self.history) => Turn::History(reply),
            _ = self.summary.tick(), if summaries => Turn::Summary,
        }
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use statglass_engine::BusMsg;
    use statglass_schema::{MetricId, OsKind, SeriesKey, lock::LockExt};
    use std::sync::Mutex;
    pub(crate) struct Provider {
        hub: LiveHub,
        interests: Mutex<Vec<RemoteInterest>>,
        /// Answers finished and sessions ended, in order.
        log: Mutex<Vec<String>>,
    }
    impl ServerProvider for Provider {
        fn capabilities(&self) -> statglass_schema::Capabilities {
            self.hello().capabilities
        }
        fn hello(&self) -> Hello {
            Hello {
                proto_version: statglass_proto::PROTO_VERSION,
                min_compatible: statglass_proto::MIN_COMPATIBLE,
                app_version: "test".into(),
                host: {
                    let mut record = crate::test_support::bare_host(1, "Remote Mac", OsKind::MacOs);
                    record.info.os_version = "15".into();
                    record.info.mem_total_bytes = 1;
                    record.identity()
                },
                db_instance_uuid: uuid::Uuid::from_u128(2),
                capabilities: Capabilities::default(),
                features: statglass_proto::local_features(),
            }
        }
        fn live(&self) -> LiveHub {
            self.hub.clone()
        }
        fn set_interest(&self, _session: u64, interest: RemoteInterest) {
            self.interests.lock_ok().push(interest);
        }
        /// A slow answer naming the query, so a test can tell replies apart and see live
        /// frames pass it. A clear is slower still, so answering out of order shows.
        fn answer(&self, _session: u64, query: statglass_proto::Query) -> statglass_proto::Answer {
            let ms = if query == statglass_proto::Query::SpaceClear {
                300
            } else {
                200
            };
            std::thread::sleep(std::time::Duration::from_millis(ms));
            self.log.lock_ok().push(format!("{query:?}"));
            statglass_proto::Answer::SpacePath(format!("{query:?}"))
        }
        fn end_session(&self, _session: u64) {
            self.log.lock_ok().push("ended".into());
        }
        fn sync(
            &self,
            request: &SyncRequest,
            _kinds: SyncKinds,
        ) -> std::result::Result<Message, String> {
            Ok(Message::SyncPage(statglass_proto::SyncPage {
                tier: request.tier,
                epoch: self.hello().db_instance_uuid,
                layouts: vec![],
                rows: vec![],
                gaps: vec![],
                events: vec![],
                last_seq: request.after.map_or(0, |c| c.seq),
                more: false,
            }))
        }
    }
    pub(crate) fn provider() -> Arc<Provider> {
        Arc::new(Provider {
            hub: LiveHub::default(),
            interests: Mutex::new(vec![]),
            log: Mutex::new(vec![]),
        })
    }
    pub(crate) async fn ack(client: &mut tokio::io::DuplexStream) {
        let Message::Hello(hello) = codec::read(client).await.unwrap() else {
            panic!("expected hello")
        };
        let negotiated = statglass_proto::negotiate(
            &statglass_proto::Offer::local(statglass_proto::local_features()),
            &statglass_proto::Offer::from(&*hello),
        )
        .unwrap();
        codec::write(client, &Message::HelloAck(negotiated.ack()))
            .await
            .unwrap();
        assert!(matches!(
            codec::read(client).await.unwrap(),
            Message::SourceStatus(_)
        ));
    }
    #[tokio::test(start_paused = true)]
    async fn accept_error_backs_off_and_keeps_serving() {
        let provider: Arc<dyn ServerProvider> = provider();
        let mut sessions = tokio::task::JoinSet::new();
        let start = tokio::time::Instant::now();
        for _ in 0..2 {
            accept_metrics(
                Err(std::io::Error::from_raw_os_error(libc::EMFILE)),
                &provider,
                &mut sessions,
            )
            .await
            .unwrap();
        }
        assert_eq!(start.elapsed(), std::time::Duration::from_millis(200));
        assert!(sessions.is_empty());
    }
    #[tokio::test]
    async fn live_stream_preserves_timing_layout_and_releases_interest_on_disconnect() {
        let p = provider();
        let (mut client, server) = tokio::io::duplex(1024 * 1024);
        let pp = p.clone();
        let task = tokio::spawn(serve_connection(server, pp));
        ack(&mut client).await;
        let interest = RemoteInterest {
            detail: true,
            process_period_ms: Some(2000),
            gpu_processes: true,
            ..Default::default()
        };
        codec::write(&mut client, &Message::Interest(interest.clone()))
            .await
            .unwrap();
        assert!(matches!(
            codec::read(&mut client).await.unwrap(),
            Message::SourceStatus(_)
        ));
        let layout = Arc::new(statglass_engine::FrameLayout {
            layout_no: 7,
            series: vec![SeriesKey::bare(MetricId::from_static("cpu.total"))].into(),
        });
        p.hub
            .publish(BusMsg::Frame(Arc::new(statglass_engine::LiveFrame {
                ts_ms: 123000,
                interval_ms: 5000,
                timeline: 3,
                layout,
                values: vec![41.0].into(),
                held: vec![41.0].into(),
                holds: vec![12500].into(),
            })));
        let layout = codec::read(&mut client).await.unwrap();
        assert!(matches!(layout,Message::LayoutDef(l) if l.layout_no==7));
        let frame = codec::read(&mut client).await.unwrap();
        assert!(
            matches!(frame,Message::Live(f) if f.timeline==3 && f.interval_ms==5000 && f.holds==vec![12500] && f.values==vec![41.0])
        );
        assert_eq!(p.interests.lock_ok().last(), Some(&interest));
        drop(client);
        assert!(task.await.unwrap().is_err());
        assert_eq!(
            p.interests.lock_ok().last(),
            Some(&RemoteInterest::default())
        );
    }
    /// The frame is larger than the link's buffer, so the session is stuck writing it with
    /// the batch held when the viewer changes its mind.
    #[tokio::test(start_paused = true)]
    async fn losing_interest_in_processes_drops_the_held_batch() {
        for change in [
            Message::Interest(RemoteInterest::default()),
            Message::Unsubscribe,
        ] {
            let p = provider();
            let (mut client, server) = tokio::io::duplex(16 * 1024);
            let _task = tokio::spawn(serve_connection(server, p.clone()));
            ack(&mut client).await;
            let interest = RemoteInterest {
                detail: true,
                process_period_ms: Some(0),
                ..Default::default()
            };
            codec::write(&mut client, &Message::Interest(interest))
                .await
                .unwrap();
            assert!(matches!(
                codec::read(&mut client).await.unwrap(),
                Message::SourceStatus(_)
            ));
            p.hub.publish(BusMsg::Processes(Arc::new(
                statglass_engine::ProcessBatch {
                    ts_ms: 1,
                    rows: vec![],
                    gpu_span_ms: None,
                },
            )));
            p.hub
                .publish(BusMsg::Frame(Arc::new(statglass_engine::LiveFrame {
                    ts_ms: 2,
                    interval_ms: 1000,
                    timeline: 0,
                    layout: Arc::new(statglass_engine::FrameLayout {
                        layout_no: 1,
                        series: vec![].into(),
                    }),
                    values: vec![0.1; 32 * 1024].into(),
                    held: vec![].into(),
                    holds: vec![].into(),
                })));
            assert!(matches!(
                codec::read(&mut client).await.unwrap(),
                Message::LayoutDef(_)
            ));
            codec::write(&mut client, &change).await.unwrap();
            codec::write(&mut client, &Message::Ping { nonce: 1, t0_ms: 0 })
                .await
                .unwrap();
            assert!(matches!(
                codec::read(&mut client).await.unwrap(),
                Message::Live(_)
            ));
            loop {
                match codec::read(&mut client).await.unwrap() {
                    Message::SourceStatus(_) => {}
                    Message::Pong { nonce: 1, .. } => break,
                    other => panic!("unexpected {other:?}"),
                }
            }
            // A second round trip: a batch still held is written before this pong.
            codec::write(&mut client, &Message::Ping { nonce: 2, t0_ms: 0 })
                .await
                .unwrap();
            assert!(matches!(
                codec::read(&mut client).await.unwrap(),
                Message::Pong { nonce: 2, .. }
            ));
        }
    }
    #[tokio::test(start_paused = true)]
    async fn a_host_summary_goes_out_every_five_seconds_until_a_viewer_wants_detail() {
        let p = provider();
        p.hub
            .publish(BusMsg::Frame(Arc::new(statglass_engine::LiveFrame {
                ts_ms: 123000,
                interval_ms: 1000,
                timeline: 3,
                layout: Arc::new(statglass_engine::FrameLayout {
                    layout_no: 7,
                    series: vec![SeriesKey::bare(MetricId::from_static("cpu.total"))].into(),
                }),
                values: vec![41.0].into(),
                held: vec![41.0].into(),
                holds: vec![2500].into(),
            })));
        let (mut client, server) = tokio::io::duplex(1024 * 1024);
        let task = tokio::spawn(serve_connection(server, p));
        ack(&mut client).await;
        let connected = tokio::time::Instant::now();
        let mut sent = Vec::new();
        for _ in 0..3 {
            let next = tokio::time::timeout(Duration::from_secs(30), codec::read(&mut client))
                .await
                .expect("summaries keep coming");
            let Message::HostSummary(summary) = next.unwrap() else {
                panic!("expected a host summary")
            };
            assert!(summary.online);
            assert_eq!(summary.ts_ms, 123000);
            sent.push(connected.elapsed());
        }
        assert_eq!(sent, [0, 5, 10].map(Duration::from_secs));

        codec::write(
            &mut client,
            &Message::Interest(RemoteInterest {
                detail: true,
                ..Default::default()
            }),
        )
        .await
        .unwrap();
        let watched_until = tokio::time::Instant::now() + Duration::from_secs(30);
        let mut received = Vec::new();
        while let Ok(message) =
            tokio::time::timeout_at(watched_until, codec::read(&mut client)).await
        {
            received.push(message.unwrap());
        }
        assert!(
            matches!(
                received[..],
                [
                    Message::SourceStatus(_),
                    Message::LayoutDef(_),
                    Message::Live(_)
                ]
            ),
            "{received:?}"
        );
        task.abort();
    }
    /// Queries answer off the session loop: a ping sent after them comes back first, each
    /// reply carries its request's id, and one past the in-flight cap is refused at once.
    #[tokio::test]
    async fn queries_reply_by_id_without_blocking_the_session() {
        let (mut client, server) = tokio::io::duplex(1024 * 1024);
        let task = tokio::spawn(serve_connection(server, provider()));
        ack(&mut client).await;
        for id in 0..=crate::answering::MAX_IN_FLIGHT as u32 {
            let query = statglass_proto::Query::SpaceSubtree {
                report: id,
                node: None,
            };
            codec::write(&mut client, &Message::Request { id, query })
                .await
                .unwrap();
        }
        codec::write(&mut client, &Message::Ping { nonce: 9, t0_ms: 0 })
            .await
            .unwrap();
        let busy = crate::answering::MAX_IN_FLIGHT as u32;
        assert!(matches!(
            codec::read(&mut client).await.unwrap(),
            Message::Reply { id, answer: statglass_proto::Answer::Error { .. } } if id == busy
        ));
        assert!(matches!(
            codec::read(&mut client).await.unwrap(),
            Message::Pong { nonce: 9, .. }
        ));
        let mut answered = Vec::new();
        for _ in 0..crate::answering::MAX_IN_FLIGHT {
            let Message::Reply {
                id,
                answer: statglass_proto::Answer::SpacePath(text),
            } = codec::read(&mut client).await.unwrap()
            else {
                panic!("expected a reply")
            };
            assert!(text.contains(&format!("report: {id},")), "{id}: {text}");
            answered.push(id);
        }
        answered.sort_unstable();
        assert_eq!(
            answered,
            (0..crate::answering::MAX_IN_FLIGHT as u32).collect::<Vec<_>>()
        );
        task.abort();
    }
    /// A session's start, cancel and clear are answered in the order sent, and the session
    /// ends for the provider only after the queries it sent are answered, so a scan that
    /// starts after the connection dropped is still released.
    #[tokio::test]
    async fn state_changes_answer_in_order_and_end_the_session_last() {
        let p = provider();
        let (mut client, server) = tokio::io::duplex(1024 * 1024);
        let task = tokio::spawn(serve_connection(server, p.clone()));
        ack(&mut client).await;
        let start = statglass_proto::Query::SpaceStart {
            volume: "/".into(),
            include: vec![],
        };
        for (id, query) in [statglass_proto::Query::SpaceClear, start.clone()]
            .into_iter()
            .enumerate()
        {
            let id = id as u32;
            codec::write(&mut client, &Message::Request { id, query })
                .await
                .unwrap();
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        drop(client);
        assert!(task.await.unwrap().is_err());
        crate::test_support::eventually("the session to end", crate::test_support::WAIT, || {
            p.log.lock_ok().contains(&"ended".to_string())
        })
        .await;
        assert_eq!(
            *p.log.lock_ok(),
            [
                format!("{:?}", statglass_proto::Query::SpaceClear),
                format!("{start:?}"),
                "ended".to_string()
            ]
        );
    }
    #[tokio::test]
    async fn server_answers_ping_and_history_on_same_connection() {
        let p = provider();
        let (mut client, server) = tokio::io::duplex(1024 * 1024);
        let task = tokio::spawn(serve_connection(server, p));
        ack(&mut client).await;
        codec::write(
            &mut client,
            &Message::Ping {
                nonce: 42,
                t0_ms: 7,
            },
        )
        .await
        .unwrap();
        assert!(matches!(
            codec::read(&mut client).await.unwrap(),
            Message::Pong {
                nonce: 42,
                t0_ms: 7,
                ..
            }
        ));
        codec::write(
            &mut client,
            &Message::SyncRequest(SyncRequest {
                tier: statglass_schema::Tier::S10,
                after: None,
                max_rows: u32::MAX,
                from_ms: Some(0),
                max_bytes: Some(u32::MAX),
            }),
        )
        .await
        .unwrap();
        assert!(
            matches!(codec::read(&mut client).await.unwrap(),Message::SyncPage(page) if page.tier==statglass_schema::Tier::S10&&!page.more)
        );
        drop(client);
        let _ = task.await;
    }
    #[tokio::test]
    async fn rejects_incompatible_features_before_any_interest() {
        let p = provider();
        let (mut client, server) = tokio::io::duplex(1024 * 1024);
        let pp = p.clone();
        let task = tokio::spawn(serve_connection(server, pp));
        let _ = codec::read(&mut client).await.unwrap();
        codec::write(
            &mut client,
            &Message::HelloAck(statglass_proto::HelloAck {
                proto_version: 1,
                features: Default::default(),
            }),
        )
        .await
        .unwrap();
        assert!(matches!(
            task.await.unwrap(),
            Err(RemoteError::Incompatible(_))
        ));
        assert!(p.interests.lock_ok().is_empty());
    }
}
