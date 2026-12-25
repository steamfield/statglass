//! One session with an agent that sudo started to scan as root (D-170). It answers disk
//! space queries only, and the agent's process ends when the session closes.
use crate::{Dialer, Endpoint, RemoteError, Result, calls::Line};
use statglass_proto::{Answer, Query};
use statglass_schema::HostId;
use statglass_schema::lock::LockExt;
use std::sync::{Arc, Mutex};

/// An open sudo session. Dropping it closes the stream, which ends the root process.
pub struct SudoSpace {
    line: Arc<Mutex<Line>>,
}

impl SudoSpace {
    /// Starts the agent `endpoint` names through sudo and waits for it to answer as `host`.
    ///
    /// # Errors
    ///
    /// `Unsupported` when `endpoint` isn't an ordinary account's agent, `Refused` when sudo
    /// or the agent says why it won't start, and otherwise what `connect` returns.
    pub async fn open(
        _dialer: &dyn Dialer,
        _endpoint: &Endpoint,
        _local: HostId,
        _host: HostId,
    ) -> Result<Self> {
        Err(RemoteError::Unsupported("not built yet".into()))
    }

    /// Asks one query and takes the answer `pick` accepts.
    ///
    /// # Errors
    ///
    /// The host's own refusal, or `Transport` once the session has ended.
    pub async fn ask<T>(
        &self,
        _query: Query,
        _pick: impl FnOnce(Answer) -> Option<T>,
    ) -> Result<T> {
        Err(RemoteError::Unsupported("not built yet".into()))
    }

    /// Whether the session still has its host.
    pub fn is_open(&self) -> bool {
        matches!(&*self.line.lock_ok(), Line::Up { .. })
    }
}
