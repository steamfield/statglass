//! A session's history reads (sync pages and recent rows), run one at a time beside the
//! session loop so a slow read never holds back its pongs and live frames.

use std::sync::Arc;

use statglass_proto::{CodecError, ErrorCode, Message, SyncRequest, encode_frame};
use statglass_schema::SyncKinds;
use tokio::sync::{OwnedSemaphorePermit, Semaphore, mpsc};

use super::ServerProvider;
use crate::{RemoteError, Result, codec};

/// Requests that may wait behind the read in progress. A viewer has one outstanding, so
/// one that fills this is broken.
pub(super) const MAX_WAITING_HISTORY: usize = 4;

const MAX_SYNC_ROWS: u32 = 2000;
const DEFAULT_SYNC_BYTES: u32 = 16 * 1024;
const MIN_SYNC_BYTES: u32 = 1024;
const MAX_SYNC_BYTES: u32 = 256 * 1024;
const MAX_RECENT_SPAN_MS: i64 = 300_000;
/// The length `encode_frame` puts before a message body.
const FRAME_PREFIX_BYTES: usize = 4;

/// One history request, as the viewer sent it.
pub(super) enum HistoryAsk {
    Sync(SyncRequest),
    Recent { from_ms: i64, to_ms: i64 },
}

/// An ask and its place among the session's unfinished ones, given back when it is read.
struct Queued {
    ask: HistoryAsk,
    place: OwnedSemaphorePermit,
}

/// One worker per session, so replies (which carry no id) keep the order they were asked in.
///
/// Never aborted: dropping the lane closes its queue, and the worker ends after the read in
/// progress, so `keep` outlives the last read (as in `Answering`).
pub(super) struct HistoryLane {
    queue: mpsc::UnboundedSender<Queued>,
    /// Bounds the queue. Counting the running read here too means a burst that arrives
    /// before the worker is scheduled gets the same room as one that arrives after.
    places: Arc<Semaphore>,
}

impl HistoryLane {
    /// Starts the worker. The receiver gets each reply as a complete frame for
    /// [`codec::write_frame`], or the error that ends the session.
    pub(super) fn new(
        provider: Arc<dyn ServerProvider>,
        kinds: SyncKinds,
        keep: Arc<dyn Send + Sync>,
    ) -> (Self, mpsc::Receiver<Result<Vec<u8>>>) {
        let (queue, asks) = mpsc::unbounded_channel();
        let (replies, received) = mpsc::channel(1);
        tokio::spawn(async move {
            let _keep = keep;
            answer_in_order(provider, kinds, asks, replies).await;
        });
        let lane = Self {
            queue,
            places: Arc::new(Semaphore::new(1 + MAX_WAITING_HISTORY)),
        };
        (lane, received)
    }

    /// Queues one request.
    ///
    /// # Errors
    ///
    /// [`RemoteError::Protocol`] when [`MAX_WAITING_HISTORY`] are already waiting, and
    /// [`RemoteError::Transport`] when the worker has stopped.
    pub(super) fn ask(&self, ask: HistoryAsk) -> Result<()> {
        let place = self.places.clone().try_acquire_owned().map_err(|_| {
            RemoteError::Protocol(format!(
                "more than {MAX_WAITING_HISTORY} history requests waiting"
            ))
        })?;
        self.queue
            .send(Queued { ask, place })
            .map_err(|_| worker_stopped())
    }
}

/// The lane's next reply frame. Safe to cancel.
///
/// # Errors
///
/// The error that ended the worker, or [`RemoteError::Transport`] when it stopped without
/// one: the viewer would otherwise wait for a reply that never comes.
pub(super) async fn next_reply(replies: &mut mpsc::Receiver<Result<Vec<u8>>>) -> Result<Vec<u8>> {
    replies.recv().await.ok_or_else(worker_stopped)?
}

fn worker_stopped() -> RemoteError {
    RemoteError::Transport("history reads stopped".into())
}

/// Reads until the lane is dropped or a read ends the session.
async fn answer_in_order(
    provider: Arc<dyn ServerProvider>,
    kinds: SyncKinds,
    mut asks: mpsc::UnboundedReceiver<Queued>,
    replies: mpsc::Sender<Result<Vec<u8>>>,
) {
    while let Some(Queued { ask, place }) = asks.recv().await {
        // A closed queue still hands out what it holds, but nobody is left to read it for.
        if asks.is_closed() {
            return;
        }
        let provider = provider.clone();
        let reply = tokio::task::spawn_blocking(move || read_frame(&*provider, kinds, ask))
            .await
            .unwrap_or_else(|error| Err(RemoteError::Transport(error.to_string())));
        drop(place);
        let ends_session = reply.is_err();
        if replies.send(reply).await.is_err() || ends_session {
            return;
        }
    }
}

/// Reads and encodes one reply. Blocks on the provider.
fn read_frame(provider: &dyn ServerProvider, kinds: SyncKinds, ask: HistoryAsk) -> Result<Vec<u8>> {
    match ask {
        HistoryAsk::Sync(request) => {
            let page = provider.sync(&within_page_limits(request), kinds);
            frame_within(&reply_or_error(page), MAX_SYNC_BYTES as usize)?
                .ok_or_else(|| RemoteError::Protocol("history provider exceeded page limit".into()))
        }
        HistoryAsk::Recent { from_ms, to_ms } => {
            let from_ms = from_ms.max(to_ms.saturating_sub(MAX_RECENT_SPAN_MS));
            let rows = reply_or_error(provider.recent(from_ms, to_ms));
            match frame_within(&rows, codec::MAX_WIRE_BYTES)? {
                Some(frame) => Ok(frame),
                None => Ok(encode_frame(&internal_error(
                    "recent history snapshot exceeds transport limit".into(),
                ))?),
            }
        }
    }
}

fn within_page_limits(mut request: SyncRequest) -> SyncRequest {
    request.max_rows = request.max_rows.clamp(1, MAX_SYNC_ROWS);
    request.max_bytes = Some(
        request
            .max_bytes
            .unwrap_or(DEFAULT_SYNC_BYTES)
            .clamp(MIN_SYNC_BYTES, MAX_SYNC_BYTES),
    );
    request
}

fn reply_or_error(read: std::result::Result<Message, String>) -> Message {
    read.unwrap_or_else(internal_error)
}

fn internal_error(message: String) -> Message {
    Message::Error {
        code: ErrorCode::Internal,
        message,
    }
}

/// The encoded frame, or `None` when its body is over `max_body_bytes`.
fn frame_within(message: &Message, max_body_bytes: usize) -> Result<Option<Vec<u8>>> {
    match encode_frame(message) {
        Ok(frame) if frame.len() <= max_body_bytes + FRAME_PREFIX_BYTES => Ok(Some(frame)),
        Ok(_) | Err(CodecError::TooLarge(_)) => Ok(None),
        Err(error) => Err(error.into()),
    }
}

#[cfg(test)]
mod tests {
    use std::sync::{Mutex, mpsc as blocking};

    use statglass_engine::LiveHub;
    use statglass_proto::{Hello, RemoteInterest};
    use statglass_schema::{Tier, lock::LockExt};

    use super::*;
    use crate::test_support::WAIT;

    /// A history whose reads each wait for `go`, then answer with `text` in an error (the
    /// one reply whose size a test can choose freely).
    struct History {
        go: Mutex<blocking::Receiver<()>>,
        text: String,
        asked: Mutex<Vec<String>>,
    }

    impl History {
        fn new(text: String) -> (Arc<Self>, blocking::Sender<()>) {
            let (release, go) = blocking::channel();
            let history = Arc::new(Self {
                go: Mutex::new(go),
                text,
                asked: Mutex::default(),
            });
            (history, release)
        }

        fn read(&self, asked: String) -> std::result::Result<Message, String> {
            self.asked.lock_ok().push(asked);
            // A test that ended has dropped its sender; the read then just returns.
            let _ = self.go.lock_ok().recv();
            Err(self.text.clone())
        }
    }

    impl ServerProvider for History {
        fn capabilities(&self) -> statglass_schema::Capabilities {
            self.hello().capabilities
        }
        fn hello(&self) -> Hello {
            crate::server::tests::provider().hello()
        }
        fn live(&self) -> LiveHub {
            LiveHub::default()
        }
        fn set_interest(&self, _: u64, _: RemoteInterest) {}
        fn sync(&self, ask: &SyncRequest, _: SyncKinds) -> std::result::Result<Message, String> {
            self.read(format!("sync {} {:?}", ask.max_rows, ask.max_bytes))
        }
        fn recent(&self, from: i64, to: i64) -> std::result::Result<Message, String> {
            self.read(format!("recent {from}..{to}"))
        }
        fn answer(&self, _: u64, _: statglass_proto::Query) -> statglass_proto::Answer {
            statglass_proto::Answer::Done
        }
        fn end_session(&self, _: u64) {}
    }

    type Replies = mpsc::Receiver<Result<Vec<u8>>>;

    fn lane(history: &Arc<History>) -> (HistoryLane, Replies, std::sync::Weak<()>) {
        let keep = Arc::new(());
        let kept = Arc::downgrade(&keep);
        let kinds = SyncKinds::from_features(std::iter::empty::<&str>());
        let (lane, replies) = HistoryLane::new(history.clone(), kinds, keep);
        (lane, replies, kept)
    }

    fn sync(max_rows: u32, max_bytes: Option<u32>) -> HistoryAsk {
        HistoryAsk::Sync(SyncRequest {
            tier: Tier::M1,
            after: None,
            max_rows,
            from_ms: None,
            max_bytes,
        })
    }

    async fn reply(replies: &mut Replies) -> Result<Vec<u8>> {
        tokio::time::timeout(WAIT, next_reply(replies))
            .await
            .expect("the lane must answer")
    }

    fn error_text(frame: &[u8]) -> String {
        match statglass_proto::decode_message(&frame[FRAME_PREFIX_BYTES..]).unwrap() {
            Message::Error {
                code: ErrorCode::Internal,
                message,
            } => message,
            other => panic!("expected an error reply, got {other:?}"),
        }
    }

    #[tokio::test]
    async fn asks_are_clamped_to_the_page_and_span_limits() {
        let (history, release) = History::new("no".into());
        drop(release);
        let (lane, mut replies, _) = lane(&history);
        for ask in [
            sync(0, Some(0)),
            sync(u32::MAX, Some(u32::MAX)),
            sync(10, None),
            HistoryAsk::Recent {
                from_ms: 0,
                to_ms: 1_000_000,
            },
        ] {
            lane.ask(ask).unwrap();
            assert_eq!(error_text(&reply(&mut replies).await.unwrap()), "no");
        }
        assert_eq!(
            *history.asked.lock_ok(),
            [
                "sync 1 Some(1024)",
                "sync 2000 Some(262144)",
                "sync 10 Some(16384)",
                "recent 700000..1000000",
            ]
        );
    }

    /// The five arrive before the worker first runs, as a burst from a viewer can.
    #[tokio::test]
    async fn a_burst_gets_one_running_and_four_waiting_places() {
        let (history, _release) = History::new(String::new());
        let (lane, _replies, _) = lane(&history);
        for _ in 0..5 {
            lane.ask(sync(1, None)).unwrap();
        }
        assert!(matches!(
            lane.ask(sync(1, None)),
            Err(RemoteError::Protocol(_))
        ));
    }

    #[tokio::test]
    async fn a_finished_read_gives_its_place_back() {
        let (history, release) = History::new(String::new());
        let (lane, mut replies, _) = lane(&history);
        for _ in 0..5 {
            lane.ask(sync(1, None)).unwrap();
        }
        release.send(()).unwrap();
        reply(&mut replies).await.unwrap();
        lane.ask(sync(1, None)).unwrap();
    }

    #[tokio::test]
    async fn dropping_the_lane_drops_waiting_asks_and_keeps_the_session_until_the_read_ends() {
        let (history, release) = History::new(String::new());
        let (lane, mut replies, kept) = lane(&history);
        lane.ask(sync(1, None)).unwrap();
        lane.ask(sync(2, None)).unwrap();
        crate::test_support::eventually("the first read", WAIT, || {
            !history.asked.lock_ok().is_empty()
        })
        .await;
        drop(lane);
        assert!(kept.upgrade().is_some(), "the read is still running");

        // Every later read may run too, so one that starts shows in `asked`.
        drop(release);
        reply(&mut replies).await.unwrap();
        crate::test_support::eventually("the worker to end", WAIT, || kept.upgrade().is_none())
            .await;
        assert_eq!(*history.asked.lock_ok(), ["sync 1 Some(16384)"]);
    }

    #[tokio::test]
    async fn an_oversized_sync_page_ends_the_session() {
        let (history, release) = History::new("x".repeat(256 * 1024));
        drop(release);
        let (lane, mut replies, _) = lane(&history);
        lane.ask(sync(1, None)).unwrap();
        let error = reply(&mut replies).await.unwrap_err();
        assert!(
            matches!(&error, RemoteError::Protocol(text) if text == "history provider exceeded page limit"),
            "{error:?}"
        );
    }

    #[tokio::test]
    async fn oversized_recent_rows_answer_with_an_error() {
        // The second is also over the codec's own frame limit.
        for bytes in [1024 * 1024, 17 * 1024 * 1024] {
            let (history, release) = History::new("x".repeat(bytes));
            drop(release);
            let (lane, mut replies, _) = lane(&history);
            lane.ask(HistoryAsk::Recent {
                from_ms: 0,
                to_ms: 1,
            })
            .unwrap();
            assert_eq!(
                error_text(&reply(&mut replies).await.unwrap()),
                "recent history snapshot exceeds transport limit"
            );
        }
    }

    #[tokio::test]
    async fn a_worker_that_stopped_without_a_reason_is_a_transport_error() {
        let (worker, mut replies) = mpsc::channel(1);
        drop(worker);
        assert!(matches!(
            reply(&mut replies).await,
            Err(RemoteError::Transport(_))
        ));
    }
}
