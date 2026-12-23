//! Logs what happened to a host's connection, from the statuses its source publishes.

use statglass_schema::HostId;
use tokio::time::Instant;

use super::{ConnectionFailureKind, ConnectionStatus};

/// The status can't tell the app closing a session from the network path it used going away.
const ENDED_WITHOUT_ERROR: &str = "no error: closed here, or its network path went away";

/// What the last published status said, so a line is logged only when it changes.
#[derive(Default)]
pub(super) struct TransitionLog {
    connected_at: Option<Instant>,
    /// Set while an attempt is in flight.
    dial: Option<Dial>,
    /// The failure last logged since a connection. Its repeats stay quiet.
    logged_failure: Option<Failure>,
}

/// An attempt in flight, with the error its status still carried from before it began.
struct Dial {
    earlier_error: Option<String>,
}

#[derive(PartialEq, Eq)]
struct Failure {
    reason: Option<String>,
    kind: Option<ConnectionFailureKind>,
}

impl TransitionLog {
    /// Notes `status`, logging a connection made, lost or failed since the last one.
    pub(super) fn observe(&mut self, host: HostId, status: &ConnectionStatus) {
        self.observe_at(host, status, statglass_engine::wall_ms());
    }

    /// As [`observe`](Self::observe), at wall time `now_ms`.
    fn observe_at(&mut self, host: HostId, status: &ConnectionStatus, now_ms: i64) {
        if status.connected {
            self.note_connected(host, status);
            return;
        }
        if let Some(connected_at) = self.connected_at.take() {
            log_session_end(host, status, connected_at);
        }
        if status.dialing {
            self.dial = Some(Dial {
                earlier_error: status.error.clone(),
            });
        } else if let Some(dial) = self.dial.take() {
            self.note_attempt_end(host, status, &dial, now_ms);
        }
    }

    fn note_connected(&mut self, host: HostId, status: &ConnectionStatus) {
        if self.connected_at.is_some() {
            return;
        }
        self.connected_at = Some(Instant::now());
        self.dial = None;
        self.logged_failure = None;
        tracing::info!(
            %host,
            route = status.route.map(tracing::field::display),
            version = status.remote_version.as_deref(),
            "remote host connected"
        );
    }

    fn note_attempt_end(
        &mut self,
        host: HostId,
        status: &ConnectionStatus,
        dial: &Dial,
        now_ms: i64,
    ) {
        // A source stopped mid-dial publishes the error from before the attempt.
        let stopped = !status.retrying && status.error == dial.earlier_error;
        let failure = Failure {
            reason: status.error.clone(),
            kind: status.failure_kind,
        };
        if stopped || self.logged_failure.as_ref() == Some(&failure) {
            return;
        }
        tracing::info!(
            %host,
            reason = failure.reason.as_deref(),
            kind = failure.kind.map(tracing::field::debug),
            attempt = status.attempt,
            retry_in_s = status.next_attempt_ms.map(|at_ms| seconds_until(at_ms, now_ms)),
            waiting_for_network = status.waiting_for_network,
            "remote connection attempt failed"
        );
        self.logged_failure = Some(failure);
    }
}

fn log_session_end(host: HostId, status: &ConnectionStatus, connected_at: Instant) {
    tracing::info!(
        %host,
        seconds = connected_at.elapsed().as_secs(),
        reason = status.error.as_deref().unwrap_or(ENDED_WITHOUT_ERROR),
        "remote session ended"
    );
}

/// Whole seconds from `now_ms` to `at_ms`, to the nearest; 0 once it has passed.
fn seconds_until(at_ms: i64, now_ms: i64) -> i64 {
    (at_ms.saturating_sub(now_ms).max(0).saturating_add(500)) / 1000
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{RemoteError, Route, RouteError};
    use std::{
        fmt::{Debug, Write},
        sync::{Arc, Mutex},
        time::Duration,
    };
    use tracing::{
        Event, Metadata, Subscriber,
        field::{Field, Visit},
        span,
        subscriber::{Interest, NoSubscriber},
    };

    const HOST: HostId = HostId(uuid::Uuid::from_u128(7));
    const NOW_MS: i64 = 1_795_000_000_000;

    #[derive(Clone, Default)]
    struct Lines(Arc<Mutex<Vec<String>>>);

    impl Lines {
        fn take(&self) -> Vec<String> {
            std::mem::take(&mut *self.0.lock().unwrap())
        }
    }

    struct Line(String);

    impl Visit for Line {
        fn record_debug(&mut self, field: &Field, value: &dyn Debug) {
            if field.name() == "message" {
                write!(self.0, "{value:?}:").unwrap();
            } else if field.name() != "host" {
                write!(self.0, " {field}={value:?}").unwrap();
            }
        }
    }

    impl Subscriber for Lines {
        fn register_callsite(&self, _: &'static Metadata<'static>) -> Interest {
            Interest::sometimes()
        }
        fn enabled(&self, _: &Metadata<'_>) -> bool {
            true
        }
        fn new_span(&self, _: &span::Attributes<'_>) -> span::Id {
            span::Id::from_u64(1)
        }
        fn record(&self, _: &span::Id, _: &span::Record<'_>) {}
        fn record_follows_from(&self, _: &span::Id, _: &span::Id) {}
        fn event(&self, event: &Event<'_>) {
            let mut line = Line(format!("{} ", event.metadata().level()));
            event.record(&mut line);
            self.0.lock().unwrap().push(line.0);
        }
        fn enter(&self, _: &span::Id) {}
        fn exit(&self, _: &span::Id) {}
    }

    /// Drives a status the way `run_loop()` does, each change published to the log.
    struct Published {
        log: TransitionLog,
        status: ConnectionStatus,
        lines: Lines,
        _subscriber: tracing::subscriber::DefaultGuard,
        _second_dispatch: tracing::Dispatch,
    }

    impl Published {
        fn new() -> Self {
            let lines = Lines::default();
            Self {
                log: TransitionLog::default(),
                status: ConnectionStatus::default(),
                // With a single dispatcher registered, tracing caches a callsite's interest
                // from whichever thread hits it first, so a parallel test could turn it off.
                _second_dispatch: tracing::Dispatch::new(NoSubscriber::default()),
                _subscriber: tracing::subscriber::set_default(lines.clone()),
                lines,
            }
        }

        fn publish(&mut self) {
            self.log.observe_at(HOST, &self.status, NOW_MS);
        }

        fn dial(&mut self) {
            self.status.begin_dial();
            self.publish();
        }

        fn connect(&mut self) {
            self.dial();
            self.status
                .record_connected(Route::Tailscale, "0.18.0".into());
            self.publish();
        }

        fn fail(&mut self, error: &RemoteError, attempt: u32, wait_ms: Option<i64>) {
            self.status.record_failure(error, None);
            self.status
                .schedule_retry(attempt, wait_ms.map(|wait| NOW_MS + wait));
            self.publish();
        }

        fn stop(&mut self) {
            self.status.record_stopped();
            self.publish();
        }
    }

    fn timeout() -> RemoteError {
        RemoteError::Timeout("timed out".into())
    }

    const TIMEOUT_LINE: &str = "INFO remote connection attempt failed: reason=\"timed out\" \
        kind=Timeout attempt=1 retry_in_s=1 waiting_for_network=false";
    const CONNECTED_LINE: &str = "INFO remote host connected: route=Tailscale version=\"0.18.0\"";

    #[tokio::test(start_paused = true)]
    async fn a_connection_and_its_loss_each_log_one_line() {
        let mut source = Published::new();
        source.connect();
        source.status.last_seen_ms = Some(NOW_MS);
        source.publish();
        assert_eq!(source.lines.take(), [CONNECTED_LINE]);

        tokio::time::advance(Duration::from_secs(42)).await;
        source.fail(&RemoteError::Transport("reset".into()), 1, Some(1_000));
        source.stop();
        assert_eq!(
            source.lines.take(),
            ["INFO remote session ended: seconds=42 reason=\"reset\""]
        );
    }

    #[tokio::test(start_paused = true)]
    async fn a_session_replaced_by_a_better_route_logs_its_end_and_the_new_connection() {
        let mut source = Published::new();
        source.connect();
        source.lines.take();
        source.connect();
        assert_eq!(
            source.lines.take(),
            [
                "INFO remote session ended: seconds=0 reason=\"no error: closed here, or its network path went away\"",
                CONNECTED_LINE,
            ]
        );
    }

    #[tokio::test(start_paused = true)]
    async fn a_repeated_failure_logs_once_until_it_changes_or_a_connection_succeeds() {
        let mut source = Published::new();
        for attempt in 1..=3 {
            source.dial();
            source.fail(&timeout(), attempt, Some(1_137));
        }
        assert_eq!(source.lines.take(), [TIMEOUT_LINE]);

        source.dial();
        source.fail(&RemoteError::HostKey("changed".into()), 3, None);
        assert_eq!(
            source.lines.take(),
            [
                "INFO remote connection attempt failed: reason=\"SSH host-key verification \
                 requires attention: changed\" kind=HostKey attempt=3 waiting_for_network=false"
            ]
        );

        source.connect();
        source.fail(&timeout(), 1, Some(1_000));
        source.lines.take();
        source.dial();
        source.fail(&timeout(), 1, Some(1_137));
        assert_eq!(source.lines.take(), [TIMEOUT_LINE]);
    }

    #[tokio::test(start_paused = true)]
    async fn a_mixed_route_failure_logs_every_routes_reason() {
        let mut source = Published::new();
        source.dial();
        let route = |route, error| RouteError {
            route,
            host: "studio".into(),
            error,
        };
        source.fail(
            &RemoteError::Routes(vec![
                route(Route::Lan, RemoteError::HostKey("changed".into())),
                route(Route::Tailscale, timeout()),
            ]),
            1,
            Some(2_000),
        );
        assert_eq!(
            source.lines.take(),
            [
                "INFO remote connection attempt failed: reason=\"LAN: SSH host-key verification \
                 requires attention: changed; Tailscale: timed out\" kind=Timeout attempt=1 \
                 retry_in_s=2 waiting_for_network=false"
            ]
        );
    }

    #[tokio::test(start_paused = true)]
    async fn stopping_during_a_redial_does_not_log_the_earlier_error_as_an_attempt() {
        let mut source = Published::new();
        source.connect();
        source.fail(&timeout(), 1, Some(1_000));
        source.lines.take();
        source.dial();
        source.stop();
        assert_eq!(source.lines.take(), Vec::<String>::new());
    }

    #[tokio::test(start_paused = true)]
    async fn a_panic_ends_a_session_or_an_attempt_with_its_reason() {
        let mut source = Published::new();
        source.connect();
        source.lines.take();
        source.status.record_panic();
        source.stop();
        source.dial();
        source.fail(&timeout(), 1, Some(1_000));
        source.dial();
        source.status.record_panic();
        source.publish();
        assert_eq!(
            source.lines.take(),
            [
                "INFO remote session ended: seconds=0 \
                 reason=\"The remote session stopped unexpectedly\"",
                TIMEOUT_LINE,
                "INFO remote connection attempt failed: \
                 reason=\"The remote session stopped unexpectedly\" kind=Internal attempt=1 \
                 waiting_for_network=false",
            ]
        );
    }
}
