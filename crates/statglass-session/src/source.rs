use crate::{
    Dialer, Endpoint, HostClock, MirrorSink, RemoteError, Result, Route, SshSession, codec,
    connect, wire,
};
use statglass_engine::{
    BusMsg, EngineStatus, FrameLayout, LiveFrame, ProcessBatch, Refill, Source, SourceError,
    SourceHandle, SourceSink,
};
use statglass_proto::{Message, RemoteInterest};
use statglass_schema::{Capabilities, HostId, HostRecord, SyncKinds, Tier, lock::LockExt};
use std::{
    any::Any,
    future::{Future, poll_fn},
    panic::{AssertUnwindSafe, catch_unwind, resume_unwind},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU32, Ordering},
    },
    time::Duration,
};
use tokio::{sync::watch, time::Instant};

mod backoff;
mod control;
#[cfg(test)]
mod dial_tests;
#[cfg(test)]
mod long_link_tests;
mod page_size;
#[cfg(test)]
mod phone_tests;
pub(crate) mod policy;
mod process_pace;
mod queries;
mod quiesce;
mod recent;
mod route_watch;
mod space;
#[cfg(test)]
mod space_tests;
mod status;
mod sudo_slot;
mod sync;
mod transition_log;
use backoff::Backoff;
use control::Control;
pub use policy::{NETWORK_CHANGE_PROBE, SourceOptions};
use process_pace::ProcessPace;
use quiesce::{ActiveRun, MirrorWork, MirrorWrite, RunStatus};
use route_watch::RouteWatch;
pub use status::{ConnectionFailureKind, ConnectionStatus, IncompatibleSide, RouteFailure};
use sync::HistorySync;
use transition_log::TransitionLog;

pub type StatusCallback = Arc<dyn Fn(ConnectionStatus) + Send + Sync>;
#[derive(Clone, Default)]
struct ControlState {
    interest: RemoteInterest,
    recent_interest: bool,
    stop: bool,
    asleep: bool,
    retry: u64,
    network: u64,
    local_network: Option<crate::network::LocalNetwork>,
    backgrounded: bool,
    quiesce: u64,
    resumed: u64,
}
pub struct RemoteSource {
    record: HostRecord,
    local: HostId,
    dialer: Arc<dyn Dialer>,
    endpoint: Endpoint,
    on_status: StatusCallback,
    mirror: Option<Arc<dyn MirrorSink>>,
    options: SourceOptions,
    clock: HostClock,
    peer: Mutex<status::PeerFacts>,
    status: Mutex<EngineStatus>,
    control: watch::Sender<ControlState>,
    parked: watch::Sender<Option<u64>>,
    started: AtomicBool,
    controller_battery: AtomicBool,
    next_layout: AtomicU32,
    next_timeline: AtomicU32,
    line: Mutex<crate::calls::Line>,
    sudo: Mutex<sudo_slot::SudoSlot>,
}
impl RemoteSource {
    pub fn new(
        record: HostRecord,
        local: HostId,
        dialer: Arc<dyn Dialer>,
        endpoint: Endpoint,
        on_status: StatusCallback,
        mirror: Option<Arc<dyn MirrorSink>>,
    ) -> Arc<Self> {
        Self::with_options(
            record,
            local,
            dialer,
            endpoint,
            on_status,
            mirror,
            SourceOptions::default(),
        )
    }

    /// Creates a source with the caller's runtime and network probe.
    pub fn with_options(
        record: HostRecord,
        local: HostId,
        dialer: Arc<dyn Dialer>,
        endpoint: Endpoint,
        on_status: StatusCallback,
        mirror: Option<Arc<dyn MirrorSink>>,
        options: SourceOptions,
    ) -> Arc<Self> {
        let (control, _) = watch::channel(ControlState::default());
        let (parked, _) = watch::channel(None);
        let on_status = logged(record.id, on_status);
        Arc::new(Self {
            record,
            local,
            dialer,
            endpoint,
            on_status,
            mirror,
            options,
            clock: HostClock::default(),
            peer: Mutex::default(),
            status: Mutex::new(EngineStatus::default()),
            control,
            parked,
            started: AtomicBool::new(false),
            controller_battery: AtomicBool::new(false),
            next_layout: AtomicU32::new(1),
            next_timeline: AtomicU32::new(1),
            line: Mutex::default(),
            sudo: Mutex::default(),
        })
    }
    /// Asks the host (D-117). `Answer::Error` is the host's refusal; an `Err` is that the
    /// host is not connected, too old, or did not answer within `timeout`.
    pub async fn call(
        &self,
        query: statglass_proto::Query,
        timeout: Duration,
    ) -> Result<statglass_proto::Answer> {
        crate::calls::call(&self.line, query, timeout).await
    }
    pub fn set_controller_on_battery(&self, on_battery: bool) {
        self.controller_battery.store(on_battery, Ordering::Relaxed);
    }
    /// Summary history demand is independent of the wire's detail interest.
    pub fn set_recent_interest(&self, on: bool) {
        self.control.send_if_modified(|s| {
            let changed = s.recent_interest != on;
            s.recent_interest = on;
            changed
        });
    }
    pub fn sleep(&self) {
        self.sudo.lock_ok().sleep();
        self.control.send_modify(|s| s.asleep = true);
    }
    pub fn wake(&self) {
        self.control.send_modify(|s| {
            s.asleep = false;
            s.retry = s.retry.wrapping_add(1);
        });
    }
    pub fn clock(&self) -> HostClock {
        self.clock.clone()
    }
    pub fn retry(&self) {
        self.control
            .send_modify(|s| s.retry = s.retry.wrapping_add(1));
    }
}
impl Source for RemoteSource {
    fn host(&self) -> HostRecord {
        self.record.clone()
    }
    fn capabilities(&self) -> Capabilities {
        self.peer.lock_ok().capabilities.clone()
    }
    fn start(self: Arc<Self>, sink: SourceSink) -> std::result::Result<SourceHandle, SourceError> {
        if self.started.swap(true, Ordering::SeqCst) {
            return Err(SourceError::AlreadyStarted);
        }
        let source = self.clone();
        let active = ActiveRun::new(self.parked.clone());
        if let Some(runtime) = &self.options.runtime {
            let task = runtime.spawn(run(source, sink, active));
            return Ok(SourceHandle::new(Box::new(Control {
                source: self,
                runner: control::Runner::Task(task),
            })));
        }
        let thread = std::thread::Builder::new()
            .name(format!("remote-{}", self.record.id))
            .spawn(move || {
                match tokio::runtime::Builder::new_current_thread()
                    .enable_all()
                    .build()
                {
                    Ok(rt) => rt.block_on(run(source, sink, active)),
                    Err(e) => (source.on_status)(ConnectionStatus {
                        error: Some(e.to_string()),
                        ..Default::default()
                    }),
                }
            })?;
        Ok(SourceHandle::new(Box::new(Control {
            source: self,
            runner: control::Runner::Thread(Some(thread)),
        })))
    }
}
/// `on_status`, with every status it gets also seen by the connection log.
fn logged(host: HostId, on_status: StatusCallback) -> StatusCallback {
    let log = Mutex::new(TransitionLog::default());
    Arc::new(move |status| {
        log.lock_ok().observe(host, &status);
        on_status(status);
    })
}
async fn run(source: Arc<RemoteSource>, sink: SourceSink, active: Arc<ActiveRun>) {
    let mut control = source.control.subscribe();
    let mut last = ConnectionStatus::default();
    let mut quiesced = 0;
    loop {
        let mut status = RunStatus::new(last, &source.on_status);
        let ended = catch_task_panic(run_loop(
            &source,
            &sink,
            &active,
            &mut status.status,
            &mut quiesced,
        ))
        .await;
        sink.live.set_pending_refill(Refill::None);
        let Err(payload) = ended else {
            return;
        };
        let retry = control.borrow().retry;
        log_panic(source.record.id, payload.as_ref());
        status.status.record_panic();
        last = status.status.clone();
        // Publish the terminal error once. Keep the runner available for a manual retry.
        drop(status);
        let stopping = control
            .wait_for(|state| {
                if state.quiesce != quiesced {
                    quiesced = state.quiesce;
                    active.acknowledge(quiesced);
                }
                state.stop || (!state.asleep && !state.backgrounded && state.retry != retry)
            })
            .await
            .map_or(true, |state| state.stop);
        if stopping {
            return;
        }
    }
}

/// Requires unwinding (`mobile-release`, dev and test). A desktop release panic aborts.
async fn catch_task_panic<T>(task: impl Future<Output = T>) -> std::thread::Result<T> {
    let mut task = std::pin::pin!(task);
    poll_fn(
        |cx| match catch_unwind(AssertUnwindSafe(|| task.as_mut().poll(cx))) {
            Ok(poll) => poll.map(Ok),
            Err(payload) => std::task::Poll::Ready(Err(payload)),
        },
    )
    .await
}

fn log_panic(host: HostId, payload: &(dyn Any + Send)) {
    let detail = payload
        .downcast_ref::<&str>()
        .copied()
        .or_else(|| payload.downcast_ref::<String>().map(String::as_str))
        .unwrap_or("non-string panic payload");
    tracing::error!(%host, detail, "remote source panicked");
}

async fn run_loop(
    source: &Arc<RemoteSource>,
    sink: &SourceSink,
    active: &Arc<ActiveRun>,
    status: &mut ConnectionStatus,
    quiesced: &mut u64,
) {
    let mut control = source.control.subscribe();
    let mut backoff = Backoff::new();
    let mut replacement: Option<Candidate> = None;
    let mut resumed = 0;
    loop {
        let before = control.borrow_and_update().clone();
        if before.stop {
            break;
        }
        if before.quiesce != *quiesced {
            if let Some(candidate) = replacement.take() {
                candidate.session.close().await;
            }
            status.record_stopped();
            (source.on_status)(status.clone());
            *quiesced = before.quiesce;
            active.acknowledge(*quiesced);
        }
        if before.resumed != resumed {
            resumed = before.resumed;
            backoff.reset();
        }
        if before.asleep || before.backgrounded {
            sink.live.set_pending_refill(Refill::None);
            replacement = None;
            // Sleep ended the session. Backgrounding has already said so above. An attempt
            // cut short keeps its last status, so no old failure shows up as a new one.
            if status.connected {
                status.record_stopped();
                (source.on_status)(status.clone());
            }
            let _ = control.changed().await;
            continue;
        }
        begin_dial(source, sink, status);
        let result = tokio::select! {
            biased;
            _ = control.wait_for(|s| s.interrupts(&before)) => continue,
            result = next_session(source, &mut replacement, before.network) => result,
        };
        let started = Instant::now();
        let result = match result {
            Ok(session) => {
                status.record_connected(session.route, session.hello.app_version.clone());
                backoff.connected();
                sink.live.set_pending_refill(Refill::Promised);
                *source.peer.lock_ok() = status::PeerFacts::from_hello(&session.hello);
                sink.live
                    .publish(BusMsg::Caps(Arc::new(session.hello.capabilities.clone())));
                (source.on_status)(status.clone());
                session_loop(
                    source,
                    sink,
                    session,
                    &mut control,
                    status,
                    &before,
                    Some(active),
                )
                .await
            }
            Err(e) => Err(e),
        };
        // Taken before the network probe, so a network change after the probe ends the wait.
        let current = control.borrow_and_update().clone();
        if current.interrupts(&before) || current.resumed != before.resumed {
            continue;
        }
        match result {
            Ok(Some(session)) => {
                replacement = Some(session);
                continue;
            }
            Ok(None) => {
                continue;
            }
            Err(e) => {
                record_failure(source, sink, status, &e);
                if !e.retryable() {
                    status.schedule_retry(backoff.attempt(), None);
                    (source.on_status)(status.clone());
                    let _ = control
                        .wait_for(|s| s.interrupts(&before) || s.retry_requested_since(&before))
                        .await;
                    continue;
                }
            }
        }
        // A session that lasted is not part of a flapping run, so its failure starts over.
        if started.elapsed() > Duration::from_secs(30) {
            backoff.reset();
        }
        let wait = backoff.next_wait(status.offline_failure(), statglass_engine::wall_ms());
        status.schedule_retry(backoff.attempt(), wait.map(|(_, at_ms)| at_ms));
        (source.on_status)(status.clone());
        tokio::select! {
            _ = tokio::time::sleep(wait.map_or(OFFLINE_FALLBACK, |(wait, _)| wait)) => {}
            _ = control.wait_for(|now| ends_backoff(&current, now)) => {}
        }
    }
}

/// Announces an attempt. A window opened before the first answer waits for the ring's
/// refill; after a failure it shows what there is until the host answers.
fn begin_dial(source: &RemoteSource, sink: &SourceSink, status: &mut ConnectionStatus) {
    if status.error.is_none() {
        sink.live.set_pending_refill(Refill::Promised);
    }
    status.begin_dial();
    (source.on_status)(status.clone());
}

/// Notes why an attempt or a session failed. Nothing says when the host will answer next,
/// so open windows stop waiting for its refill.
fn record_failure(
    source: &RemoteSource,
    sink: &SourceSink,
    status: &mut ConnectionStatus,
    error: &RemoteError,
) {
    sink.live.set_pending_refill(Refill::None);
    status.record_failure(error, source.endpoint.single_route());
    if let Some(net) = source.probe_network() {
        status.apply_network(net);
    }
}

async fn next_session(
    source: &RemoteSource,
    replacement: &mut Option<Candidate>,
    network: u64,
) -> Result<SshSession> {
    if let Some(candidate) = replacement.take()
        && candidate.network == network
    {
        return Ok(candidate.session);
    }
    crate::connect::connect_routes(
        &*source.dialer,
        &source.endpoint,
        source.local,
        Some(source.record.id),
    )
    .await
}

/// How long an offline source waits for a network change before redialing anyway, in
/// case the change notification never arrives.
const OFFLINE_FALLBACK: Duration = Duration::from_secs(60);
/// Stopping, sleep, a retry or a network change ends the wait before a redial. Interest
/// changes as the user moves around the app do not, so a host that is down keeps backing off.
fn ends_backoff(before: &ControlState, now: &ControlState) -> bool {
    now.stop
        || now.asleep != before.asleep
        || now.quiesce != before.quiesce
        || now.retry_requested_since(before)
        || now.network != before.network
}
async fn session_loop(
    source: &Arc<RemoteSource>,
    sink: &SourceSink,
    mut session: SshSession,
    control: &mut watch::Receiver<ControlState>,
    status: &mut ConnectionStatus,
    before: &ControlState,
    active: Option<&Arc<ActiveRun>>,
) -> Result<Option<Candidate>> {
    if !session.negotiated.features.contains("rows.stable-ids")
        || !session.negotiated.features.contains("live.metadata")
    {
        return Err(RemoteError::Incompatible(
            "remote lacks stable row identities or live timing metadata".into(),
        ));
    }
    let epoch = session.hello.db_instance_uuid;
    let kinds = session.negotiated.sync_kinds();
    let reader = std::mem::replace(&mut session.reader, Box::pin(tokio::io::empty()));
    let (messages, task) = codec::reader_task(reader);
    let reader = codec::AbortOnDrop(task);
    let initial = control.borrow_and_update().clone();
    let detail = initial.interest.detail;
    let (line, calls) = crate::calls::open(&source.line, session.negotiated.features.clone());
    let mut state = Session {
        layout: None,
        summary_layout: None,
        source_timeline: None,
        timeline: source.next_timeline.fetch_add(1, Ordering::Relaxed),
        retry: initial.retry,
        network: before.network,
        route_watch: RouteWatch::default(),
        last_ping: Instant::now(),
        ping_nonce: 0,
        outstanding_ping: None,
        last_message: Instant::now(),
        fastest_pong: None,
        process_pace: ProcessPace::new(),
        last_live_ms: None,
        // Without a sink there is nowhere to sync into; recent rows refill the ring.
        sync: HistorySync::new(source.mirror.as_deref().map_or(&[], MirrorSink::sync_tiers)),
        history_available: false,
        watermark_failed: false,
        last_recent: Instant::now() - Duration::from_secs(60),
        pending: crate::calls::Pending::default(),
        pending_interest: None,
        ring_filled: false,
        refill_failed: false,
        detail,
        clock_ready: false,
        mirror_write: MirrorWrite::new(active.cloned()),
        epoch,
        kinds,
        source,
        sink,
        control,
        status,
        writer: &mut session.writer,
        route: session.route,
    };
    let result =
        catch_task_panic(state.run_until_interrupted(initial, before, messages, calls)).await;
    let interrupted_write = state.route_watch.interrupted_write();
    let quiescing = state.control.borrow().quiesce != before.quiesce;
    let mirror_write = std::mem::take(&mut state.mirror_write);
    drop(state);
    drop(line);
    // Drain the mirror before reporting a panic so Retry cannot overlap its pending write.
    let reader_result = finish_session(session, reader, mirror_write, status, quiescing).await;
    let result = result.unwrap_or_else(|payload| resume_unwind(payload));
    if let Err(error) = reader_result
        && error.is_panic()
    {
        resume_unwind(error.into_panic());
    }
    if interrupted_write { Ok(None) } else { result }
}

async fn finish_session(
    session: SshSession,
    mut reader: codec::AbortOnDrop,
    mut mirror_write: MirrorWrite,
    status: &mut ConnectionStatus,
    quiescing: bool,
) -> std::result::Result<(), tokio::task::JoinError> {
    if quiescing {
        mirror_write.finish_interrupted(status).await;
        reader.0.abort();
        let result = (&mut reader.0).await;
        session.close().await;
        result
    } else {
        reader.0.abort();
        drop(session);
        mirror_write.finish_interrupted(status).await;
        (&mut reader.0).await
    }
}

enum SessionAction {
    Continue,
    Stop,
    Replace(Box<SshSession>),
}

struct Candidate {
    session: SshSession,
    network: u64,
}
struct Session<'a> {
    /// The source's current layout, by its number. The source defines a layout just
    /// before its first frame, so frames only ever name the newest one.
    layout: Option<(u32, Arc<FrameLayout>)>,
    summary_layout: Option<Arc<FrameLayout>>,
    source_timeline: Option<u32>,
    timeline: u32,
    retry: u64,
    network: u64,
    route_watch: RouteWatch,
    last_ping: Instant,
    ping_nonce: u64,
    outstanding_ping: Option<(u64, Instant)>,
    /// When the host last sent anything at all.
    last_message: Instant,
    /// The smallest heartbeat round trip seen this session.
    fastest_pong: Option<Duration>,
    process_pace: ProcessPace,
    /// The time of the last live frame of this stretch of detail, on the host's clock.
    last_live_ms: Option<i64>,
    sync: HistorySync<'a>,
    history_available: bool,
    watermark_failed: bool,
    last_recent: Instant,
    /// Calls sent to the host awaiting their reply.
    pending: crate::calls::Pending,
    pending_interest: Option<RemoteInterest>,
    /// The live ring was refilled since live detail began, or since stored rows last had
    /// something to add. While no window watches, the ring holds summary frames, which
    /// measure nothing.
    ring_filled: bool,
    /// The refill's request or read failed since then, so no window waits for it.
    refill_failed: bool,
    /// Live detail as last sent, to tell when it starts.
    detail: bool,
    clock_ready: bool,
    mirror_write: MirrorWrite,
    epoch: uuid::Uuid,
    kinds: SyncKinds,
    source: &'a Arc<RemoteSource>,
    sink: &'a SourceSink,
    control: &'a mut watch::Receiver<ControlState>,
    status: &'a mut ConnectionStatus,
    writer: &'a mut std::pin::Pin<Box<dyn tokio::io::AsyncWrite + Send>>,
    route: Route,
}
impl Session<'_> {
    async fn control_changed(&mut self) -> Result<SessionAction> {
        let next = self.control.borrow_and_update().clone();
        if next.stop || next.asleep || next.backgrounded {
            return Ok(SessionAction::Stop);
        }
        if next.retry != self.retry {
            return Ok(SessionAction::Stop);
        }
        self.retry = next.retry;
        if !self.check_route(&next).await? {
            return Ok(SessionAction::Stop);
        }
        let detail_starts = next.interest.detail && !self.detail;
        self.detail = next.interest.detail;
        if !next.interest.detail {
            self.ring_filled = false;
            self.refill_failed = false;
            self.last_live_ms = None;
        } else if detail_starts {
            self.sync.start_round();
        }
        if self.history_available {
            self.sync_refill_pending();
        }
        self.pending_interest = Some(next.interest);
        Ok(SessionAction::Continue)
    }

    async fn call(&mut self, call: crate::calls::Call) -> Result<SessionAction> {
        let message = self.pending.request(call);
        self.write(&message).await?;
        Ok(SessionAction::Continue)
    }
    #[expect(
        clippy::too_many_lines,
        reason = "split when substantially changed; architecture refactor section 10"
    )]
    async fn incoming(&mut self, incoming: Option<Result<Message>>) -> Result<SessionAction> {
        let message =
            incoming.ok_or_else(|| RemoteError::Transport("remote stream closed".into()))??;
        self.last_message = Instant::now();
        match message {
            Message::LayoutDef(layout) => {
                if layout.series.len() > 8192 {
                    return Err(RemoteError::Protocol("layout cardinality exceeded".into()));
                }
                if self
                    .layout
                    .as_ref()
                    .is_some_and(|(no, _)| *no == layout.layout_no)
                {
                    return Err(RemoteError::Protocol(
                        "layout number reused in session".into(),
                    ));
                }
                let remote_no = layout.layout_no;
                let layout = Arc::new(FrameLayout {
                    layout_no: self.source.next_layout.fetch_add(1, Ordering::Relaxed),
                    series: layout.series.into(),
                });
                self.layout = Some((remote_no, layout.clone()));
                self.sink.live.publish(BusMsg::Layout(layout));
            }
            Message::Live(frame) => {
                let layout = self
                    .layout
                    .as_ref()
                    .filter(|(no, _)| *no == frame.layout_no)
                    .map(|(_, layout)| layout.clone())
                    .ok_or_else(|| RemoteError::Protocol("unknown layout".into()))?;
                let n = layout.series.len();
                if frame.values.len() != n
                    || frame.held.len() != n
                    || frame.holds.len() != n
                    || frame.interval_ms == 0
                {
                    return Err(RemoteError::Protocol(
                        "invalid live frame dimensions or cadence".into(),
                    ));
                }
                let same_timeline = self.source_timeline == Some(frame.timeline);
                self.watch_for_live_hole(frame.ts_ms, frame.interval_ms, same_timeline);
                if self.source_timeline.is_some_and(|t| t != frame.timeline) {
                    self.timeline = self.source.next_timeline.fetch_add(1, Ordering::Relaxed);
                    if self.outstanding_ping.is_none() && !self.route_watch.probing() {
                        self.send_heartbeat().await?;
                    }
                }
                self.source_timeline = Some(frame.timeline);
                self.status.last_seen_ms = Some(statglass_engine::wall_ms());
                self.sink.live.publish(BusMsg::Frame(Arc::new(LiveFrame {
                    ts_ms: frame.ts_ms,
                    interval_ms: frame.interval_ms,
                    layout,
                    timeline: self.timeline,
                    values: frame.values.into(),
                    held: frame.held.into(),
                    holds: frame.holds.into(),
                })));
                (self.source.on_status)(self.status.clone());
            }
            Message::HostSummary(summary) => {
                if summary.headline.len() > 8192 {
                    return Err(RemoteError::Protocol("summary too large".into()));
                }
                self.status.last_seen_ms = Some(statglass_engine::wall_ms());
                let series: Arc<[_]> = summary.headline.iter().map(|(k, _)| k.clone()).collect();
                let layout = match &self.summary_layout {
                    Some(layout) if layout.series == series => layout.clone(),
                    _ => {
                        let layout = Arc::new(FrameLayout {
                            layout_no: self.source.next_layout.fetch_add(1, Ordering::Relaxed),
                            series,
                        });
                        self.summary_layout = Some(layout.clone());
                        self.sink.live.publish(BusMsg::Layout(layout.clone()));
                        layout
                    }
                };
                let held: Arc<[f32]> = summary.headline.iter().map(|(_, v)| *v).collect();
                self.sink.live.publish(BusMsg::Frame(Arc::new(LiveFrame {
                    ts_ms: summary.ts_ms,
                    interval_ms: 5000,
                    timeline: self.timeline,
                    holds: vec![12500; held.len()].into(),
                    values: vec![f32::NAN; held.len()].into(),
                    held,
                    layout,
                })));
                (self.source.on_status)(self.status.clone());
            }
            Message::SourceStatus(wire) => {
                self.history_available = wire.history_available;
                self.sync_refill_pending();
                if !self.history_available {
                    self.watermark_failed = false;
                    self.status.history_error =
                        Some("Remote history is disabled or unavailable".into());
                } else if self.status.history_error.as_deref()
                    == Some("Remote history is disabled or unavailable")
                {
                    self.watermark_failed = false;
                    self.status.history_error = None;
                }
                let s = wire::status_from_wire(wire);
                *self.source.status.lock_ok() = s.clone();
                self.sink.live.publish(BusMsg::Status(s));
                (self.source.on_status)(self.status.clone());
            }
            Message::CapabilitiesChanged(c) => {
                self.source.peer.lock_ok().capabilities = c.clone();
                self.sink.live.publish(BusMsg::Caps(Arc::new(c)));
            }
            Message::LiveProcesses(p) => {
                if p.rows.len() > 32768 {
                    return Err(RemoteError::Protocol("process row limit exceeded".into()));
                }
                self.sink
                    .live
                    .publish(BusMsg::Processes(Arc::new(ProcessBatch {
                        ts_ms: p.ts_ms,
                        rows: p.rows.into_iter().map(wire::process_from_wire).collect(),
                        gpu_span_ms: p.gpu_span_ms,
                    })));
            }
            Message::Pong {
                nonce, t_remote_ms, ..
            } => {
                if self.path_pong(nonce) {
                    return Ok(SessionAction::Continue);
                }
                self.heartbeat_pong(nonce, t_remote_ms)?;
            }
            Message::SyncPage(page) => self.page_reply(page)?,
            Message::Truncated {
                tier,
                earliest_ts_ms,
                epoch,
            } => self.truncated_reply(tier, earliest_ts_ms, epoch)?,
            Message::RecentRows {
                epoch,
                tier,
                complete_to_ms,
                layouts,
                rows,
            } => self.recent_rows(epoch, tier, complete_to_ms, layouts, rows)?,
            Message::Error { message, .. } => self.history_refused(message)?,
            Message::Unknown => {}
            Message::Reply { id, answer } => self.pending.reply(id, answer),
            _ => return Err(RemoteError::Protocol("unexpected server message".into())),
        }
        Ok(SessionAction::Continue)
    }
    async fn tick(&mut self) -> Result<SessionAction> {
        self.check_heartbeat().await?;
        self.check_history_reply()?;
        if !self.route_watch.probing() {
            self.tend_idle_history();
        }
        Ok(SessionAction::Continue)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{MirrorError, test_support::fixture_hello};
    use statglass_proto::{SyncPage, WireLayout};
    use statglass_schema::Cursor;
    use std::collections::HashMap;
    use sync::{Asked, Step};
    fn fixture_source(mirror: Option<Arc<dyn MirrorSink>>) -> Arc<RemoteSource> {
        let hello = fixture_hello();
        RemoteSource::new(
            HostRecord::from_identity(hello.host, false),
            HostId(uuid::Uuid::nil()),
            Arc::new(crate::test_support::UnusedDialer),
            crate::test_support::endpoint(&[(Route::Lan, "fixture")]),
            Arc::new(|_| {}),
            mirror,
        )
    }
    #[tokio::test]
    async fn durable_queries_validate_host_and_forward_pages_without_rewriting_evidence() {
        use statglass_schema::durable_usage::*;
        let source = fixture_source(None);
        let mut request = UsageProcessRequest {
            host: source.record.id,
            from_ms: 0,
            to_ms: 60000,
            app_name: "Compiler".into(),
            by: HistoricalUsageMetric::Cpu,
            page_size: 100,
            cursor: Some("opaque-snapshot-page2".into()),
        };
        let (_line, mut queued) =
            crate::calls::open(&source.line, statglass_proto::local_features());
        request.page_size = 101;
        assert!(matches!(
            source.usage_processes(request.clone()).await,
            Err(RemoteError::InvalidArgument(_))
        ));
        request.page_size = 100;
        request.host = HostId(uuid::Uuid::nil());
        assert!(matches!(
            source.usage_processes(request.clone()).await,
            Err(RemoteError::InvalidArgument(_))
        ));
        assert!(queued.try_recv().is_err());
        request.host = source.record.id;
        let reply = UsageProcessReply {
            range: UsageHistoryRange {
                requested_from_ms: 0,
                requested_to_ms: 60000,
                spans: Vec::new(),
                coverage: vec![UsageMetricCoverage {
                    metric: HistoricalUsageMetric::Cpu,
                    coverage: UsageResourceCoverage {
                        supported: true,
                        measured_ms: 0,
                        complete: false,
                        causes: vec![UsageIncompleteCause::SamplingGap],
                    },
                }],
            },
            app_name: "Compiler".into(),
            processes: Vec::new(),
            network_app_level_only: true,
            next_cursor: Some("opaque-snapshot-page3".into()),
        };
        let (actual, ()) = tokio::join!(source.usage_processes(request.clone()), async {
            let mut pending = crate::calls::Pending::default();
            let Message::Request { id, query } = pending.request(queued.recv().await.unwrap())
            else {
                panic!("expected request")
            };
            assert_eq!(query, statglass_proto::Query::UsageProcesses(request));
            pending.reply(id, statglass_proto::Answer::UsageProcesses(reply.clone()));
        });
        assert_eq!(actual.unwrap(), reply);
    }

    #[tokio::test]
    async fn durable_query_stale_cursor_and_unknown_answers_keep_actionable_errors() {
        use statglass_schema::durable_usage::*;
        let source = fixture_source(None);
        let request = UsageProcessRequest {
            host: source.record.id,
            from_ms: 0,
            to_ms: 60000,
            app_name: "Compiler".into(),
            by: HistoricalUsageMetric::Cpu,
            page_size: 1,
            cursor: None,
        };
        let (_line, mut queued) =
            crate::calls::open(&source.line, statglass_proto::local_features());
        for answer in [
            statglass_proto::Answer::Error {
                code: statglass_proto::ErrorCode::InvalidArgument,
                message: "process history changed; restart expansion".into(),
            },
            statglass_proto::Answer::Unknown,
        ] {
            let unknown = matches!(answer, statglass_proto::Answer::Unknown);
            let (actual, ()) = tokio::join!(source.usage_processes(request.clone()), async {
                let mut pending = crate::calls::Pending::default();
                let Message::Request { id, .. } = pending.request(queued.recv().await.unwrap())
                else {
                    panic!("expected request")
                };
                pending.reply(id, answer);
            });
            assert!(if unknown {
                matches!(actual, Err(RemoteError::Unsupported(_)))
            } else {
                matches!(actual, Err(RemoteError::InvalidArgument(ref message)) if message.contains("restart expansion"))
            });
        }
    }

    fn fixture_session<'a>(
        source: &'a Arc<RemoteSource>,
        sink: &'a SourceSink,
        control: &'a mut watch::Receiver<ControlState>,
        status: &'a mut ConnectionStatus,
        writer: &'a mut std::pin::Pin<Box<dyn tokio::io::AsyncWrite + Send>>,
    ) -> Session<'a> {
        Session {
            layout: None,
            summary_layout: None,
            source_timeline: None,
            timeline: 1,
            retry: 0,
            network: 0,
            route_watch: RouteWatch::default(),
            last_ping: Instant::now(),
            ping_nonce: 0,
            outstanding_ping: None,
            last_message: Instant::now(),
            fastest_pong: None,
            process_pace: ProcessPace::new(),
            last_live_ms: None,
            sync: HistorySync::new(&[Tier::S10, Tier::M1, Tier::M15]),
            history_available: true,
            watermark_failed: false,
            last_recent: Instant::now(),
            pending: crate::calls::Pending::default(),
            pending_interest: None,
            ring_filled: false,
            refill_failed: false,
            detail: false,
            clock_ready: true,
            mirror_write: MirrorWrite::default(),
            epoch: uuid::Uuid::from_u128(2),
            kinds: SyncKinds::default(),
            source,
            sink,
            control,
            status,
            writer,
            route: Route::Lan,
        }
    }
    #[tokio::test(start_paused = true)]
    async fn summary_recent_interest_refreshes_from_the_watermark_without_detail() {
        struct Watermarked;
        impl MirrorSink for Watermarked {
            fn cursor(
                &self,
                _: Tier,
                _: uuid::Uuid,
                _: SyncKinds,
            ) -> std::result::Result<Option<Cursor>, MirrorError> {
                Ok(None)
            }
            fn ingest(&self, _: SyncPage, _: SyncKinds) -> std::result::Result<(), MirrorError> {
                Ok(())
            }
            fn recent_watermark(&self) -> std::result::Result<Option<i64>, MirrorError> {
                Ok(Some(8_990_000))
            }
        }
        let source = fixture_source(Some(Arc::new(Watermarked)));
        source.clock.observe(9_000_000);
        let sink = SourceSink {
            live: Default::default(),
            store: None,
        };
        let mut control = source.control.subscribe();
        let mut status = ConnectionStatus::default();
        let (client, mut peer) = tokio::io::duplex(65536);
        let mut writer: std::pin::Pin<Box<dyn tokio::io::AsyncWrite + Send>> = Box::pin(client);
        let mut session = fixture_session(&source, &sink, &mut control, &mut status, &mut writer);
        session.sync.step = Step::Idle;
        // Off sends nothing even after the interval; no pending reply is created.
        tokio::time::advance(Duration::from_secs(15)).await;
        session.request_recent().await.unwrap();
        assert!(session.sync.outstanding.is_none());
        source.set_recent_interest(true);
        session.request_recent().await.unwrap();
        assert!(session.sync.outstanding.is_some());
        let first_to = match codec::read(&mut peer).await.unwrap() {
            Message::RecentRequest { from_ms, to_ms } => {
                assert_eq!(from_ms, 8_990_000);
                to_ms
            }
            other => panic!("expected recent request, got {other:?}"),
        };
        assert!(!source.control.borrow().interest.detail);
        session.sync.outstanding = None; // The previous snapshot completed.
        tokio::time::advance(Duration::from_secs(14)).await;
        session.request_recent().await.unwrap();
        assert!(session.sync.outstanding.is_none());
        tokio::time::advance(Duration::from_secs(1)).await;
        session.request_recent().await.unwrap();
        assert!(
            matches!(codec::read(&mut peer).await.unwrap(), Message::RecentRequest { from_ms: 8_990_000, to_ms } if to_ms >= first_to)
        );
        session.sync.outstanding = None;
        source.set_recent_interest(false);
        tokio::time::advance(Duration::from_secs(30)).await;
        session.request_recent().await.unwrap();
        assert!(session.sync.outstanding.is_none());
        // The original detail demand still sends its five-minute snapshot at 30 s.
        source.control.send_modify(|s| s.interest.detail = true);
        session.request_recent().await.unwrap();
        assert!(
            matches!(codec::read(&mut peer).await.unwrap(), Message::RecentRequest { from_ms, to_ms } if to_ms - from_ms == 300_000)
        );
    }

    #[tokio::test(start_paused = true)]
    async fn a_failed_recent_watermark_reports_history_trouble_without_stopping_live_metrics() {
        watermark_recovers(false).await;
    }

    #[tokio::test(start_paused = true)]
    async fn a_watermark_error_clears_even_when_its_wording_changes() {
        watermark_recovers(true).await;
    }

    async fn watermark_recovers(reword: bool) {
        struct FailedMirror(std::sync::atomic::AtomicBool);
        impl MirrorSink for FailedMirror {
            fn cursor(
                &self,
                _: Tier,
                _: uuid::Uuid,
                _: SyncKinds,
            ) -> std::result::Result<Option<Cursor>, MirrorError> {
                Ok(None)
            }
            fn ingest(&self, _: SyncPage, _: SyncKinds) -> std::result::Result<(), MirrorError> {
                Ok(())
            }
            fn recent_watermark(&self) -> std::result::Result<Option<i64>, MirrorError> {
                if self.0.load(Ordering::SeqCst) {
                    Err(MirrorError::InvalidInput("mirror read failed"))
                } else {
                    Ok(None)
                }
            }
        }
        let mirror = Arc::new(FailedMirror(std::sync::atomic::AtomicBool::new(true)));
        let source = fixture_source(Some(mirror.clone()));
        source.clock.observe(9_000_000);
        source.set_recent_interest(true);
        let sink = SourceSink {
            live: Default::default(),
            store: None,
        };
        let mut control = source.control.subscribe();
        let mut status = ConnectionStatus {
            connected: true,
            ..Default::default()
        };
        let mut writer: std::pin::Pin<Box<dyn tokio::io::AsyncWrite + Send>> =
            Box::pin(tokio::io::sink());
        let mut session = fixture_session(&source, &sink, &mut control, &mut status, &mut writer);
        session.sync.step = Step::Idle;
        tokio::time::advance(Duration::from_secs(15)).await;
        session.sync.epoch_known = true;
        assert!(
            session.request_history().await.is_ok(),
            "mirror errors must not disconnect the live session"
        );
        assert!(session.status.connected);
        assert!(
            session
                .status
                .history_error
                .as_deref()
                .unwrap()
                .contains("mirror read failed")
        );
        assert!(session.sync.outstanding.is_none());
        session
            .incoming(Some(Ok(Message::HostSummary(
                statglass_proto::HostSummary {
                    ts_ms: 9_000_000,
                    online: true,
                    headline: vec![(
                        statglass_schema::SeriesKey::bare(statglass_schema::MetricId::from_static(
                            "cpu.total",
                        )),
                        12.0,
                    )],
                },
            ))))
            .await
            .unwrap();
        assert_eq!(sink.live.latest_frame().unwrap().held[0], 12.0);
        if reword {
            session.status.history_error = Some("the watermark message was reworded".into());
        }
        mirror.0.store(false, Ordering::SeqCst);
        tokio::time::advance(Duration::from_secs(15)).await;
        session.request_recent().await.unwrap();
        assert!(
            session.status.history_error.is_none(),
            "successful watermark read clears its error"
        );
        assert!(session.sync.outstanding.is_some());
        session.sync.outstanding = None;
        session.status.history_error = Some("another history error".into());
        tokio::time::advance(Duration::from_secs(15)).await;
        session.request_recent().await.unwrap();
        assert_eq!(
            session.status.history_error.as_deref(),
            Some("another history error")
        );
    }

    struct CountingMirror(AtomicU32);
    impl MirrorSink for CountingMirror {
        fn cursor(
            &self,
            _: Tier,
            _: uuid::Uuid,
            _: SyncKinds,
        ) -> std::result::Result<Option<Cursor>, MirrorError> {
            Ok(None)
        }
        fn ingest(&self, _: SyncPage, _: SyncKinds) -> std::result::Result<(), MirrorError> {
            self.0.fetch_add(1, Ordering::SeqCst);
            Ok(())
        }
    }
    fn page(tier: Tier) -> Message {
        Message::SyncPage(SyncPage {
            tier,
            epoch: uuid::Uuid::from_u128(2),
            layouts: vec![],
            rows: vec![],
            gaps: vec![],
            events: vec![],
            last_seq: 1,
            more: false,
        })
    }
    #[tokio::test(start_paused = true)]
    async fn late_history_replies_are_dropped_and_next_sync_succeeds() {
        let mirror = Arc::new(CountingMirror(AtomicU32::new(0)));
        let source = fixture_source(Some(mirror.clone()));
        source.clock.observe(9_000_000);
        let sink = SourceSink {
            live: Default::default(),
            store: None,
        };
        let mut control = source.control.subscribe();
        let mut status = ConnectionStatus::default();
        let (client, mut peer) = tokio::io::duplex(65536);
        let (mut reader, writer) = tokio::io::split(client);
        let mut writer: std::pin::Pin<Box<dyn tokio::io::AsyncWrite + Send>> = Box::pin(writer);
        let mut session = fixture_session(&source, &sink, &mut control, &mut status, &mut writer);
        session.sync = HistorySync::new(&[Tier::M1]);
        session.request_history().await.unwrap();
        assert!(
            matches!(codec::read(&mut peer).await.unwrap(), Message::SyncRequest(r) if r.tier == Tier::M1)
        );
        tokio::time::advance(Duration::from_secs(61)).await;
        session.tick().await.unwrap();
        codec::write(&mut peer, &page(Tier::M1)).await.unwrap();
        let reply = codec::read(&mut reader).await;
        session.incoming(Some(reply)).await.unwrap();
        assert_eq!(
            mirror.0.load(Ordering::SeqCst),
            0,
            "late page must not be ingested"
        );
        tokio::time::advance(Duration::from_secs(60)).await;
        session.outstanding_ping = None;
        session.last_ping = Instant::now();
        session.tick().await.unwrap();
        session.request_history().await.unwrap();
        // The timeout tick also sent a heartbeat; drain it before the next request.
        assert!(matches!(
            codec::read(&mut peer).await.unwrap(),
            Message::Ping { .. }
        ));
        assert!(
            matches!(codec::read(&mut peer).await.unwrap(), Message::SyncRequest(r) if r.tier == Tier::M1)
        );
        codec::write(&mut peer, &page(Tier::M1)).await.unwrap();
        let reply = codec::read(&mut reader).await;
        session.incoming(Some(reply)).await.unwrap();
        let (work, result) = session.mirror_write.finish().await.unwrap();
        session.mirror_write_finished(work, result).await.unwrap();
        assert_eq!(mirror.0.load(Ordering::SeqCst), 1);
        assert_eq!(session.status.history_error, None);
    }
    #[tokio::test(start_paused = true)]
    async fn a_reply_that_never_arrives_reconnects_instead_of_parking_the_tier() {
        let source = fixture_source(None);
        let sink = SourceSink {
            live: Default::default(),
            store: None,
        };
        let mut control = source.control.subscribe();
        let mut status = ConnectionStatus::default();
        let mut writer: std::pin::Pin<Box<dyn tokio::io::AsyncWrite + Send>> =
            Box::pin(tokio::io::sink());
        let mut session = fixture_session(&source, &sink, &mut control, &mut status, &mut writer);
        session.sync.sent(Asked::Tier {
            tier: Tier::M1,
            after: None,
        });
        tokio::time::advance(Duration::from_secs(61)).await;
        session.tick().await.unwrap();
        assert_eq!(
            session.status.history_error.as_deref(),
            Some("history request timed out")
        );
        session.outstanding_ping = None;
        tokio::time::advance(Duration::from_secs(119)).await;
        session.last_ping = Instant::now();
        session.tick().await.unwrap();
        tokio::time::advance(Duration::from_secs(2)).await;
        let error = session
            .tick()
            .await
            .err()
            .expect("lost reply must reconnect");
        assert!(error.retryable(), "{error}");
    }
    #[tokio::test(start_paused = true)]
    async fn late_truncation_and_recent_snapshot_are_dropped_but_unsolicited_replies_retry() {
        let source = fixture_source(None);
        let sink = SourceSink {
            live: Default::default(),
            store: None,
        };
        let mut control = source.control.subscribe();
        let mut status = ConnectionStatus::default();
        let mut writer: std::pin::Pin<Box<dyn tokio::io::AsyncWrite + Send>> =
            Box::pin(tokio::io::sink());
        let mut session = fixture_session(&source, &sink, &mut control, &mut status, &mut writer);
        let truncated = Message::Truncated {
            tier: Tier::M1,
            earliest_ts_ms: 1,
            epoch: session.epoch,
        };
        let recent = Message::RecentRows {
            epoch: session.epoch,
            tier: Tier::S10,
            complete_to_ms: 0,
            layouts: vec![],
            rows: vec![],
        };
        let sync = Asked::Tier {
            tier: Tier::M1,
            after: None,
        };
        for (asked, reply) in [(sync, &truncated), (Asked::Recent, &recent)] {
            session.sync.sent(asked);
            session.outstanding_ping = None;
            tokio::time::advance(Duration::from_secs(61)).await;
            session.tick().await.unwrap();
            session.incoming(Some(Ok(reply.clone()))).await.unwrap();
            assert!(session.sync.floors.is_empty());
        }
        for reply in [truncated, recent, page(Tier::S10)] {
            let error = session.incoming(Some(Ok(reply))).await.err().unwrap();
            assert!(matches!(error, RemoteError::Transport(_)));
            assert!(error.retryable());
        }
    }
    #[test]
    fn only_lifecycle_changes_cut_a_reconnect_backoff_short() {
        let before = ControlState::default();
        let mut interest = before.clone();
        interest.interest.detail = true;
        interest.interest.gpu_processes = true;
        interest.interest.process_period_ms = Some(1000);
        assert!(
            !ends_backoff(&before, &interest),
            "navigating keeps the backoff"
        );
        for change in [
            |s: &mut ControlState| s.stop = true,
            |s: &mut ControlState| s.asleep = true,
            |s: &mut ControlState| s.retry += 1,
            |s: &mut ControlState| s.network += 1,
        ] {
            let mut now = before.clone();
            change(&mut now);
            assert!(ends_backoff(&before, &now));
        }
    }
    /// Container series come and go on a Linux host, so its layout changes many times
    /// in one long session; each change replaces the last instead of accumulating.
    #[tokio::test(start_paused = true)]
    async fn a_long_session_survives_any_number_of_layout_changes() {
        let source = fixture_source(None);
        let sink = SourceSink {
            live: Default::default(),
            store: None,
        };
        let mut control = source.control.subscribe();
        let mut status = ConnectionStatus::default();
        let mut writer: std::pin::Pin<Box<dyn tokio::io::AsyncWrite + Send>> =
            Box::pin(tokio::io::sink());
        let mut session = fixture_session(&source, &sink, &mut control, &mut status, &mut writer);
        for no in 0..1100u32 {
            let layout = Message::LayoutDef(WireLayout {
                layout_no: no,
                series: vec![statglass_schema::SeriesKey::bare(
                    statglass_schema::MetricId::from_static("cpu.total"),
                )],
            });
            let frame = Message::Live(statglass_proto::LiveFrame {
                ts_ms: 1_000 * i64::from(no + 1),
                layout_no: no,
                values: vec![1.0],
                held: vec![1.0],
                interval_ms: 1000,
                timeline: 0,
                holds: vec![2500],
            });
            for message in [layout, frame] {
                let action = session.incoming(Some(Ok(message))).await;
                assert!(
                    matches!(action, Ok(SessionAction::Continue)),
                    "layout {no}: {:?}",
                    action.err()
                );
            }
        }
    }
    /// While no window watched the host the ring held summary frames only; the first
    /// recent snapshot of live detail refills it from the mirror, once, on a new timeline.
    #[tokio::test(start_paused = true)]
    async fn live_detail_refills_the_ring_from_the_mirror_once() {
        use statglass_schema::{MetricId, SeriesKey};
        struct HistoryMirror(AtomicU32);
        impl MirrorSink for HistoryMirror {
            fn cursor(
                &self,
                _: Tier,
                _: uuid::Uuid,
                _: SyncKinds,
            ) -> std::result::Result<Option<Cursor>, MirrorError> {
                Ok(None)
            }
            fn ingest(&self, _: SyncPage, _: SyncKinds) -> std::result::Result<(), MirrorError> {
                Ok(())
            }
            fn ring_history(&self, _: i64) -> Option<statglass_store::HistoryResult> {
                self.0.fetch_add(1, Ordering::SeqCst);
                Some(statglass_store::HistoryResult {
                    tier: Tier::S10,
                    bucket_ms: 10_000,
                    series: vec![statglass_store::SeriesPoints {
                        key: SeriesKey::bare(MetricId::from_static("cpu.total")),
                        points: vec![statglass_store::Point {
                            t: 0,
                            min: 5.0,
                            max: 5.0,
                            avg: 5.0,
                        }],
                    }],
                    gaps: Vec::new(),
                })
            }
        }
        let mirror = Arc::new(HistoryMirror(AtomicU32::new(0)));
        let source = fixture_source(Some(mirror.clone()));
        source.control.send_modify(|s| s.interest.detail = true);
        let sink = SourceSink {
            live: Default::default(),
            store: None,
        };
        let summary = Arc::new(FrameLayout {
            layout_no: 0,
            series: vec![SeriesKey::bare(MetricId::from_static("cpu.total"))].into(),
        });
        sink.live.publish(BusMsg::Frame(Arc::new(LiveFrame {
            ts_ms: 10_000,
            interval_ms: 5_000,
            layout: summary,
            timeline: 1,
            values: vec![f32::NAN].into(),
            held: vec![3.0].into(),
            holds: vec![12_500].into(),
        })));
        let mut control = source.control.subscribe();
        let mut status = ConnectionStatus::default();
        let mut writer: std::pin::Pin<Box<dyn tokio::io::AsyncWrite + Send>> =
            Box::pin(tokio::io::sink());
        let mut session = fixture_session(&source, &sink, &mut control, &mut status, &mut writer);
        session.timeline = source.next_timeline.fetch_add(1, Ordering::Relaxed);
        let first = session.timeline;
        let recent = Message::RecentRows {
            epoch: session.epoch,
            tier: Tier::S10,
            complete_to_ms: 0,
            layouts: vec![],
            rows: vec![],
        };
        for _ in 0..2 {
            session.sync.sent(Asked::Recent);
            session.incoming(Some(Ok(recent.clone()))).await.unwrap();
            let (work, result) = session.mirror_write.finish().await.unwrap();
            session.mirror_write_finished(work, result).await.unwrap();
        }
        assert_eq!(mirror.0.load(Ordering::SeqCst), 1, "refilled once");
        assert_ne!(
            session.timeline, first,
            "the session's frames move to the new timeline"
        );
        let segs = sink.live.backfill(i64::MIN);
        assert_eq!(segs.len(), 1, "the summary row is gone");
        assert_eq!(segs[0].timeline, session.timeline);
        assert_eq!(&segs[0].rows[0][..], &[5.0]);

        // Other interest changes while detail stays on neither refill nor force a sync.
        session.detail = true;
        session.sync.step = Step::Idle;
        source
            .control
            .send_modify(|s| s.interest.gpu_processes = true);
        session.control_changed().await.unwrap();
        assert_eq!(session.sync.step, Step::Idle, "no sync forced");
        session.sync.sent(Asked::Recent);
        session.incoming(Some(Ok(recent.clone()))).await.unwrap();
        let (work, result) = session.mirror_write.finish().await.unwrap();
        session.mirror_write_finished(work, result).await.unwrap();
        assert_eq!(mirror.0.load(Ordering::SeqCst), 1, "still refilled once");

        // Closing the window and opening it again syncs, then refills once more.
        source.control.send_modify(|s| s.interest.detail = false);
        session.control_changed().await.unwrap();
        source.control.send_modify(|s| s.interest.detail = true);
        session.control_changed().await.unwrap();
        assert_eq!(
            session.sync.step,
            Step::Survey,
            "detail starting forces a sync"
        );
        session.sync.sent(Asked::Recent);
        session.incoming(Some(Ok(recent))).await.unwrap();
        let (work, result) = session.mirror_write.finish().await.unwrap();
        session.mirror_write_finished(work, result).await.unwrap();
        assert_eq!(mirror.0.load(Ordering::SeqCst), 2, "refilled again");
    }
    #[tokio::test]
    async fn summary_layout_reuses_arc_and_announces_changed_label_keys_before_frame() {
        use statglass_schema::{MetricId, SeriesKey};
        let source = fixture_source(None);
        let sink = SourceSink {
            live: Default::default(),
            store: None,
        };
        let mut events = sink.live.subscribe();
        let mut control = source.control.subscribe();
        let mut status = ConnectionStatus::default();
        let mut writer: std::pin::Pin<Box<dyn tokio::io::AsyncWrite + Send>> =
            Box::pin(tokio::io::sink());
        let mut session = fixture_session(&source, &sink, &mut control, &mut status, &mut writer);
        let key = SeriesKey::new(
            MetricId::from_static("net.rx"),
            statglass_schema::Labels::single("iface", "en0"),
        );
        let summary = |ts_ms, headline| {
            Message::HostSummary(statglass_proto::HostSummary {
                ts_ms,
                online: true,
                headline,
            })
        };
        session
            .incoming(Some(Ok(summary(1, vec![(key.clone(), 10.0)]))))
            .await
            .unwrap();
        let Some(BusMsg::Layout(first)) = events.recv().await else {
            panic!("layout must precede frame")
        };
        let Some(BusMsg::Frame(frame)) = events.recv().await else {
            panic!("expected frame")
        };
        assert!(Arc::ptr_eq(&first, &frame.layout));
        session
            .incoming(Some(Ok(summary(5001, vec![(key.clone(), 20.0)]))))
            .await
            .unwrap();
        let Some(BusMsg::Frame(frame)) = events.recv().await else {
            panic!("same keys must reuse layout")
        };
        assert!(
            Arc::ptr_eq(&first, &frame.layout),
            "same summaries must occupy one ring segment"
        );
        let segments = sink.live.backfill(0);
        assert_eq!(segments.len(), 1);
        assert_eq!(segments[0].rows.len(), 2);
        let mut vpn = key.clone();
        vpn.labels = statglass_schema::Labels::single("iface", "utun0");
        session
            .incoming(Some(Ok(summary(
                10001,
                vec![(key.clone(), 30.0), (vpn.clone(), 40.0)],
            ))))
            .await
            .unwrap();
        let Some(BusMsg::Layout(next)) = events.recv().await else {
            panic!("changed keys need a Layout before the frame")
        };
        assert_ne!(first.layout_no, next.layout_no);
        let Some(BusMsg::Frame(frame)) = events.recv().await else {
            panic!("expected frame")
        };
        assert!(Arc::ptr_eq(&next, &frame.layout));
        assert_eq!(&*frame.layout.series, &[key, vpn]);
        assert_eq!(&*frame.held, &[30.0, 40.0]);
    }
    #[tokio::test(start_paused = true)]
    async fn an_authenticated_but_stalled_application_times_out_and_closes_its_stream() {
        use tokio::io::AsyncReadExt;

        let hello = fixture_hello();
        let source = fixture_source(None);
        let (client, mut application) = tokio::io::duplex(65536);
        let session = SshSession::test(client, hello);
        let live = statglass_engine::LiveHub::default();
        let mut events = live.subscribe();
        let sink = SourceSink { live, store: None };
        let runner = source.clone();
        let task = tokio::spawn(async move {
            let mut control = runner.control.subscribe();
            session_loop(
                &runner,
                &sink,
                session,
                &mut control,
                &mut ConnectionStatus::default(),
                &ControlState::default(),
                None,
            )
            .await
        });

        assert!(matches!(
            codec::read(&mut application).await.unwrap(),
            Message::Interest(_)
        ));
        let Message::Ping { nonce, t0_ms } = codec::read(&mut application).await.unwrap() else {
            panic!("a connected source must check application liveness");
        };
        codec::write(
            &mut application,
            &Message::Pong {
                nonce,
                t0_ms,
                t_remote_ms: 9_000_000,
            },
        )
        .await
        .unwrap();
        codec::write(
            &mut application,
            &Message::LayoutDef(WireLayout {
                layout_no: 0,
                series: vec![statglass_schema::SeriesKey::bare(
                    statglass_schema::MetricId::from_static("cpu.total"),
                )],
            }),
        )
        .await
        .unwrap();
        codec::write(
            &mut application,
            &Message::Live(statglass_proto::LiveFrame {
                ts_ms: 9_000_000,
                layout_no: 0,
                values: vec![42.0],
                held: vec![42.0],
                interval_ms: 1000,
                timeline: 0,
                holds: vec![2500],
            }),
        )
        .await
        .unwrap();
        // An observed sample is the barrier: the first Pong and its preceding bytes
        // have actually crossed the codec/client loop before virtual time moves.
        loop {
            if let Some(BusMsg::Frame(frame)) = events.recv().await {
                assert_eq!(&*frame.values, &[42.0]);
                break;
            }
        }
        tokio::time::advance(Duration::from_secs(15)).await;
        let Message::Ping { nonce: next, .. } = codec::read(&mut application).await.unwrap() else {
            panic!("the client must recheck liveness after a healthy interval");
        };
        assert_ne!(next, nonce);
        // SSH/the byte stream remains open, but the application no longer answers.
        // Use virtual runtime time so this exercises the real thirty-second policy
        // without adding thirty seconds to every verification run.
        tokio::time::advance(Duration::from_secs(29)).await;
        tokio::task::yield_now().await;
        assert!(
            !task.is_finished(),
            "a heartbeat may use its full response window"
        );
        tokio::time::advance(Duration::from_secs(2)).await;
        let outcome = tokio::time::timeout(Duration::from_secs(1), task)
            .await
            .expect("missing application heartbeat must terminate the session")
            .unwrap();
        assert!(
            matches!(outcome, Err(RemoteError::Transport(message)) if message.contains("application heartbeat timed out"))
        );
        let eof = tokio::time::timeout(Duration::from_secs(1), application.read_u8())
            .await
            .unwrap()
            .unwrap_err();
        assert_eq!(eof.kind(), std::io::ErrorKind::UnexpectedEof);
    }

    #[tokio::test]
    async fn catchup_continues_immediately_after_pages_and_stale_samples_do_not_freeze_clock() {
        struct Mirror {
            cursors: Mutex<HashMap<Tier, Cursor>>,
            pages: AtomicU32,
            budgets: AtomicU32,
            truncated: AtomicU32,
        }
        impl MirrorSink for Mirror {
            fn cursor(
                &self,
                tier: Tier,
                _epoch: uuid::Uuid,
                _kinds: SyncKinds,
            ) -> std::result::Result<Option<Cursor>, MirrorError> {
                Ok(self.cursors.lock_ok().get(&tier).copied())
            }
            fn ingest(
                &self,
                page: SyncPage,
                _kinds: SyncKinds,
            ) -> std::result::Result<(), MirrorError> {
                self.cursors.lock_ok().insert(
                    page.tier,
                    Cursor {
                        epoch: page.epoch,
                        seq: page.last_seq,
                    },
                );
                self.pages.fetch_add(1, Ordering::SeqCst);
                Ok(())
            }
            fn sync_tiers(&self) -> &[Tier] {
                &[Tier::M1, Tier::M15]
            }
            fn truncated(
                &self,
                _tier: Tier,
                _epoch: uuid::Uuid,
                _earliest: i64,
            ) -> std::result::Result<(), MirrorError> {
                self.truncated.fetch_add(1, Ordering::SeqCst);
                Ok(())
            }
            fn enforce_budget(&self, _now: i64) -> std::result::Result<(), MirrorError> {
                self.budgets.fetch_add(1, Ordering::SeqCst);
                Ok(())
            }
        }
        let hello = fixture_hello();
        let epoch = hello.db_instance_uuid;
        let mirror = Arc::new(Mirror {
            cursors: Mutex::new(HashMap::new()),
            pages: AtomicU32::new(0),
            budgets: AtomicU32::new(0),
            truncated: AtomicU32::new(0),
        });
        let source = fixture_source(Some(mirror.clone()));
        let (client, mut peer) = tokio::io::duplex(1024 * 1024);
        let session = SshSession::test(client, hello);
        let (done_tx, done_rx) = tokio::sync::oneshot::channel();
        let remote = tokio::spawn(async move {
            codec::write(
                &mut peer,
                &Message::SourceStatus(statglass_proto::SourceStatus {
                    history_available: true,
                    ..Default::default()
                }),
            )
            .await
            .unwrap();
            let mut truncated = false;
            let mut seen = 0;
            loop {
                match codec::read(&mut peer).await.unwrap() {
                    Message::Ping { nonce, t0_ms } => {
                        codec::write(
                            &mut peer,
                            &Message::Pong {
                                nonce,
                                t0_ms,
                                t_remote_ms: 9_000_000,
                            },
                        )
                        .await
                        .unwrap();
                        codec::write(
                            &mut peer,
                            &Message::HostSummary(statglass_proto::HostSummary {
                                ts_ms: 1,
                                online: true,
                                headline: vec![],
                            }),
                        )
                        .await
                        .unwrap();
                    }
                    Message::SyncRequest(request) => {
                        if !truncated {
                            truncated = true;
                            codec::write(
                                &mut peer,
                                &Message::Truncated {
                                    tier: request.tier,
                                    earliest_ts_ms: 100,
                                    epoch,
                                },
                            )
                            .await
                            .unwrap();
                            continue;
                        }
                        if seen == 0 {
                            assert!(request.after.is_none());
                            assert!(request.from_ms.unwrap() >= 100);
                        }
                        let last = request.after.map_or(0, |c| c.seq) + 1;
                        codec::write(
                            &mut peer,
                            &Message::SyncPage(SyncPage {
                                tier: request.tier,
                                epoch,
                                layouts: vec![],
                                rows: vec![],
                                gaps: vec![],
                                events: vec![],
                                last_seq: last,
                                more: last < 4,
                            }),
                        )
                        .await
                        .unwrap();
                        seen += 1;
                        if seen == 8 {
                            let _ = done_tx.send(());
                            tokio::time::sleep(Duration::from_secs(5)).await;
                            break;
                        }
                    }
                    Message::Interest(_) => {}
                    message => panic!("unexpected {message:?}"),
                }
            }
        });
        let runner = source.clone();
        let sink = SourceSink {
            live: Default::default(),
            store: None,
        };
        let task = tokio::spawn(async move {
            let mut control = runner.control.subscribe();
            let mut status = ConnectionStatus::default();
            session_loop(
                &runner,
                &sink,
                session,
                &mut control,
                &mut status,
                &ControlState::default(),
                None,
            )
            .await
        });
        tokio::time::timeout(Duration::from_secs(2), done_rx)
            .await
            .unwrap()
            .unwrap();
        crate::test_support::eventually("all 8 pages", crate::test_support::WAIT, || {
            mirror.pages.load(Ordering::SeqCst) == 8
        })
        .await;
        assert_eq!(mirror.pages.load(Ordering::SeqCst), 8);
        assert_eq!(mirror.budgets.load(Ordering::SeqCst), 8);
        assert_eq!(mirror.truncated.load(Ordering::SeqCst), 1);
        assert!(
            source.clock.now_ms().unwrap() >= 9_000_000,
            "stale summary must not replace Pong wall clock"
        );
        source.control.send_modify(|state| state.stop = true);
        assert!(
            tokio::time::timeout(Duration::from_secs(1), task)
                .await
                .unwrap()
                .unwrap()
                .unwrap()
                .is_none()
        );
        remote.abort();
    }
}
