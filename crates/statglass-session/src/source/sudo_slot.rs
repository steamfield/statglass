//! What a remote source remembers about its sudo scan (D-170): whether a session is being
//! opened, is open, or how it ended. Nothing here waits or talks to a host.
use crate::{RemoteError, Result, SudoSpace};
use statglass_schema::disk_space::{SpacePhase, SpaceScanStatus};
use statglass_schema::lock::LockExt;
use std::sync::{Arc, Mutex};
use tokio::sync::watch;

/// The one sudo session a source can have.
#[derive(Default)]
pub(super) struct SudoSlot {
    state: State,
    /// Raised by anything that makes a waiting start unwanted. The start watches it, so it
    /// stops waiting at once.
    generation: watch::Sender<u64>,
}

#[derive(Default)]
enum State {
    #[default]
    Empty,
    /// A start is waiting for its host to answer, up to the first scan's reply.
    Connecting,
    Open {
        session: Arc<SudoSpace>,
        /// The volume it scanned last.
        volume: String,
    },
    /// The session ended on its own or with the Mac's sleep, and took its report with it.
    Lost { volume: String },
    /// The scan stopped with this status and left no report, so its session was ended.
    Over { status: SpaceScanStatus },
}

/// A sudo start the slot has let through.
pub(super) struct SudoStart {
    /// The open session to scan with; without one, the start opens its own.
    pub(super) session: Option<Arc<SudoSpace>>,
    pub(super) generation: u64,
    /// Changes once the start is no longer wanted.
    pub(super) passed: watch::Receiver<u64>,
}

impl SudoSlot {
    /// Lets a start through, and forgets how the last session ended.
    ///
    /// # Errors
    ///
    /// `Refused` while another start is connecting.
    pub(super) fn begin_start(&mut self) -> Result<SudoStart> {
        let session = match &self.state {
            State::Connecting => return Err(already_running()),
            State::Open { session, .. } if session.is_open() => Some(session.clone()),
            _ => None,
        };
        if session.is_none() {
            self.state = State::Connecting;
        }
        Ok(SudoStart {
            session,
            generation: *self.generation.borrow(),
            passed: self.generation.subscribe(),
        })
    }

    /// Keeps the session that the start of `generation` opened to scan `volume`.
    ///
    /// # Errors
    ///
    /// `Refused` when the start is no longer wanted. The session is dropped, which ends it.
    pub(super) fn opened(
        &mut self,
        generation: u64,
        session: SudoSpace,
        volume: String,
    ) -> Result<()> {
        if *self.generation.borrow() != generation {
            return Err(cancelled());
        }
        self.state = State::Open {
            session: Arc::new(session),
            volume,
        };
        Ok(())
    }

    /// Notes that `session` now scans `volume`.
    pub(super) fn scans(&mut self, session: &Arc<SudoSpace>, volume: String) {
        if let State::Open {
            session: current,
            volume: scanned,
        } = &mut self.state
            && Arc::ptr_eq(current, session)
        {
            *scanned = volume;
        }
    }

    /// Remembers that `session` ended, unless the slot has moved on from it.
    pub(super) fn lose(&mut self, session: &Arc<SudoSpace>) {
        if let State::Open {
            session: current,
            volume,
        } = &mut self.state
            && Arc::ptr_eq(current, session)
        {
            let volume = std::mem::take(volume);
            self.state = State::Lost { volume };
        }
    }

    /// Ends `session`, whose scan stopped with `status` and left no report to read, unless
    /// the slot has moved on from it.
    pub(super) fn finish_without_report(
        &mut self,
        session: &Arc<SudoSpace>,
        status: SpaceScanStatus,
    ) {
        if let State::Open {
            session: current, ..
        } = &self.state
            && Arc::ptr_eq(current, session)
        {
            session.close();
            self.state = State::Over { status };
        }
    }

    /// Ends the session or the start that is connecting, and forgets how the last one ended.
    pub(super) fn end(&mut self) {
        self.pass_generation();
        if let State::Open { session, .. } = std::mem::take(&mut self.state) {
            session.close();
        }
    }

    /// Ends the session as [`end`](Self::end) does, but remembers an open one as lost: its
    /// report was on screen, and the user didn't dismiss it.
    pub(super) fn sleep(&mut self) {
        self.pass_generation();
        self.state = match std::mem::take(&mut self.state) {
            State::Open { session, volume } => {
                session.close();
                State::Lost { volume }
            }
            State::Empty | State::Connecting => State::Empty,
            ended => ended,
        };
    }

    /// Abandons a start that is connecting. Returns whether there was one.
    pub(super) fn abandon_connecting(&mut self) -> bool {
        let connecting = matches!(self.state, State::Connecting);
        if connecting {
            self.end();
        }
        connecting
    }

    /// The session to ask. It may have ended since it was last used.
    pub(super) fn session(&self) -> Option<Arc<SudoSpace>> {
        match &self.state {
            State::Open { session, .. } => Some(session.clone()),
            _ => None,
        }
    }

    /// How the last sudo scan of `host` ended, once its session is gone.
    pub(super) fn ended_status(&self, host: &str) -> Option<SpaceScanStatus> {
        let volume = match &self.state {
            State::Lost { volume } => volume,
            State::Over { status } => return Some(status.clone()),
            _ => return None,
        };
        Some(SpaceScanStatus {
            phase: SpacePhase::Failed,
            report_id: None,
            volume: Some(volume.clone()),
            elapsed_ms: 0.0,
            items: 0.0,
            measured_bytes: 0.0,
            used_bytes: 0.0,
            current: None,
            error: Some(lost_text(host)),
        })
    }

    /// Why a sudo report of `host` can't be read when no session holds it.
    pub(super) fn missing_report(&self, host: &str) -> RemoteError {
        RemoteError::Refused(match self.state {
            State::Lost { .. } => lost_text(host),
            // The scan service's own words for a report it has dropped.
            _ => "this report is no longer available; scan again".into(),
        })
    }

    fn pass_generation(&self) {
        self.generation
            .send_modify(|generation| *generation = generation.wrapping_add(1));
    }
}

/// Empties the slot when the start of `generation` ends without a session, also when its
/// caller stops waiting for it.
pub(super) struct ConnectingGuard<'a> {
    pub(super) slot: &'a Mutex<SudoSlot>,
    pub(super) generation: u64,
}

impl Drop for ConnectingGuard<'_> {
    fn drop(&mut self) {
        let mut slot = self.slot.lock_ok();
        // A later generation's start may be connecting by now.
        if *slot.generation.borrow() == self.generation && matches!(slot.state, State::Connecting) {
            slot.state = State::Empty;
        }
    }
}

/// The refusal of a second scan, in the scan service's own words.
pub(super) fn already_running() -> RemoteError {
    RemoteError::Refused("a scan is already running".into())
}

/// The refusal of a start that something ended before its scan began.
pub(super) fn cancelled() -> RemoteError {
    RemoteError::Refused("The scan was cancelled".into())
}

fn lost_text(host: &str) -> String {
    format!("The sudo scan's connection to {host} ended, so its report is gone.")
}
