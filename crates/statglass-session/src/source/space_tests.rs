//! Disk space calls on a source with an agent and a sudo session (D-170): which of the two
//! answers, and what ends the sudo one.
use super::RemoteSource;
use super::control::{Control, Runner};
use super::sudo_slot::SudoSlot;
use crate::calls::Line;
use crate::test_support::{WAIT, bare_host, endpoint, eventually, fixture_hello};
use crate::{
    BoxFuture, Close, DialFailure, DialedStream, Dialer, Endpoint, RemoteCommand, RemoteError,
    Result, Route, StderrTail, SudoSpace, Target, codec,
};
use statglass_engine::SourceControl;
use statglass_proto::{Answer, ErrorCode, Message, Query};
use statglass_schema::disk_space::{
    SUDO_REPORT_IDS, SpacePhase, SpaceReport, SpaceScanStatus, SpaceTarget, SpaceVolume,
};
use statglass_schema::lock::LockExt;
use statglass_schema::{HostId, OsKind};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use tokio::io::DuplexStream;
use tokio::sync::watch;
use tokio::time::Instant;
use uuid::Uuid;

const LOCAL: HostId = HostId(Uuid::from_u128(9));
const HOST: HostId = HostId(Uuid::from_u128(1));
const LOST: &str = "The sudo scan's connection to prod ended, so its report is gone.";
const CANCELLED: &str = "The scan was cancelled";
const BUSY: &str = "a scan is already running";
const GONE: &str = "this report is no longer available; scan again";
const NO_VOLUME: &str = "/gone is not a volume StatGlass can scan";

fn root() -> SpaceVolume {
    SpaceVolume {
        mount: "/".into(),
        name: "/".into(),
        is_boot: true,
        used_bytes: 100.0,
        total_bytes: 200.0,
        protected: Vec::new(),
    }
}

fn report(id: u32) -> SpaceReport {
    SpaceReport {
        id,
        volume: root(),
        finished_ms: 0.0,
        duration_ms: 0.0,
        items: 0.0,
        used_bytes: 100.0,
        files_bytes: 60.0,
        volumes_bytes: 0.0,
        other_bytes: Some(40.0),
        unreadable: 0,
        unreadable_paths: Vec::new(),
        skipped: Vec::new(),
        truncated: false,
        visibility: None,
    }
}

/// One scan service, as the agent and the root process each run one.
struct Scanner {
    name: &'static str,
    state: Mutex<(SpacePhase, u32, Option<u32>)>,
    asked: Mutex<Vec<Query>>,
    /// Takes requests without answering them.
    muted: AtomicBool,
}

impl Scanner {
    /// Its scans get the ids after `before`.
    fn new(name: &'static str, before: u32) -> Arc<Self> {
        Arc::new(Self {
            name,
            state: Mutex::new((SpacePhase::Idle, before, None)),
            asked: Mutex::default(),
            muted: AtomicBool::new(false),
        })
    }

    fn finish(&self) {
        let mut state = self.state.lock_ok();
        *state = (SpacePhase::Done, state.1, Some(state.1));
    }

    fn was_asked(&self, query: &Query) -> bool {
        self.asked.lock_ok().contains(query)
    }

    fn status(&self) -> SpaceScanStatus {
        let (phase, id, _) = *self.state.lock_ok();
        SpaceScanStatus {
            phase,
            report_id: matches!(phase, SpacePhase::Scanning | SpacePhase::Done).then_some(id),
            volume: (phase != SpacePhase::Idle).then(|| "/".into()),
            elapsed_ms: 0.0,
            items: 0.0,
            measured_bytes: 0.0,
            used_bytes: 100.0,
            current: None,
            error: None,
        }
    }

    fn answer(&self, query: Query) -> Answer {
        self.asked.lock_ok().push(query.clone());
        let refuse = |message: &str| Answer::Error {
            code: ErrorCode::Internal,
            message: message.into(),
        };
        match query {
            Query::SpaceStart { volume, .. } if volume == "/gone" => refuse(NO_VOLUME),
            Query::SpaceStart { .. } => {
                let mut state = self.state.lock_ok();
                if state.0 == SpacePhase::Scanning {
                    return refuse(BUSY);
                }
                *state = (SpacePhase::Scanning, state.1 + 1, state.2);
                drop(state);
                Answer::SpaceStatus(self.status())
            }
            Query::SpaceStatus => Answer::SpaceStatus(self.status()),
            Query::SpaceReport => {
                Answer::SpaceReport(self.state.lock_ok().2.map(|id| Box::new(report(id))))
            }
            Query::SpaceVolumes => Answer::SpaceVolumes(vec![SpaceVolume {
                name: self.name.into(),
                ..root()
            }]),
            Query::SpacePath { report, .. } if self.state.lock_ok().2 == Some(report) => {
                Answer::SpacePath(self.name.into())
            }
            Query::SpaceCancel => {
                let mut state = self.state.lock_ok();
                if state.0 == SpacePhase::Scanning {
                    state.0 = SpacePhase::Cancelled;
                }
                Answer::Done
            }
            Query::SpaceClear => {
                let mut state = self.state.lock_ok();
                *state = (SpacePhase::Idle, state.1, None);
                Answer::Done
            }
            _ => refuse(GONE),
        }
    }

    /// Answers every request on `stream` until the controller hangs up.
    async fn serve(self: Arc<Self>, mut stream: DuplexStream) {
        while let Ok(message) = codec::read(&mut stream).await {
            let reply = match message {
                Message::Request { query, .. } if self.muted.load(Ordering::SeqCst) => {
                    self.asked.lock_ok().push(query);
                    continue;
                }
                Message::Request { id, query } => Message::Reply {
                    id,
                    answer: self.answer(query),
                },
                Message::Ping { nonce, t0_ms } => Message::Pong {
                    nonce,
                    t0_ms,
                    t_remote_ms: t0_ms,
                },
                _ => continue,
            };
            if codec::write(&mut stream, &reply).await.is_err() {
                return;
            }
        }
    }
}

struct NothingToClose;
impl Close for NothingToClose {
    fn close(self: Box<Self>) -> BoxFuture<'static, ()> {
        Box::pin(async {})
    }
}

/// Dials the root process, and can hold a dial or cut the connection.
struct SudoDialer {
    scanner: Arc<Scanner>,
    dials: AtomicUsize,
    /// A dial waits until this is true.
    reachable: watch::Sender<bool>,
    /// The id the root process greets with.
    identity: Mutex<HostId>,
    serving: Mutex<Option<tokio::task::JoinHandle<()>>>,
}

impl SudoDialer {
    fn dials(&self) -> usize {
        self.dials.load(Ordering::SeqCst)
    }

    fn cut(&self) {
        self.serving.lock_ok().take().expect("a session").abort();
    }

    /// Whether the last session's stream was closed by the controller.
    fn hung_up(&self) -> bool {
        self.serving
            .lock_ok()
            .as_ref()
            .is_some_and(tokio::task::JoinHandle::is_finished)
    }
}

impl Dialer for SudoDialer {
    fn dial<'a>(
        &'a self,
        endpoint: &'a Endpoint,
        _: &'a Target,
    ) -> BoxFuture<'a, Result<DialedStream>> {
        Box::pin(async move {
            assert!(matches!(endpoint.command, RemoteCommand::SudoSpace { .. }));
            self.dials.fetch_add(1, Ordering::SeqCst);
            let mut reachable = self.reachable.subscribe();
            let _ = reachable.wait_for(|on| *on).await;
            let (client, mut host) = tokio::io::duplex(64 * 1024);
            let scanner = self.scanner.clone();
            let identity = *self.identity.lock_ok();
            *self.serving.lock_ok() = Some(tokio::spawn(async move {
                let mut hello = fixture_hello();
                hello.host = bare_host(1, "prod", OsKind::Linux).identity();
                hello.host.id = identity;
                let hello = Message::Hello(Box::new(hello));
                if codec::write(&mut host, &hello).await.is_ok() {
                    scanner.serve(host).await;
                }
            }));
            let (reader, writer) = tokio::io::split(client);
            Ok(DialedStream {
                reader: Box::pin(reader),
                writer: Box::pin(writer),
                stderr: StderrTail::default(),
                close: Box::new(NothingToClose),
            })
        })
    }

    fn classify(&self, _: &DialFailure<'_>) -> RemoteError {
        RemoteError::Transport("the host hung up".into())
    }
}

struct Setup {
    source: Arc<RemoteSource>,
    agent: Arc<Scanner>,
    sudo: Arc<Scanner>,
    dialer: Arc<SudoDialer>,
}

/// Runs `test` on a source connected to its agent, whose host can be scanned with sudo.
async fn connected<F: Future<Output = ()>>(test: impl FnOnce(Arc<Setup>) -> F) {
    let agent = Scanner::new("agent", 0);
    let sudo = Scanner::new("sudo", SUDO_REPORT_IDS);
    let dialer = Arc::new(SudoDialer {
        scanner: sudo.clone(),
        dials: AtomicUsize::new(0),
        reachable: watch::Sender::new(true),
        identity: Mutex::new(HOST),
        serving: Mutex::default(),
    });
    let mut host = endpoint(&[(Route::Lan, "prod")]);
    host.command = RemoteCommand::Agent {
        bin: "/home/riley/.local/bin/statglass-agent".into(),
        system: false,
        socket: None,
    };
    let source = RemoteSource::new(
        bare_host(1, "prod", OsKind::Linux),
        LOCAL,
        dialer.clone(),
        host,
        Arc::new(|_| {}),
        None,
    );
    let (peer, line) = source.test_query_peer(true);
    let setup = Arc::new(Setup {
        source: source.clone(),
        agent: agent.clone(),
        sudo,
        dialer,
    });
    tokio::select! {
        () = test(setup) => {}
        ended = line => panic!("the agent's session ended: {ended:?}"),
        () = agent.serve(peer) => panic!("the agent stopped"),
    }
}

fn refused<T: std::fmt::Debug>(result: Result<T>) -> String {
    match result {
        Err(RemoteError::Refused(text)) => text,
        other => panic!("expected a refusal, got {other:?}"),
    }
}

impl Setup {
    /// A finished agent report, then a finished sudo report.
    async fn both_reports(&self) -> (u32, u32) {
        let ordinary = self.source.space_start("/".into()).await.unwrap();
        self.agent.finish();
        let root = self.source.space_start_sudo("/".into()).await.unwrap();
        self.sudo.finish();
        (ordinary.report_id.unwrap(), root.report_id.unwrap())
    }

    async fn root_process_ended(&self) {
        eventually("the root process to lose its input", WAIT, || {
            self.dialer.hung_up()
        })
        .await;
    }

    /// Takes the agent's session away, as a dropped connection does.
    fn lose_agent(&self) {
        *self.source.line.lock_ok() = Line::Down;
    }

    async fn path(&self, report: u32) -> Result<String> {
        let target = SpaceTarget::Node { id: 0 };
        self.source.space_path(report, target).await
    }

    async fn shown_report(&self) -> Option<u32> {
        self.source.space_report().await.unwrap().map(|r| r.id)
    }
}

#[tokio::test(start_paused = true)]
async fn each_report_is_read_where_it_was_made() {
    connected(|s| async move {
        let (ordinary, root) = s.both_reports().await;
        assert!(root >= SUDO_REPORT_IDS, "{root}");
        assert_eq!(s.path(ordinary).await.unwrap(), "agent");
        assert_eq!(s.path(root).await.unwrap(), "sudo");
        assert_eq!(s.shown_report().await, Some(root));
        let status = s.source.space_status().await.unwrap();
        assert_eq!(
            (status.phase, status.report_id),
            (SpacePhase::Done, Some(root))
        );
        assert_eq!(s.source.space_volumes().await.unwrap()[0].name, "agent");
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn a_lost_connection_is_said_until_the_next_start_or_clear() {
    connected(|s| async move {
        for cleared in [true, false] {
            let (ordinary, root) = s.both_reports().await;
            s.dialer.cut();
            assert_eq!(refused(s.path(root).await), LOST);
            for _ in 0..2 {
                let status = s.source.space_status().await.unwrap();
                assert_eq!(status.phase, SpacePhase::Failed);
                assert_eq!(status.report_id, None);
                assert_eq!(status.volume.as_deref(), Some("/"));
                assert_eq!(status.error.as_deref(), Some(LOST));
            }
            assert_eq!(s.shown_report().await, Some(ordinary), "the agent's own");
            if cleared {
                s.source.space_clear().await.unwrap();
                let status = s.source.space_status().await.unwrap();
                assert_eq!(status.phase, SpacePhase::Idle);
            } else {
                s.source.space_start("/".into()).await.unwrap();
                let status = s.source.space_status().await.unwrap();
                assert_eq!(status.phase, SpacePhase::Scanning);
            }
        }
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn another_sudo_scan_uses_the_session_that_is_open() {
    connected(|s| async move {
        let (_, first) = s.both_reports().await;
        let second = s.source.space_start_sudo("/".into()).await.unwrap();
        assert_ne!(second.report_id, Some(first));
        assert_eq!(s.dialer.dials(), 1);
        // The report from before stays readable while the new scan runs.
        assert_eq!(s.path(first).await.unwrap(), "sudo");
        assert_eq!(refused_scan(&s).await, BUSY);
        assert_eq!(s.dialer.dials(), 1);
    })
    .await;
}

async fn refused_scan(s: &Setup) -> String {
    match s.source.space_start_sudo("/".into()).await {
        Err(RemoteError::Refused(text) | RemoteError::Internal(text)) => text,
        other => panic!("expected a refusal, got {other:?}"),
    }
}

#[tokio::test(start_paused = true)]
async fn a_scan_the_agent_is_running_refuses_sudo_before_connecting() {
    connected(|s| async move {
        s.source.space_start("/".into()).await.unwrap();
        assert_eq!(refused(s.source.space_start_sudo("/".into()).await), BUSY);
        assert_eq!(s.dialer.dials(), 0);
        let status = s.source.space_status().await.unwrap();
        assert_eq!(status.phase, SpacePhase::Scanning);
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn cancel_reaches_the_session_that_is_scanning() {
    connected(|s| async move {
        s.source.space_start_sudo("/".into()).await.unwrap();
        s.source.space_cancel().await.unwrap();
        assert!(s.sudo.was_asked(&Query::SpaceCancel));
        assert!(!s.agent.was_asked(&Query::SpaceCancel));
        let status = s.source.space_status().await.unwrap();
        assert_eq!(status.phase, SpacePhase::Cancelled);

        s.source.space_clear().await.unwrap();
        s.source.space_start("/".into()).await.unwrap();
        s.source.space_cancel().await.unwrap();
        assert!(s.agent.was_asked(&Query::SpaceCancel));
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn a_sudo_scan_that_stops_without_a_report_ends_its_session() {
    for stopped in [SpacePhase::Cancelled, SpacePhase::Failed] {
        connected(|s| async move {
            s.source.space_start_sudo("/".into()).await.unwrap();
            if stopped == SpacePhase::Cancelled {
                s.source.space_cancel().await.unwrap();
            } else {
                s.sudo.state.lock_ok().0 = SpacePhase::Failed;
                s.source.space_status().await.unwrap();
            }
            s.root_process_ended().await;
            for _ in 0..2 {
                let status = s.source.space_status().await.unwrap();
                assert_eq!(status.phase, stopped, "still said");
                assert_eq!(status.volume.as_deref(), Some("/"));
            }
            s.source.space_clear().await.unwrap();
            let status = s.source.space_status().await.unwrap();
            assert_eq!(status.phase, SpacePhase::Idle);
        })
        .await;
    }
}

#[tokio::test(start_paused = true)]
async fn a_cancelled_scan_keeps_the_session_of_an_earlier_sudo_report() {
    connected(|s| async move {
        let (_, first) = s.both_reports().await;
        s.source.space_start_sudo("/".into()).await.unwrap();
        s.source.space_cancel().await.unwrap();
        let status = s.source.space_status().await.unwrap();
        assert_eq!(status.phase, SpacePhase::Cancelled);
        assert_eq!(s.shown_report().await, Some(first));
        assert!(!s.dialer.hung_up());
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn the_agents_report_shows_until_a_sudo_scan_has_its_own() {
    connected(|s| async move {
        let ordinary = s.source.space_start("/".into()).await.unwrap().report_id;
        s.agent.finish();
        s.dialer.reachable.send_replace(false);
        let while_connecting = async {
            eventually("the dial", WAIT, || s.dialer.dials() == 1).await;
            assert_eq!(s.shown_report().await, ordinary);
            let status = s.source.space_status().await.unwrap();
            assert_eq!(
                (status.phase, status.report_id),
                (SpacePhase::Done, ordinary)
            );
            s.dialer.reachable.send_replace(true);
        };
        let (started, ()) = tokio::join!(s.source.space_start_sudo("/".into()), while_connecting);
        assert_eq!(started.unwrap().phase, SpacePhase::Scanning);
        assert_eq!(s.shown_report().await, ordinary, "while root scans");
        s.source.space_cancel().await.unwrap();
        assert_eq!(s.shown_report().await, ordinary, "after the cancel");
    })
    .await;
}

/// What the user, the dashboard or the Mac can do that a sudo scan doesn't outlive.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Interruption {
    Clear,
    Start,
    Sleep,
    Stop,
    Cancel,
}

impl Interruption {
    async fn happen(self, source: &Arc<RemoteSource>) {
        match self {
            Self::Clear => source.space_clear().await.unwrap(),
            Self::Start => drop(source.space_start("/".into()).await.unwrap()),
            Self::Sleep => source.sleep(),
            Self::Stop => Control {
                source: source.clone(),
                runner: Runner::Thread(None),
            }
            .stop(),
            Self::Cancel => source.space_cancel().await.unwrap(),
        }
    }
}

#[tokio::test(start_paused = true)]
async fn a_live_sudo_session_ends_with_what_it_was_for() {
    for end in [
        Interruption::Clear,
        Interruption::Start,
        Interruption::Sleep,
        Interruption::Stop,
    ] {
        connected(|s| async move {
            let (_, root) = s.both_reports().await;
            end.happen(&s.source).await;
            s.root_process_ended().await;
            assert!(s.path(root).await.is_err(), "{end:?}");
        })
        .await;
    }
    connected(|s| async move {
        let (_, root) = s.both_reports().await;
        s.source.space_cancel().await.unwrap();
        assert_eq!(
            s.shown_report().await,
            Some(root),
            "cancel leaves a finished one"
        );
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn a_session_still_connecting_is_abandoned() {
    for end in [
        Interruption::Clear,
        Interruption::Start,
        Interruption::Sleep,
        Interruption::Stop,
        Interruption::Cancel,
    ] {
        connected(|s| async move {
            s.dialer.reachable.send_replace(false);
            let interrupt = async {
                eventually("the dial", WAIT, || s.dialer.dials() == 1).await;
                assert_eq!(refused_scan(&s).await, BUSY, "one start at a time");
                end.happen(&s.source).await;
                s.dialer.reachable.send_replace(true);
            };
            let (started, ()) = tokio::join!(s.source.space_start_sudo("/".into()), interrupt);
            assert_eq!(refused(started), CANCELLED, "{end:?}");
            assert!(s.sudo.asked.lock_ok().is_empty(), "{end:?}: no scan starts");
            let scanning = s.source.space_status().await.unwrap().phase;
            let expected = match end {
                Interruption::Start => SpacePhase::Scanning,
                _ => SpacePhase::Idle,
            };
            assert_eq!(scanning, expected, "{end:?}");
        })
        .await;
    }
}

#[tokio::test(start_paused = true)]
async fn sleep_leaves_an_open_sudo_report_lost() {
    connected(|s| async move {
        let (ordinary, root) = s.both_reports().await;
        // A Mac can announce sleep more than once.
        for _ in 0..2 {
            s.source.sleep();
            assert_eq!(refused(s.path(root).await), LOST);
            let status = s.source.space_status().await.unwrap();
            assert_eq!(status.phase, SpacePhase::Failed);
            assert_eq!(status.error.as_deref(), Some(LOST));
        }
        assert_eq!(s.shown_report().await, Some(ordinary), "the agent's own");
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn a_sudo_start_after_the_session_ended_connects_again() {
    connected(|s| async move {
        s.both_reports().await;
        s.source.space_start_sudo("/data".into()).await.unwrap();
        s.dialer.cut();
        let status = s.source.space_status().await.unwrap();
        assert_eq!(status.volume.as_deref(), Some("/data"), "the last scan's");
        // A new root process has no scan running; the fake is the same one throughout.
        s.sudo.finish();
        s.source.space_start_sudo("/".into()).await.unwrap();
        assert_eq!(s.dialer.dials(), 2);

        // This time nothing has asked the session since it ended.
        s.dialer.cut();
        let session = s.source.sudo.lock_ok().session().unwrap();
        eventually("the session to end", WAIT, || !session.is_open()).await;
        s.sudo.finish();
        s.source.space_start_sudo("/".into()).await.unwrap();
        assert_eq!(s.dialer.dials(), 3);
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn a_scan_interrupted_after_connecting_does_not_stay_running() {
    for end in [
        Interruption::Clear,
        Interruption::Start,
        Interruption::Sleep,
        Interruption::Stop,
        Interruption::Cancel,
    ] {
        connected(|s| async move {
            s.sudo.muted.store(true, Ordering::SeqCst);
            let interrupt = async {
                eventually("the root scan to be asked for", WAIT, || {
                    !s.sudo.asked.lock_ok().is_empty()
                })
                .await;
                end.happen(&s.source).await;
            };
            let (started, ()) = tokio::join!(s.source.space_start_sudo("/".into()), interrupt);
            assert_eq!(refused(started), CANCELLED, "{end:?}");
            s.root_process_ended().await;
        })
        .await;
    }
}

#[tokio::test(start_paused = true)]
async fn a_dial_that_never_answers_ends_with_its_start() {
    connected(|s| async move {
        s.dialer.reachable.send_replace(false);
        let cancel = async {
            eventually("the dial", WAIT, || s.dialer.dials() == 1).await;
            s.source.space_cancel().await.unwrap();
            Instant::now()
        };
        let (started, cancelled_at) = tokio::join!(s.source.space_start_sudo("/".into()), cancel);
        assert_eq!(refused(started), CANCELLED);
        assert_eq!(Instant::now(), cancelled_at, "no wait for the dial");

        s.dialer.reachable.send_replace(true);
        let next = s.source.space_start_sudo("/".into()).await.unwrap();
        assert_eq!(next.phase, SpacePhase::Scanning);
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn a_start_its_caller_gave_up_on_does_not_refuse_the_next() {
    connected(|s| async move {
        s.dialer.reachable.send_replace(false);
        tokio::select! {
            started = s.source.space_start_sudo("/".into()) => panic!("answered: {started:?}"),
            () = eventually("the dial", WAIT, || s.dialer.dials() == 1) => {}
        }
        s.dialer.reachable.send_replace(true);
        s.source.space_start_sudo("/".into()).await.unwrap();
        assert_eq!(s.dialer.dials(), 2);
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn a_first_scan_the_root_process_refuses_ends_its_session() {
    connected(|s| async move {
        let refusal = s.source.space_start_sudo("/gone".into()).await;
        assert!(
            matches!(&refusal, Err(RemoteError::Internal(text)) if text == NO_VOLUME),
            "{refusal:?}"
        );
        s.root_process_ended().await;
        let status = s.source.space_status().await.unwrap();
        assert_eq!(status.phase, SpacePhase::Idle);

        s.source.space_start_sudo("/".into()).await.unwrap();
        assert_eq!(s.dialer.dials(), 2);
        // An open session outlives a refusal: it may still hold a report.
        s.sudo.finish();
        assert!(s.source.space_start_sudo("/gone".into()).await.is_err());
        assert!(
            s.shown_report()
                .await
                .is_some_and(|id| id >= SUDO_REPORT_IDS)
        );
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn another_host_at_the_address_gets_no_scan() {
    connected(|s| async move {
        let stranger = HostId(Uuid::from_u128(77));
        *s.dialer.identity.lock_ok() = stranger;
        let started = s.source.space_start_sudo("/".into()).await;
        assert!(
            matches!(
                &started,
                Err(RemoteError::IdentityMismatch { expected, actual, .. })
                    if (*expected, *actual) == (HOST, stranger)
            ),
            "{started:?}"
        );
        assert!(s.sudo.asked.lock_ok().is_empty());

        *s.dialer.identity.lock_ok() = HOST;
        s.source.space_start_sudo("/".into()).await.unwrap();
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn a_sudo_report_nothing_holds_is_refused_without_asking_the_agent() {
    connected(|s| async move {
        assert_eq!(refused(s.path(SUDO_REPORT_IDS).await), GONE);
        let largest = s.source.space_largest_files(SUDO_REPORT_IDS).await;
        assert_eq!(refused(largest), GONE);
        let folder = s.source.space_subtree(SUDO_REPORT_IDS, None).await;
        assert_eq!(refused(folder), GONE);
        assert!(s.agent.asked.lock_ok().is_empty());
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn the_sudo_scan_ends_even_when_the_agent_cannot_be_reached() {
    for end in [Interruption::Clear, Interruption::Start] {
        connected(|s| async move {
            let (_, root) = s.both_reports().await;
            s.lose_agent();
            let unreachable = match end {
                Interruption::Clear => s.source.space_clear().await.err(),
                _ => s.source.space_start("/".into()).await.err(),
            };
            assert!(
                matches!(unreachable, Some(RemoteError::Transport(_))),
                "{unreachable:?}"
            );
            s.root_process_ended().await;
            assert_eq!(refused(s.path(root).await), GONE, "{end:?}");
        })
        .await;
    }
}

#[tokio::test(start_paused = true)]
async fn clear_does_not_wait_for_a_read_in_flight() {
    connected(|s| async move {
        let (_, root) = s.both_reports().await;
        s.sudo.muted.store(true, Ordering::SeqCst);
        let before = Instant::now();
        let clear = async {
            let target = SpaceTarget::Node { id: 0 };
            let read = Query::SpacePath {
                report: root,
                target,
            };
            eventually("the read", WAIT, || s.sudo.was_asked(&read)).await;
            s.source.space_clear().await.unwrap();
            s.root_process_ended().await;
        };
        let (read, ()) = tokio::join!(s.path(root), clear);
        assert_eq!(refused(read), GONE);
        assert!(before.elapsed() < crate::calls::ANSWER_WITHIN);
    })
    .await;
}

/// On several threads a slot can change between a session's last answer and the call that
/// reports it. These steps are taken by hand, since one test thread never interleaves them.
#[tokio::test(start_paused = true)]
async fn news_of_an_earlier_session_does_not_touch_the_slot() {
    connected(|s| async move {
        let open = || SudoSpace::open(&*s.dialer, &s.source.endpoint, LOCAL, HOST);
        let mut slot = SudoSlot::default();

        let abandoned = slot.begin_start().unwrap();
        slot.end();
        let late = slot.opened(abandoned.generation, open().await.unwrap(), "/".into());
        assert_eq!(refused(late), CANCELLED);
        assert!(slot.session().is_none());
        s.root_process_ended().await;

        let first = slot.begin_start().unwrap();
        slot.opened(first.generation, open().await.unwrap(), "/".into())
            .unwrap();
        let earlier = slot.session().unwrap();
        slot.end();
        let second = slot.begin_start().unwrap();
        slot.opened(second.generation, open().await.unwrap(), "/".into())
            .unwrap();
        slot.lose(&earlier);
        assert!(slot.session().is_some_and(|session| session.is_open()));
        assert_eq!(slot.ended_status("prod"), None);
    })
    .await;
}
