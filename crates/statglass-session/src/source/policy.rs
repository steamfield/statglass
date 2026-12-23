//! A source's platform choices, and when a reply counts as lost.
use super::RemoteSource;
use crate::network::{self, LocalNetwork};
use std::sync::Arc;
use std::time::Duration;
use tokio::time::Instant;

/// How long a session on a changed network waits for a Pong to its immediate Ping
/// before it is dropped as a dead route.
pub const NETWORK_CHANGE_PROBE: Duration = Duration::from_secs(5);

/// A source's platform choices. `Default` is the desktop's.
#[derive(Clone, Default)]
pub struct SourceOptions {
    /// The runtime the source's task runs on; `None` runs it on its own thread, as today.
    pub runtime: Option<tokio::runtime::Handle>,
    /// Reads the local network; `None` uses [`crate::network::probe`].
    pub probe: Option<Arc<dyn Fn() -> LocalNetwork + Send + Sync>>,
}

impl RemoteSource {
    pub(super) fn probe_network(&self) -> Option<LocalNetwork> {
        self.options
            .probe
            .as_ref()
            .map_or_else(network::probe_snapshot, |probe| Some(probe()))
    }
}

/// How long nothing at all may arrive while a Ping is unanswered.
const HEARTBEAT_SILENCE: Duration = Duration::from_secs(30);
/// How long nothing at all may arrive while a history request is unanswered.
const REQUEST_SILENCE: Duration = Duration::from_secs(60);
/// How late a Pong or a history reply may be while other messages still arrive.
pub(super) const REPLY_LIMIT: Duration = Duration::from_secs(120);

/// Whether the host stopped answering. Any message counts as life, since a Pong can queue
/// behind a page on a slow link, but the Pong itself must still come within two minutes.
pub(super) fn heartbeat_lost(now: Instant, sent: Instant, last_message: Instant) -> bool {
    unanswered(now, sent, last_message, HEARTBEAT_SILENCE)
}

/// Whether to stop waiting for a history reply and drop it if it still comes.
pub(super) fn request_lost(now: Instant, sent: Instant, last_message: Instant) -> bool {
    unanswered(now, sent, last_message, REQUEST_SILENCE)
}

fn unanswered(now: Instant, sent: Instant, last_message: Instant, silence: Duration) -> bool {
    now.duration_since(sent) > REPLY_LIMIT || now.duration_since(sent.max(last_message)) > silence
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_reply_is_lost_after_silence_or_two_minutes_whatever_else_arrives() {
        let sent = Instant::now();
        let after = |seconds| sent + Duration::from_secs(seconds);
        for (lost, silence) in [
            (heartbeat_lost as fn(Instant, Instant, Instant) -> bool, 30),
            (request_lost, 60),
        ] {
            assert!(!lost(after(silence), sent, sent - Duration::from_secs(15)));
            assert!(lost(after(silence + 1), sent, sent));
            assert!(!lost(after(120), sent, after(119)), "still arriving");
            assert!(lost(after(121), sent, after(121)), "over the limit");
        }
    }
}
