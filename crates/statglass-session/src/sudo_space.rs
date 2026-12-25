//! One session with an agent that sudo started to scan as root (D-170). It answers disk
//! space queries only, and the agent's process ends when the session closes.
use crate::calls::{self, ANSWER_WITHIN, Call, Line, LineGuard};
use crate::codec::AbortOnDrop;
use crate::{Dialer, Endpoint, RemoteCommand, RemoteError, Result, SshSession, connect};
use statglass_proto::{Answer, Query};
use statglass_schema::HostId;
use statglass_schema::lock::LockExt;
use std::sync::{Arc, Mutex};
use tokio::sync::mpsc;

/// An open sudo session. Closing or dropping it closes the stream, which ends the root
/// process.
pub struct SudoSpace {
    line: Arc<Mutex<Line>>,
    /// Owns the session, so aborting it releases the transport.
    task: AbortOnDrop,
}

impl SudoSpace {
    /// Starts the agent `endpoint` names through sudo and waits for it to answer as `host`.
    /// The session runs in a task on the caller's Tokio runtime.
    ///
    /// # Errors
    ///
    /// `Unsupported` when `endpoint` isn't an ordinary account's agent, `Refused` when sudo
    /// or the agent says why it won't start, and otherwise what `connect` returns.
    pub async fn open(
        dialer: &dyn Dialer,
        endpoint: &Endpoint,
        local: HostId,
        host: HostId,
    ) -> Result<Self> {
        let endpoint = Endpoint {
            command: through_sudo(&endpoint.command)?,
            ..endpoint.clone()
        };
        let session = connect(dialer, &endpoint, local, Some(host)).await?;
        let line = Arc::new(Mutex::new(Line::Down));
        let (guard, calls) = calls::open(line.clone(), session.negotiated.features.clone());
        let task = tokio::spawn(run(session, guard, calls));
        Ok(Self {
            line,
            task: AbortOnDrop(task),
        })
    }

    /// Asks one query and takes the answer `pick` accepts.
    ///
    /// # Errors
    ///
    /// The host's own refusal, `Busy` when it doesn't answer in time, `Protocol` for an
    /// answer `pick` doesn't take, or `Transport` once the session has ended.
    pub async fn ask<T>(&self, query: Query, pick: impl FnOnce(Answer) -> Option<T>) -> Result<T> {
        calls::accept(calls::call(&self.line, query, ANSWER_WITHIN).await?, pick)
    }

    /// Ends the session now, even while a query on it waits; that query fails as
    /// `Transport`.
    pub fn close(&self) {
        self.task.0.abort();
    }

    /// Whether the session still has its host.
    pub fn is_open(&self) -> bool {
        matches!(&*self.line.lock_ok(), Line::Up { .. })
    }
}

/// The command that starts the agent `command` names through sudo.
fn through_sudo(command: &RemoteCommand) -> Result<RemoteCommand> {
    match command {
        RemoteCommand::Agent {
            bin, system: false, ..
        } => Ok(RemoteCommand::SudoSpace { bin: bin.clone() }),
        RemoteCommand::Agent { system: true, .. } => Err(RemoteError::Unsupported(
            "This host's agent already runs as root, so it doesn't need sudo".into(),
        )),
        _ => Err(RemoteError::Unsupported(
            "Only a Linux host's agent can scan with sudo".into(),
        )),
    }
}

/// Answers queries on `session` until it ends, then closes its transport.
async fn run(
    mut session: SshSession,
    line: LineGuard<Arc<Mutex<Line>>>,
    calls: mpsc::Receiver<Call>,
) {
    let reader = std::mem::replace(&mut session.reader, Box::pin(tokio::io::empty()));
    let ended = calls::serve_queries(reader, &mut session.writer, line, calls).await;
    tracing::info!(host = %session.target.host, error = %ended, "the sudo session ended");
    session.close().await;
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::endpoint;
    use crate::{BoxFuture, Close, DialFailure, DialedStream, Route, StderrTail, Target};
    use uuid::Uuid;

    struct NothingToClose;
    impl Close for NothingToClose {
        fn close(self: Box<Self>) -> BoxFuture<'static, ()> {
            Box::pin(async {})
        }
    }

    /// Reaches a host whose sudo wants a password over Tailscale, and nothing on the LAN.
    struct RefusedOnTailscale;

    impl Dialer for RefusedOnTailscale {
        fn dial<'a>(
            &'a self,
            _: &'a Endpoint,
            target: &'a Target,
        ) -> BoxFuture<'a, Result<DialedStream>> {
            Box::pin(async move {
                if target.route == Route::Lan {
                    return Err(RemoteError::Timeout("prod.local timed out".into()));
                }
                let stderr = StderrTail::default();
                stderr.push(b"sudo: a password is required\n");
                Ok(DialedStream {
                    reader: Box::pin(tokio::io::empty()),
                    writer: Box::pin(tokio::io::sink()),
                    stderr,
                    close: Box::new(NothingToClose),
                })
            })
        }

        fn classify(&self, _: &DialFailure<'_>) -> RemoteError {
            RemoteError::Transport("ordinary classification".into())
        }
    }

    #[tokio::test(start_paused = true)]
    async fn a_refusal_is_reported_over_another_routes_timeout() {
        let endpoint = Endpoint {
            command: RemoteCommand::Agent {
                bin: "/usr/bin/statglass-agent".into(),
                system: false,
                socket: None,
            },
            ..endpoint(&[(Route::Lan, "prod.local"), (Route::Tailscale, "prod")])
        };
        let (local, host) = (HostId(Uuid::from_u128(9)), HostId(Uuid::from_u128(1)));
        let refused = SudoSpace::open(&RefusedOnTailscale, &endpoint, local, host).await;
        assert!(matches!(
            refused.err(),
            Some(RemoteError::Refused(text))
                if text.starts_with("sudo on prod asks for a password.")
        ));
    }
}
