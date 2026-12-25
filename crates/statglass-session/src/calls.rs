//! Client-side remote queries (D-117): send requests, match replies to callers by id, and
//! run the session itself when it carries nothing else.
use crate::source::policy::heartbeat_lost;
use crate::{RemoteError, Result, codec};
use statglass_proto::{
    ADDRESSES_QUERY_FEATURE, Answer, ErrorCode, HISTORY_QUERY_FEATURE, Message, QUERY_FEATURE,
    Query, RECENT_SAMPLES_FEATURE, USAGE_HISTORY_FEATURE,
};
use statglass_schema::lock::LockExt;
use std::collections::{BTreeSet, HashMap};
use std::ops::Deref;
use std::sync::Mutex;
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::sync::{mpsc, oneshot};
use tokio::time::{Instant, Interval, MissedTickBehavior};

/// A query from the controller, and where its answer goes.
pub(crate) struct Call {
    query: Query,
    answer: oneshot::Sender<Answer>,
}

/// The controller's way to its host's current session.
#[derive(Default)]
pub(crate) enum Line {
    #[default]
    Down,
    /// Connected to a host that does not answer queries (no `query.v1`).
    Old,
    Up {
        calls: mpsc::Sender<Call>,
        features: BTreeSet<String>,
    },
}

/// Calls a session takes at once before the caller is told to back off.
const QUEUED: usize = 16;
/// How long a query waits for its answer before the host counts as busy.
pub(crate) const ANSWER_WITHIN: Duration = Duration::from_secs(15);
/// How often [`serve_queries`] pings its host.
const PING_PERIOD: Duration = Duration::from_secs(15);
/// How often [`serve_queries`] checks whether a ping is due or its answer is overdue.
const HEARTBEAT_CHECK: Duration = Duration::from_secs(1);

/// Asks the host on `line` and waits up to `timeout` for its answer. An
/// `Answer::Error` is the host's own refusal; connection failures and a host too busy or
/// slow to answer are errors.
pub(crate) async fn call(line: &Mutex<Line>, query: Query, timeout: Duration) -> Result<Answer> {
    let required = match &query {
        Query::HistoricalUsage(_) | Query::UsageProcesses(_) => Some((
            USAGE_HISTORY_FEATURE,
            "This host does not support usage history; update StatGlass on that host",
        )),
        Query::History(_) => Some((
            HISTORY_QUERY_FEATURE,
            "This host does not support history queries; update StatGlass on that host",
        )),
        Query::NetworkAddresses => Some((
            ADDRESSES_QUERY_FEATURE,
            "Addresses are not available from this host",
        )),
        Query::RecentSamples(_) => Some((
            RECENT_SAMPLES_FEATURE,
            "This host does not send recent samples; update StatGlass on that host",
        )),
        _ => None,
    };
    let calls = match &*line.lock_ok() {
        Line::Up { calls, features } => {
            if let Some((feature, message)) = required
                && !features.contains(feature)
            {
                return Err(RemoteError::Unsupported(message.into()));
            }
            calls.clone()
        }
        Line::Old => {
            if let Some((_, message)) = required {
                return Err(RemoteError::Unsupported(message.into()));
            }
            return Err(RemoteError::Incompatible(
                "this host's StatGlass is too old to answer; update it".into(),
            ));
        }
        Line::Down => return Err(RemoteError::Transport("the host is not connected".into())),
    };
    let (answer, answered) = oneshot::channel();
    calls
        .try_send(Call { query, answer })
        .map_err(|e| match e {
            mpsc::error::TrySendError::Full(_) => {
                RemoteError::Busy("too many requests to the host".into())
            }
            mpsc::error::TrySendError::Closed(_) => disconnected(),
        })?;
    match tokio::time::timeout(timeout, answered).await {
        Ok(Ok(answer)) => Ok(answer),
        Ok(Err(_)) => Err(disconnected()),
        Err(_) => Err(RemoteError::Busy("the host did not answer in time".into())),
    }
}

fn disconnected() -> RemoteError {
    RemoteError::Transport("the host disconnected".into())
}

/// The value `pick` takes from `answer`.
///
/// # Errors
///
/// The host's own refusal by its code, `Unsupported` for an answer from a newer host that
/// this build can't read, and `Protocol` for an answer `pick` doesn't take.
pub(crate) fn accept<T>(answer: Answer, pick: impl FnOnce(Answer) -> Option<T>) -> Result<T> {
    match answer {
        Answer::Error { code, message } => Err(match code {
            ErrorCode::Unsupported => RemoteError::Unsupported(message),
            ErrorCode::HistoryUnavailable => RemoteError::HistoryUnavailable(message),
            ErrorCode::InvalidArgument => RemoteError::InvalidArgument(message),
            ErrorCode::Busy => RemoteError::Busy(message),
            ErrorCode::Internal => RemoteError::Internal(message),
            ErrorCode::Stale => RemoteError::Stale(message),
            _ => RemoteError::Refused(message),
        }),
        Answer::Unknown => Err(RemoteError::Unsupported(
            "This host sent an answer this version can't read. Update StatGlass on this device."
                .into(),
        )),
        answer => pick(answer)
            .ok_or_else(|| RemoteError::Protocol("the host sent an unexpected answer".into())),
    }
}

/// Opens `line` for one session, which takes calls from the returned receiver. Dropping
/// the guard puts the line down; calls still queued or pending then fail as disconnected.
/// A session that runs in its own task passes an `Arc`, so the guard can move there.
pub(crate) fn open<L: Deref<Target = Mutex<Line>>>(
    line: L,
    features: BTreeSet<String>,
) -> (LineGuard<L>, mpsc::Receiver<Call>) {
    let (calls, queued) = mpsc::channel(QUEUED);
    *line.lock_ok() = if features.contains(QUERY_FEATURE) {
        Line::Up { calls, features }
    } else {
        Line::Old
    };
    (LineGuard(line), queued)
}

pub(crate) struct LineGuard<L: Deref<Target = Mutex<Line>>>(L);

impl<L: Deref<Target = Mutex<Line>>> Drop for LineGuard<L> {
    fn drop(&mut self) {
        *self.0.lock_ok() = Line::Down;
    }
}

/// Controller side: one session's calls awaiting a reply.
#[derive(Default)]
pub(crate) struct Pending {
    next_id: u32,
    waiting: HashMap<u32, oneshot::Sender<Answer>>,
}

impl Pending {
    /// The request to send for `call`.
    pub(crate) fn request(&mut self, call: Call) -> Message {
        // A caller that gave up still gets its reply from the host; forget it now.
        self.waiting.retain(|_, answer| !answer.is_closed());
        let id = self.next_id;
        self.next_id = self.next_id.wrapping_add(1);
        self.waiting.insert(id, call.answer);
        Message::Request {
            id,
            query: call.query,
        }
    }

    /// Hands a reply to its caller; a reply nobody waits for is dropped.
    pub(crate) fn reply(&mut self, id: u32, answer: Answer) {
        if let Some(waiting) = self.waiting.remove(&id) {
            let _ = waiting.send(answer);
        }
    }
}

/// Runs a session that carries nothing but queries until it ends, and returns why: sends
/// the queued `calls`, hands each reply to its caller, and pings the host. `line` goes
/// down when the session ends, which fails every call still waiting.
pub(crate) async fn serve_queries<L: Deref<Target = Mutex<Line>>>(
    reader: impl AsyncRead + Unpin + Send + 'static,
    writer: impl AsyncWrite + Unpin,
    line: LineGuard<L>,
    calls: mpsc::Receiver<Call>,
) -> RemoteError {
    let (messages, reader) = codec::reader_task(reader);
    let _reader = codec::AbortOnDrop(reader);
    let mut checks = tokio::time::interval(HEARTBEAT_CHECK);
    checks.set_missed_tick_behavior(MissedTickBehavior::Skip);
    let mut session = QuerySession {
        _line: line,
        calls,
        pending: Pending::default(),
        messages,
        writer,
        checks,
        heartbeat: Heartbeat::new(),
    };
    loop {
        if let Err(ended) = session.step().await {
            return ended;
        }
    }
}

struct QuerySession<W, L: Deref<Target = Mutex<Line>>> {
    // Fields drop in this order: a caller told that the host disconnected must already
    // find the line down.
    _line: LineGuard<L>,
    calls: mpsc::Receiver<Call>,
    pending: Pending,
    messages: mpsc::Receiver<Result<Message>>,
    writer: W,
    checks: Interval,
    heartbeat: Heartbeat,
}

impl<W: AsyncWrite + Unpin, L: Deref<Target = Mutex<Line>>> QuerySession<W, L> {
    /// Waits for the next thing to do and does it. An error ends the session.
    async fn step(&mut self) -> Result<()> {
        tokio::select! {
            // A slow write holds this loop up. What arrived meanwhile is read first, so it
            // counts as life before the next check judges the silence.
            biased;
            message = self.messages.recv() => self.receive(message),
            _ = self.checks.tick() => self.check_heartbeat().await,
            Some(call) = self.calls.recv() => {
                codec::write(&mut self.writer, &self.pending.request(call)).await
            }
        }
    }

    fn receive(&mut self, message: Option<Result<Message>>) -> Result<()> {
        let message =
            message.ok_or_else(|| RemoteError::Transport("remote stream closed".into()))??;
        self.heartbeat.last_message = Instant::now();
        match message {
            Message::Reply { id, answer } => self.pending.reply(id, answer),
            Message::Pong { nonce, .. } => self.heartbeat.answered(nonce),
            // A host also reports its status and live data, which nothing here asked for.
            _ => {}
        }
        Ok(())
    }

    /// Sends the next ping when it is due.
    async fn check_heartbeat(&mut self) -> Result<()> {
        if self.heartbeat.lost() {
            return Err(RemoteError::Transport(
                "remote application heartbeat timed out".into(),
            ));
        }
        if !self.heartbeat.due() {
            return Ok(());
        }
        let ping = Message::Ping {
            nonce: self.heartbeat.nonce,
            t0_ms: statglass_engine::wall_ms(),
        };
        codec::write(&mut self.writer, &ping).await?;
        self.heartbeat.sent();
        Ok(())
    }
}

/// When a [`QuerySession`] last pinged its host and last heard from it.
struct Heartbeat {
    /// The next ping's number, or the unanswered one's.
    nonce: u64,
    last_ping: Instant,
    unanswered: bool,
    /// When the host last sent anything at all.
    last_message: Instant,
}

impl Heartbeat {
    /// A session that has just heard its host's greeting.
    fn new() -> Self {
        let now = Instant::now();
        Self {
            nonce: 0,
            last_ping: now,
            unanswered: false,
            last_message: now,
        }
    }

    fn lost(&self) -> bool {
        self.unanswered && heartbeat_lost(Instant::now(), self.last_ping, self.last_message)
    }

    fn due(&self) -> bool {
        !self.unanswered && self.last_ping.elapsed() >= PING_PERIOD
    }

    fn sent(&mut self) {
        self.last_ping = Instant::now();
        self.unanswered = true;
    }

    fn answered(&mut self, nonce: u64) {
        if self.unanswered && nonce == self.nonce {
            self.unanswered = false;
            self.nonce = self.nonce.wrapping_add(1);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn usage(limit: u32) -> Query {
        Query::UsageByApp {
            from_ms: 0,
            to_ms: 1,
            by: statglass_schema::usage::UsageKey::Cpu,
            limit,
        }
    }

    const WAIT: Duration = Duration::from_secs(5);

    fn path(answer: Result<Answer>) -> String {
        match answer {
            Ok(Answer::SpacePath(text)) => text,
            other => panic!("expected a path, got {other:?}"),
        }
    }

    fn historical() -> Query {
        Query::HistoricalUsage(statglass_schema::durable_usage::HistoricalUsageRequest {
            host: statglass_schema::HostId(uuid::Uuid::nil()),
            from_ms: 0,
            to_ms: 60000,
            by: statglass_schema::durable_usage::HistoricalUsageMetric::Cpu,
            app_names: Vec::new(),
        })
    }

    #[tokio::test]
    async fn durable_queries_require_negotiated_support_and_never_fall_back_offline() {
        let line = Mutex::new(Line::Down);
        assert!(matches!(
            call(&line, historical(), WAIT).await,
            Err(RemoteError::Transport(_))
        ));
        let (old, queued) = open(&line, BTreeSet::new());
        assert!(matches!(
            call(&line, historical(), WAIT).await,
            Err(RemoteError::Unsupported(_))
        ));
        drop((old, queued));
        let (guard, mut queued) = open(&line, [QUERY_FEATURE.to_owned()].into());
        assert!(matches!(
            call(&line, historical(), WAIT).await,
            Err(RemoteError::Unsupported(_))
        ));
        assert!(queued.try_recv().is_err());
        let (ordinary, ()) = tokio::join!(call(&line, usage(1), WAIT), async {
            let call = queued.recv().await.unwrap();
            call.answer.send(Answer::Done).unwrap();
        });
        assert_eq!(ordinary.unwrap(), Answer::Done);
        drop((guard, queued));
        let (guard, mut queued) = open(&line, statglass_proto::local_features());
        let (durable, ()) = tokio::join!(call(&line, historical(), WAIT), async {
            let call = queued.recv().await.unwrap();
            assert_eq!(call.query, historical());
            call.answer.send(Answer::Done).unwrap();
        });
        assert_eq!(durable.unwrap(), Answer::Done);
        drop((guard, queued));
        assert!(matches!(
            call(&line, historical(), WAIT).await,
            Err(RemoteError::Transport(_))
        ));
    }

    /// Replies reach their own callers in any order; a reply for nobody is dropped.
    #[tokio::test]
    async fn replies_reach_their_callers_out_of_order() {
        let line = Mutex::new(Line::Down);
        let (_guard, mut queued) = open(&line, statglass_proto::local_features());
        let session = async {
            let mut pending = Pending::default();
            let mut ids = Vec::new();
            for _ in 0..2 {
                let Message::Request { id, query } = pending.request(queued.recv().await.unwrap())
                else {
                    panic!("expected a request")
                };
                ids.push((id, query));
            }
            assert!(matches!(ids[0].1, Query::UsageByApp { limit: 1, .. }));
            assert_ne!(ids[0].0, ids[1].0);
            pending.reply(ids[0].0.wrapping_add(100), Answer::Done);
            pending.reply(ids[1].0, Answer::SpacePath("second".into()));
            pending.reply(ids[0].0, Answer::SpacePath("first".into()));
        };
        let (first, second, ()) = tokio::join!(
            call(&line, usage(1), WAIT),
            call(&line, usage(2), WAIT),
            session
        );
        assert_eq!(path(first), "first");
        assert_eq!(path(second), "second");
    }

    /// Calls fail at once when no session is up or the host is too old, and every call
    /// still waiting fails when its session ends, sent or not.
    #[tokio::test]
    async fn calls_fail_when_the_session_is_down_old_or_ends() {
        let line = Mutex::new(Line::Down);
        assert!(matches!(
            call(&line, usage(1), WAIT).await,
            Err(RemoteError::Transport(_))
        ));
        drop(open(&line, BTreeSet::new()));
        assert!(matches!(&*line.lock_ok(), Line::Down));
        let (guard, queued) = open(&line, BTreeSet::new());
        assert!(matches!(
            call(&line, usage(1), WAIT).await,
            Err(RemoteError::Incompatible(_))
        ));
        drop((guard, queued));

        let (guard, mut queued) = open(&line, statglass_proto::local_features());
        let session = async {
            let mut pending = Pending::default();
            let _sent = pending.request(queued.recv().await.unwrap());
            tokio::task::yield_now().await;
            drop((pending, queued, guard));
        };
        let (sent, unsent, ()) = tokio::join!(
            call(&line, usage(1), WAIT),
            call(&line, usage(2), WAIT),
            session
        );
        for failed in [sent, unsent] {
            assert!(
                matches!(&failed, Err(RemoteError::Transport(m)) if m.contains("disconnected")),
                "{failed:?}"
            );
        }
        assert!(matches!(&*line.lock_ok(), Line::Down));
    }

    /// A host that never answers times the caller out, and the abandoned call is
    /// forgotten when the next one is sent.
    #[tokio::test(start_paused = true)]
    async fn an_unanswered_call_times_out_and_is_forgotten() {
        let line = Mutex::new(Line::Down);
        let (_guard, mut queued) = open(&line, statglass_proto::local_features());
        let mut pending = Pending::default();
        let (late, ()) = tokio::join!(call(&line, usage(1), Duration::from_secs(10)), async {
            let _ = pending.request(queued.recv().await.unwrap());
        });
        assert!(
            matches!(&late, Err(RemoteError::Busy(m)) if m.contains("in time")),
            "{late:?}"
        );
        let (answered, ()) = tokio::join!(call(&line, usage(2), WAIT), async {
            let Message::Request { id, .. } = pending.request(queued.recv().await.unwrap()) else {
                panic!("expected a request")
            };
            assert_eq!(pending.waiting.len(), 1);
            pending.reply(id, Answer::SpacePath("on time".into()));
        });
        assert_eq!(path(answered), "on time");
    }

    /// A session of queries only, and the host's end of its stream.
    fn query_session(
        line: &Mutex<Line>,
        buffer: usize,
    ) -> (tokio::io::DuplexStream, impl Future<Output = RemoteError>) {
        let (client, host) = tokio::io::duplex(buffer);
        let (reader, writer) = tokio::io::split(client);
        let (guard, calls) = open(line, statglass_proto::local_features());
        (host, serve_queries(reader, writer, guard, calls))
    }

    #[tokio::test(start_paused = true)]
    async fn messages_a_query_session_has_no_use_for_change_nothing() {
        let line = Mutex::new(Line::Down);
        let (mut host, session) = query_session(&line, 64 * 1024);
        let host = async {
            for unused in [
                Message::Ping { nonce: 7, t0_ms: 0 },
                Message::Live(statglass_proto::LiveFrame {
                    layout_no: 1,
                    timeline: 1,
                    ts_ms: 1,
                    interval_ms: 1000,
                    values: vec![1.0],
                    held: vec![1.0],
                    holds: vec![1000],
                }),
                Message::Pong {
                    nonce: 7,
                    t0_ms: 0,
                    t_remote_ms: 0,
                },
                Message::Reply {
                    id: 7,
                    answer: Answer::Done,
                },
            ] {
                codec::write(&mut host, &unused).await.unwrap();
            }
            // The request is the first thing the host hears: its ping got no answer, as in
            // a source's session.
            let Message::Request { id, .. } = codec::read(&mut host).await.unwrap() else {
                panic!("expected a request")
            };
            let answer = Answer::SpacePath("/home".into());
            codec::write(&mut host, &Message::Reply { id, answer })
                .await
                .unwrap();
        };
        tokio::select! {
            ended = session => panic!("the session ended: {ended}"),
            (answer, ()) = async { tokio::join!(call(&line, usage(1), WAIT), host) } => {
                assert_eq!(path(answer), "/home");
            }
        }
    }

    /// The Pong came in time, while the session was still writing to a slow link.
    #[tokio::test(start_paused = true)]
    async fn a_pong_that_waits_behind_a_slow_write_still_counts() {
        let line = Mutex::new(Line::Down);
        let (mut host, session) = query_session(&line, 256);
        let long = Query::SpaceStart {
            volume: "x".repeat(4096),
            include: Vec::new(),
        };
        let slow_host = async {
            let first = tokio::time::timeout(Duration::from_secs(16), codec::read(&mut host))
                .await
                .expect("a ping after 15 seconds");
            let Message::Ping { nonce, t0_ms } = first.unwrap() else {
                panic!("expected a ping")
            };
            // The write starts late enough to end over 30 seconds after the ping without
            // reaching its own time limit.
            tokio::time::sleep(Duration::from_secs(5)).await;
            let (asked, ()) = tokio::join!(call(&line, long, Duration::from_secs(60)), async {
                let pong = Message::Pong {
                    nonce,
                    t0_ms,
                    t_remote_ms: 0,
                };
                tokio::time::sleep(Duration::from_secs(5)).await;
                codec::write(&mut host, &pong).await.unwrap();
                tokio::time::sleep(Duration::from_millis(20_500)).await;
                let Message::Request { id, .. } = codec::read(&mut host).await.unwrap() else {
                    panic!("expected a request")
                };
                tokio::time::sleep(Duration::from_secs(2)).await;
                let answer = Answer::Done;
                codec::write(&mut host, &Message::Reply { id, answer })
                    .await
                    .unwrap();
            });
            asked
        };
        tokio::select! {
            ended = session => panic!("the session ended: {ended}"),
            asked = slow_host => assert_eq!(asked.unwrap(), Answer::Done),
        }
    }
}
