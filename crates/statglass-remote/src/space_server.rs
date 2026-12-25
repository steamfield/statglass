//! Serves disk space queries, and nothing else, on one stream (D-170): what the agent runs
//! as root for a sudo scan.
use crate::host_queries::SpaceAccess;
use crate::{Result, ServerProvider, serve_connection};
use statglass_engine::LiveHub;
use statglass_engine::disk_space::SpaceService;
use statglass_proto::{Answer, Hello, Message, QUERY_FEATURE, Query, RemoteInterest, SyncRequest};
use statglass_schema::{Capabilities, HostRecord, SyncKinds};
use std::io;
use std::pin::Pin;
use std::sync::Arc;
use std::task::{Context, Poll};
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};
use tokio::time::{Instant, Sleep};

/// What a space session offers in its handshake: row ids, which every session needs, and
/// queries. Leaving out history and live data keeps a controller from asking for them.
const FEATURES: [&str; 2] = ["rows.stable-ids", QUERY_FEATURE];

/// Serves one viewer as `host` until it leaves, fails or sends nothing for `silence`. A scan
/// it started stops with the session. Every query but the disk space ones is refused.
///
/// # Errors
///
/// Always returns why the session ended; a viewer that hangs up is an end of file, and one
/// that fell silent is an I/O error of kind `TimedOut`.
pub async fn serve_space<S: AsyncRead + AsyncWrite + Unpin + Send + 'static>(
    stream: S,
    host: HostRecord,
    service: Arc<SpaceService>,
    silence: Duration,
) -> Result<()> {
    let (input, output) = tokio::io::split(stream);
    let stream = tokio::io::join(SilenceLimit::new(input, silence), output);
    let provider = SpaceProvider {
        host,
        hub: LiveHub::default(),
        space: SpaceAccess::new(service),
    };
    serve_connection(stream, Arc::new(provider)).await
}

/// A host with a disk space service and nothing else: no live data, history or alert rules.
struct SpaceProvider {
    host: HostRecord,
    /// Never published to; the session loop reads its live data from one.
    hub: LiveHub,
    space: SpaceAccess,
}

impl ServerProvider for SpaceProvider {
    fn hello(&self) -> Hello {
        Hello {
            proto_version: statglass_proto::PROTO_VERSION,
            min_compatible: statglass_proto::MIN_COMPATIBLE,
            app_version: env!("CARGO_PKG_VERSION").into(),
            host: self.host.identity(),
            db_instance_uuid: uuid::Uuid::nil(),
            capabilities: self.capabilities(),
            features: FEATURES.map(str::to_owned).into(),
        }
    }

    fn live(&self) -> LiveHub {
        self.hub.clone()
    }

    fn capabilities(&self) -> Capabilities {
        Capabilities::default()
    }

    /// Nothing is collected here, so interest in live data changes nothing.
    fn set_interest(&self, _session: u64, _interest: RemoteInterest) {}

    fn sync(&self, _: &SyncRequest, _: SyncKinds) -> std::result::Result<Message, String> {
        Err("a disk space session has no history".into())
    }

    fn answer(&self, session: u64, query: Query) -> Answer {
        self.space.answer(session, query)
    }

    fn end_session(&self, session: u64) {
        self.space.release(session);
    }
}

/// A reader that fails with `TimedOut` once no bytes have arrived for `silence`. It times
/// what the viewer sends and nothing else, so the session's own work and replies never keep
/// a dead connection open.
struct SilenceLimit<R> {
    input: R,
    silence: Duration,
    deadline: Pin<Box<Sleep>>,
}

impl<R> SilenceLimit<R> {
    fn new(input: R, silence: Duration) -> Self {
        Self {
            input,
            silence,
            deadline: Box::pin(tokio::time::sleep(silence)),
        }
    }
}

impl<R: AsyncRead + Unpin> AsyncRead for SilenceLimit<R> {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        if let Poll::Ready(read) = Pin::new(&mut self.input).poll_read(cx, buf) {
            let deadline = Instant::now() + self.silence;
            self.deadline.as_mut().reset(deadline);
            return Poll::Ready(read);
        }
        self.deadline.as_mut().poll(cx).map(|()| {
            let message = format!("the viewer sent nothing for {:?}", self.silence);
            Err(io::Error::new(io::ErrorKind::TimedOut, message))
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::{WAIT, bare_host, eventually};
    use crate::{RemoteError, codec};
    use statglass_proto::{ErrorCode, HistoryQuery, Offer, RecentSamplesQuery};
    use statglass_schema::disk_space::{SpacePhase, SpaceScanStatus};
    use statglass_schema::{OsKind, Tier, durable_usage, usage};
    use tokio::io::DuplexStream;
    use tokio::task::JoinHandle;

    const SILENCE: Duration = Duration::from_secs(90);

    /// A viewer past the handshake, and the session serving it.
    struct Viewer {
        stream: DuplexStream,
        session: JoinHandle<Result<()>>,
        hello: Hello,
    }

    impl Viewer {
        async fn connect(service: Arc<SpaceService>) -> Self {
            let (mut stream, server) = tokio::io::duplex(64 * 1024);
            let host = bare_host(7, "Server", OsKind::Linux);
            let session = tokio::spawn(serve_space(server, host, service, SILENCE));
            let Message::Hello(hello) = codec::read(&mut stream).await.unwrap() else {
                panic!("expected Hello")
            };
            let ack = statglass_proto::negotiate(
                &Offer::local(statglass_proto::local_features()),
                &Offer::from(&*hello),
            )
            .unwrap()
            .ack();
            let mut viewer = Self {
                stream,
                session,
                hello: *hello,
            };
            viewer.send(Message::HelloAck(ack)).await;
            assert!(matches!(viewer.next().await, Message::SourceStatus(_)));
            viewer
        }

        async fn send(&mut self, message: Message) {
            codec::write(&mut self.stream, &message).await.unwrap();
        }

        async fn next(&mut self) -> Message {
            codec::read(&mut self.stream).await.unwrap()
        }

        async fn ask(&mut self, query: Query) -> Answer {
            self.send(Message::Request { id: 3, query }).await;
            match self.next().await {
                Message::Reply { id: 3, answer } => answer,
                other => panic!("expected the reply, got {other:?}"),
            }
        }

        async fn ping(&mut self) {
            self.send(Message::Ping { nonce: 5, t0_ms: 9 }).await;
            let pong = self.next().await;
            assert!(
                matches!(
                    pong,
                    Message::Pong {
                        nonce: 5,
                        t0_ms: 9,
                        ..
                    }
                ),
                "{pong:?}"
            );
        }

        /// Starts a scan of `service`'s one volume.
        async fn scan(&mut self, service: &SpaceService) -> SpaceScanStatus {
            let start = Query::SpaceStart {
                volume: service.volumes().remove(0).mount,
                include: Vec::new(),
            };
            match self.ask(start).await {
                Answer::SpaceStatus(status) => status,
                other => panic!("expected a status, got {other:?}"),
            }
        }
    }

    /// A service whose only volume is a small folder, kept while the test runs.
    fn folder_service() -> (tempfile::TempDir, Arc<SpaceService>) {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("file.bin"), [1u8; 4096]).unwrap();
        let service = Arc::new(SpaceService::folder(dir.path().to_path_buf()));
        (dir, service)
    }

    #[tokio::test]
    async fn a_space_session_answers_as_its_host_from_the_service() {
        let (_dir, service) = folder_service();
        let mut viewer = Viewer::connect(service.clone()).await;
        assert_eq!(
            viewer.hello.host,
            bare_host(7, "Server", OsKind::Linux).identity()
        );
        assert_eq!(
            viewer.ask(Query::SpaceVolumes).await,
            Answer::SpaceVolumes(service.volumes())
        );
        let report = viewer.scan(&service).await.report_id.unwrap();
        eventually("the scan", WAIT, || {
            service.status().phase == SpacePhase::Done
        })
        .await;
        let Answer::SpaceReport(Some(finished)) = viewer.ask(Query::SpaceReport).await else {
            panic!("expected the report")
        };
        assert_eq!(finished.id, report);
        let Answer::SpaceFiles(files) = viewer.ask(Query::SpaceLargestFiles { report }).await
        else {
            panic!("expected files")
        };
        assert_eq!(files.len(), 1);
    }

    #[tokio::test]
    async fn a_space_session_refuses_every_query_that_is_not_about_disk_space() {
        let (_dir, service) = folder_service();
        let mut viewer = Viewer::connect(service).await;
        let host = viewer.hello.host.id;
        for query in [
            Query::History(HistoryQuery {
                series: Vec::new(),
                from_ms: 0,
                to_ms: None,
                max_points: 10,
                events_for: None,
            }),
            Query::AlertRules,
            Query::SetAlertRules {
                base_revision: 0,
                rules: Vec::new(),
                keep: Vec::new(),
            },
            Query::NetworkAddresses,
            Query::RecentSamples(RecentSamplesQuery {
                series: Vec::new(),
                since_ms: 0,
            }),
            Query::UsageByApp {
                from_ms: 0,
                to_ms: 1,
                by: usage::UsageKey::Cpu,
                limit: 1,
            },
            Query::HistoricalUsage(durable_usage::HistoricalUsageRequest {
                host,
                from_ms: 0,
                to_ms: 60_000,
                by: durable_usage::HistoricalUsageMetric::Cpu,
                app_names: Vec::new(),
            }),
            Query::UsageProcesses(durable_usage::UsageProcessRequest {
                host,
                from_ms: 0,
                to_ms: 60_000,
                app_name: "a".into(),
                by: durable_usage::HistoricalUsageMetric::Cpu,
                page_size: 1,
                cursor: None,
            }),
            Query::Unknown,
        ] {
            let answer = viewer.ask(query.clone()).await;
            assert!(
                matches!(
                    answer,
                    Answer::Error {
                        code: ErrorCode::Unsupported,
                        ..
                    }
                ),
                "{query:?}: {answer:?}"
            );
        }
    }

    #[tokio::test]
    async fn asking_for_live_data_or_history_gets_neither_and_keeps_the_session() {
        let (_dir, service) = folder_service();
        let mut viewer = Viewer::connect(service).await;
        viewer
            .send(Message::Interest(RemoteInterest {
                detail: true,
                process_period_ms: Some(1000),
                ..Default::default()
            }))
            .await;
        let status = viewer.next().await;
        assert!(
            matches!(&status, Message::SourceStatus(s) if !s.history_available),
            "{status:?}"
        );
        let sync = Message::SyncRequest(SyncRequest {
            tier: Tier::S10,
            after: None,
            max_rows: 10,
            from_ms: None,
            max_bytes: None,
        });
        let recent = Message::RecentRequest {
            from_ms: 0,
            to_ms: 1,
        };
        for request in [sync, recent] {
            viewer.send(request).await;
            let refusal = viewer.next().await;
            assert!(matches!(refusal, Message::Error { .. }), "{refusal:?}");
        }
        assert!(matches!(
            viewer.ask(Query::SpaceVolumes).await,
            Answer::SpaceVolumes(_)
        ));
    }

    #[tokio::test]
    async fn a_scan_stops_and_its_report_goes_when_the_stream_closes() {
        let (_dir, service) = folder_service();
        let mut viewer = Viewer::connect(service.clone()).await;
        assert!(viewer.scan(&service).await.report_id.is_some());
        assert_ne!(service.status().phase, SpacePhase::Idle);
        drop(viewer.stream);
        let ended = viewer.session.await.unwrap();
        assert!(
            matches!(&ended, Err(RemoteError::Io(io)) if io.kind() == io::ErrorKind::UnexpectedEof),
            "{ended:?}"
        );
        eventually("the scan to be dropped", WAIT, || {
            service.status().phase == SpacePhase::Idle
        })
        .await;
    }

    #[tokio::test(start_paused = true)]
    async fn a_viewer_that_falls_silent_after_starting_a_scan_ends_the_session() {
        let (_dir, service) = folder_service();
        let mut viewer = Viewer::connect(service.clone()).await;
        viewer.scan(&service).await;
        // Past the limit in all, but never silent for that long.
        for _ in 0..8 {
            tokio::time::sleep(Duration::from_secs(15)).await;
            viewer.ping().await;
        }
        let silent_since = Instant::now();
        let ended = tokio::time::timeout(2 * SILENCE, viewer.session)
            .await
            .expect("silence must end the session")
            .unwrap();
        assert_eq!(silent_since.elapsed(), SILENCE);
        assert!(
            matches!(&ended, Err(RemoteError::Io(io)) if io.kind() == io::ErrorKind::TimedOut),
            "{ended:?}"
        );
        eventually("the scan to be dropped", WAIT, || {
            service.status().phase == SpacePhase::Idle
        })
        .await;
    }
}
