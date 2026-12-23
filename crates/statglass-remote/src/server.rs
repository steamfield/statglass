use crate::{RemoteError, Result, SessionScope, codec, read_preface, socket};
use statglass_engine::{BusMsg, LiveHub, ProcessSample};
use statglass_proto::{Hello, Message, RemoteInterest, SourceStatus, SyncRequest, WireProcess};
use statglass_schema::{OsKind, SyncKinds};
use statglass_session::wire::status_to_wire;
use std::{
    path::PathBuf,
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
    },
    time::Duration,
};
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWrite},
    sync::watch,
};

pub trait ServerProvider: Send + Sync + 'static {
    fn hello(&self) -> Hello;
    fn live(&self) -> LiveHub;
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
        if let Err(error) = serve_connection(stream, provider).await {
            tracing::debug!(%error, "remote session closed");
        }
    });
    Ok(())
}
pub async fn serve_connection<S: AsyncRead + AsyncWrite + Unpin + Send + 'static>(
    stream: S,
    provider: Arc<dyn ServerProvider>,
) -> Result<()> {
    let (mut reader, mut writer) = tokio::io::split(stream);
    let hello = provider.hello();
    codec::write(&mut writer, &Message::Hello(Box::new(hello.clone()))).await?;
    let (scope, ack) = tokio::time::timeout(Duration::from_secs(5), read_ack(&mut reader))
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
    if let SessionScope::Restricted { device } = scope
        && provider.device_seen().is_some()
    {
        let provider = provider.clone();
        let now_ms = statglass_engine::wall_ms();
        if let Err(error) = tokio::task::spawn_blocking(move || {
            if let Some(log) = provider.device_seen() {
                log.record(device, now_ms);
            }
        })
        .await
        {
            tracing::warn!(%device, error = &error as &dyn std::error::Error, "recording device connection");
        }
    }
    let kinds = SyncKinds::from_features(ack.features.iter().map(String::as_str));
    let session = NEXT_SESSION.fetch_add(1, Ordering::Relaxed);
    // Also held by each query being answered, so the session's end comes after them.
    let release: Arc<dyn Send + Sync> = Arc::new(Release {
        provider: provider.clone(),
        session,
    });
    let hub = provider.live();
    let mut bus = hub.subscribe();
    let (mut input, task) = codec::reader_task(reader);
    let _reader = codec::AbortOnDrop(task);
    let interest = RemoteInterest::default();
    let mut summary = tokio::time::interval(Duration::from_secs(5));
    summary.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    let last_layout = None;
    let last_process = tokio::time::Instant::now() - Duration::from_secs(3600);
    codec::write(&mut writer, &Message::SourceStatus(provider.status())).await?;
    let headline = headline_metrics(hello.host.info.os);
    let (answering, mut replies) =
        crate::answering::Answering::new(provider.clone(), session, release);
    let mut connection = Connection {
        answering,
        provider,
        hub,
        headline,
        writer,
        session,
        kinds,
        scope,
        interest,
        last_layout,
        last_process,
    };
    loop {
        tokio::select! {
            incoming = input.recv() => connection.incoming(incoming).await?,
            event = bus.recv_event() => connection.event(event).await?,
            Some(reply) = replies.recv() => {
                connection.answering.finished();
                codec::write_frame(&mut connection.writer, &reply).await?;
            }
            _ = summary.tick(), if !connection.interest.detail => connection.summary().await?,
        }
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

struct Connection<W> {
    answering: crate::answering::Answering,
    provider: Arc<dyn ServerProvider>,
    hub: LiveHub,
    headline: &'static [&'static str],
    writer: W,
    session: u64,
    kinds: SyncKinds,
    scope: SessionScope,
    interest: RemoteInterest,
    last_layout: Option<u32>,
    last_process: tokio::time::Instant,
}
impl<W: AsyncWrite + Unpin> Connection<W> {
    async fn incoming(&mut self, incoming: Option<Result<Message>>) -> Result<()> {
        let message = incoming.ok_or_else(|| RemoteError::Transport("peer closed".into()))??;
        match message {
            Message::Interest(next) => {
                self.interest = next;
                self.provider
                    .set_interest(self.session, self.interest.clone());
                codec::write(
                    &mut self.writer,
                    &Message::SourceStatus(self.provider.status()),
                )
                .await?;
                if self.interest.detail
                    && let Some(frame) = self.hub.latest_frame()
                {
                    send_frame(&mut self.writer, &frame, &mut self.last_layout).await?;
                }
            }
            Message::Subscribe { tiers } => {
                self.interest.detail = tiers.contains(&statglass_proto::LiveTier::Live1s);
                self.provider
                    .set_interest(self.session, self.interest.clone());
            }
            Message::Unsubscribe => {
                self.interest = RemoteInterest::default();
                self.provider
                    .set_interest(self.session, self.interest.clone());
            }
            Message::Ping { nonce, t0_ms } => {
                codec::write(
                    &mut self.writer,
                    &Message::Pong {
                        nonce,
                        t0_ms,
                        t_remote_ms: statglass_engine::wall_ms(),
                    },
                )
                .await?
            }
            Message::SyncRequest(mut request) => {
                request.max_rows = request.max_rows.clamp(1, 2000);
                request.max_bytes = Some(
                    request
                        .max_bytes
                        .unwrap_or(16 * 1024)
                        .clamp(1024, 256 * 1024),
                );
                let p = self.provider.clone();
                let kinds = self.kinds;
                let result = tokio::task::spawn_blocking(move || p.sync(&request, kinds))
                    .await
                    .map_err(|e| RemoteError::Transport(e.to_string()))?;
                let reply = result.unwrap_or_else(|message| Message::Error {
                    code: statglass_proto::ErrorCode::Internal,
                    message,
                });
                if statglass_proto::encode_message(&reply)?.len() > 256 * 1024 {
                    return Err(RemoteError::Protocol(
                        "history provider exceeded page limit".into(),
                    ));
                }
                codec::write(&mut self.writer, &reply).await?;
            }
            Message::RecentRequest { from_ms, to_ms } => {
                let p = self.provider.clone();
                let reply = tokio::task::spawn_blocking(move || {
                    p.recent(from_ms.max(to_ms.saturating_sub(300_000)), to_ms)
                })
                .await
                .map_err(|e| RemoteError::Transport(e.to_string()))?
                .unwrap_or_else(|message| Message::Error {
                    code: statglass_proto::ErrorCode::Internal,
                    message,
                });
                let reply =
                    if statglass_proto::encode_message(&reply)?.len() > codec::MAX_WIRE_BYTES {
                        Message::Error {
                            code: statglass_proto::ErrorCode::Internal,
                            message: "recent history snapshot exceeds transport limit".into(),
                        }
                    } else {
                        reply
                    };
                codec::write(&mut self.writer, &reply).await?;
            }
            Message::Request { id, query } => self.request(id, query).await?,
            Message::Unknown => {}
            _ => {
                return Err(RemoteError::Protocol(
                    "unexpected controller message".into(),
                ));
            }
        }
        Ok(())
    }
    /// Answers off the session loop, so a slow query never holds back live frames.
    async fn request(&mut self, id: u32, query: statglass_proto::Query) -> Result<()> {
        if !self.scope.allows(&query) {
            return codec::write(
                &mut self.writer,
                &Message::Reply {
                    id,
                    answer: statglass_proto::Answer::Error {
                        code: statglass_proto::ErrorCode::Unsupported,
                        message: "query unavailable in a restricted session".into(),
                    },
                },
            )
            .await;
        }
        match self.answering.start(id, query) {
            Some(busy) => codec::write(&mut self.writer, &busy).await,
            None => Ok(()),
        }
    }
    async fn event(&mut self, event: statglass_engine::Recv) -> Result<()> {
        match event {
            statglass_engine::Recv::Msg(BusMsg::Frame(frame)) if self.interest.detail => {
                send_frame(&mut self.writer, &frame, &mut self.last_layout).await?
            }
            statglass_engine::Recv::Msg(BusMsg::Caps(caps)) => {
                codec::write(
                    &mut self.writer,
                    &Message::CapabilitiesChanged((*caps).clone()),
                )
                .await?
            }
            statglass_engine::Recv::Msg(BusMsg::Status(_)) => {
                codec::write(
                    &mut self.writer,
                    &Message::SourceStatus(self.provider.status()),
                )
                .await?
            }
            statglass_engine::Recv::Msg(BusMsg::Processes(batch))
                if self.interest.process_period_ms.is_some() =>
            {
                let period = self.interest.process_period_ms.unwrap_or(1000);
                if self.last_process.elapsed() >= Duration::from_millis(u64::from(period)) {
                    if batch.rows.len() > 32768 {
                        return Err(RemoteError::Protocol("too many process rows".into()));
                    }
                    codec::write(
                        &mut self.writer,
                        &Message::LiveProcesses(statglass_proto::LiveProcesses {
                            ts_ms: batch.ts_ms,
                            rows: batch.rows.iter().map(process_to_wire).collect(),
                            gpu_span_ms: batch.gpu_span_ms,
                        }),
                    )
                    .await?;
                    self.last_process = tokio::time::Instant::now();
                }
            }
            statglass_engine::Recv::Lagged(_) => {
                return Err(RemoteError::Transport(
                    "viewer fell behind live stream".into(),
                ));
            }
            statglass_engine::Recv::Closed => {
                return Err(RemoteError::Transport("engine stopped".into()));
            }
            _ => {}
        }
        Ok(())
    }
    async fn summary(&mut self) -> Result<()> {
        if let Some(frame) = self.hub.latest_frame() {
            codec::write(
                &mut self.writer,
                &Message::HostSummary(statglass_proto::HostSummary {
                    ts_ms: frame.ts_ms,
                    online: true,
                    headline: frame
                        .layout
                        .series
                        .iter()
                        .cloned()
                        .zip(frame.held.iter().copied())
                        .filter(|(key, _)| headline_series(self.headline, key))
                        .collect(),
                }),
            )
            .await?;
        }
        Ok(())
    }
}

/// The metrics a `HostSummary` carries for a host on `os`, so a controller's host list
/// stays current while no window shows that host in detail.
pub fn headline_metrics(os: OsKind) -> &'static [&'static str] {
    const MAC: &[&str] = &[
        "cpu.total",
        "cpu.loadavg",
        "mem.pressure_level",
        "mem.psi",
        "disk.used",
        "disk.free",
        "disk.total",
        "net.rx_total",
        "net.tx_total",
        "mem.used",
        "mem.pressure",
        "gpu.util",
        "thermal.hottest",
        "net.rx",
        "net.tx",
        "disk.read",
        "disk.write",
    ];
    match os {
        OsKind::MacOs | OsKind::Linux | OsKind::Unknown => MAC,
    }
}

pub fn headline_series(metrics: &[&str], key: &statglass_schema::SeriesKey) -> bool {
    metrics.contains(&key.metric.as_str())
        && match key.metric.as_str() {
            "cpu.loadavg" => key.labels.get("window") == Some("1"),
            "mem.psi" => key.labels.get("stall") == Some("some"),
            "disk.used" | "disk.free" | "disk.total" => key.labels.get("vol") == Some("/"),
            _ => true,
        }
}

async fn send_frame<W: AsyncWrite + Unpin>(
    writer: &mut W,
    frame: &statglass_engine::LiveFrame,
    last: &mut Option<u32>,
) -> Result<()> {
    if *last != Some(frame.layout.layout_no) {
        codec::write(
            writer,
            &Message::LayoutDef(statglass_proto::WireLayout {
                layout_no: frame.layout.layout_no,
                series: frame.layout.series.to_vec(),
            }),
        )
        .await?;
        *last = Some(frame.layout.layout_no);
    }
    codec::write(
        writer,
        &Message::Live(statglass_proto::LiveFrame {
            ts_ms: frame.ts_ms,
            layout_no: frame.layout.layout_no,
            values: frame.values.to_vec(),
            held: frame.held.to_vec(),
            holds: frame.holds.to_vec(),
            interval_ms: frame.interval_ms,
            timeline: frame.timeline,
        }),
    )
    .await
}
fn process_to_wire(p: &ProcessSample) -> WireProcess {
    WireProcess {
        pid: p.pid,
        start_time_us: p.start_time_us,
        name: p.name.to_string(),
        cpu_pct: p.cpu_pct,
        mem_bytes: p.mem_bytes,
        compressed_bytes: p.compressed_bytes,
        threads: p.threads,
        idle_wakeups_per_s: p.idle_wakeups_per_s,
        energy: p.energy,
        disk_read_bps: p.disk_read_bps,
        disk_write_bps: p.disk_write_bps,
        user: p.user.to_string(),
        net_rx_bps: p.net_rx_bps,
        net_tx_bps: p.net_tx_bps,
        gpu_pct: p.gpu_pct,
        ports: p.ports.as_ref().map(|p| p.to_vec()),
        interval_s: p.interval_s,
        energy_j: p.energy_j,
        app: p.app.as_ref().map(ToString::to_string),
        app_main: p.app_main,
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use statglass_schema::{Capabilities, MetricId, OsKind, SeriesKey, lock::LockExt};
    use std::sync::Mutex;
    pub(crate) struct Provider {
        hub: LiveHub,
        interests: Mutex<Vec<RemoteInterest>>,
        /// Answers finished and sessions ended, in order.
        log: Mutex<Vec<String>>,
    }
    impl ServerProvider for Provider {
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
    async fn ack(client: &mut tokio::io::DuplexStream) {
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

#[cfg(test)]
mod headline_tests {
    use super::*;
    use statglass_schema::{Catalog, SeriesKey};
    #[test]
    fn headline_metrics_carry_host_vitals_and_only_the_boot_volume() {
        for os in [OsKind::MacOs, OsKind::Linux] {
            let metrics = headline_metrics(os);
            for key in [
                "cpu.loadavg{window=1}",
                "mem.pressure_level",
                "mem.psi{stall=some}",
                "disk.used{vol=/}",
                "disk.free{vol=/}",
                "disk.total{vol=/}",
                "net.rx_total",
                "net.tx_total",
            ] {
                let key = SeriesKey::parse(key).unwrap();
                Catalog::builtin().validate(&key).unwrap();
                assert!(headline_series(metrics, &key), "{key:?}");
            }
            for key in [
                "disk.used{vol=/data}",
                "disk.free{vol=/data}",
                "disk.total{vol=/data}",
                "cpu.loadavg{window=5}",
                "mem.psi{stall=full}",
            ] {
                assert!(!headline_series(metrics, &SeriesKey::parse(key).unwrap()));
            }
        }
    }
}
