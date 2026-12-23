//! The two log lines every served session leaves: when it started and why it ended.

use std::io::ErrorKind;

use tokio::time::Instant;

use crate::{RemoteError, SessionScope};

/// Logs a session's start, and its end when dropped, so a session the host aborts while
/// shutting down is logged too.
pub(super) struct SessionLog {
    session: u64,
    started: Instant,
    reason: String,
}

impl SessionLog {
    pub(super) fn start(session: u64, scope: SessionScope, client_features: usize) -> Self {
        tracing::info!(session, ?scope, client_features, "remote session started");
        Self {
            session,
            started: Instant::now(),
            reason: "host stopped serving".into(),
        }
    }

    /// Ends the session for the reason `error` gives.
    pub(super) fn ended(mut self, error: &RemoteError) {
        self.reason = end_reason(error);
    }
}

impl Drop for SessionLog {
    fn drop(&mut self) {
        tracing::info!(
            session = self.session,
            seconds = self.started.elapsed().as_secs(),
            reason = self.reason,
            "remote session ended"
        );
    }
}

/// A viewer that hangs up reaches the reader as an end of file, which reads like a fault.
fn end_reason(error: &RemoteError) -> String {
    match error {
        RemoteError::Io(io) if io.kind() == ErrorKind::UnexpectedEof => "peer closed".into(),
        other => other.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use std::{
        fmt::Debug,
        sync::{Arc, Mutex},
    };

    use statglass_schema::lock::LockExt;
    use tracing::{Event, Level, Metadata, Subscriber, field, span};

    use super::*;

    /// Keeps each info line as its fields in order, without the ones that vary by run.
    #[derive(Clone, Default)]
    struct InfoLines(Arc<Mutex<Vec<String>>>);

    struct Line(String);
    impl field::Visit for Line {
        fn record_debug(&mut self, field: &field::Field, value: &dyn Debug) {
            if !matches!(field.name(), "session" | "seconds") {
                self.0.push_str(&format!("{field}={value:?} "));
            }
        }
    }

    impl Subscriber for InfoLines {
        fn enabled(&self, metadata: &Metadata<'_>) -> bool {
            *metadata.level() <= Level::INFO
        }
        fn new_span(&self, _: &span::Attributes<'_>) -> span::Id {
            span::Id::from_u64(1)
        }
        fn record(&self, _: &span::Id, _: &span::Record<'_>) {}
        fn record_follows_from(&self, _: &span::Id, _: &span::Id) {}
        fn event(&self, event: &Event<'_>) {
            let mut line = Line(String::new());
            event.record(&mut line);
            self.0.lock_ok().push(line.0.trim_end().into());
        }
        fn enter(&self, _: &span::Id) {}
        fn exit(&self, _: &span::Id) {}
    }

    const STARTED: &str = "message=remote session started scope=Full client_features=";

    #[tokio::test]
    async fn a_session_logs_its_start_and_an_ordinary_end_once() {
        let lines = InfoLines::default();
        let _subscriber = tracing::subscriber::set_default(lines.clone());
        let (mut client, server) = tokio::io::duplex(1024 * 1024);
        let provider = crate::server::tests::provider();
        let task = tokio::spawn(crate::serve_connection(server, provider));
        crate::server::tests::ack(&mut client).await;
        drop(client);
        assert!(task.await.unwrap().is_err());

        let lines = lines.0.lock_ok();
        assert_eq!(lines.len(), 2, "{lines:?}");
        assert!(lines[0].starts_with(STARTED), "{lines:?}");
        assert_eq!(
            lines[1],
            r#"message=remote session ended reason="peer closed""#
        );
    }

    #[tokio::test]
    async fn an_aborted_session_logs_its_end() {
        let lines = InfoLines::default();
        let _subscriber = tracing::subscriber::set_default(lines.clone());
        drop(SessionLog::start(1, SessionScope::Full, 0));
        assert_eq!(
            lines.0.lock_ok()[1],
            r#"message=remote session ended reason="host stopped serving""#
        );
    }
}
