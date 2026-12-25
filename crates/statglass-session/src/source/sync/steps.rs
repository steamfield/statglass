//! Moves a round along: where a finished, failed or overdue request leads.
use super::super::policy::{REPLY_LIMIT, request_lost};
use super::super::quiesce::{MirrorWork, WriteResult};
use super::{Asked, Instant, Session, Step};
use crate::{RemoteError, Result};

impl Session<'_> {
    /// Continues a round, or reports what went wrong, once the mirror finished `work`.
    pub(in crate::source) async fn mirror_write_finished(
        &mut self,
        work: MirrorWork,
        result: WriteResult,
    ) -> Result<()> {
        match (work, result) {
            (MirrorWork::Page { more }, Ok(())) => {
                self.watermark_failed = false;
                self.status.history_error = None;
                if let (Step::Tier(place), false) = (self.sync.step, more) {
                    self.sync.go_to_tier(place + 1);
                    // The 10 s tier comes last.
                    if self.sync.step == Step::Idle && self.sync.ring_caught_up() {
                        self.want_ring_refill();
                    }
                }
            }
            (MirrorWork::Page { .. } | MirrorWork::Truncated, Err(error)) => {
                self.fail_round(error.to_string());
            }
            (MirrorWork::Head { next: Some(page) }, Ok(())) => self.sync.step = Step::Head(page),
            (MirrorWork::Head { next: None }, Ok(())) => {
                self.sync.go_to_tier(0);
                self.sync.ring_caught_up();
                self.want_ring_refill();
            }
            (MirrorWork::Head { .. }, Err(error)) => self.abandon_head(error.to_string()),
            (MirrorWork::Recent, Ok(())) => self.refill_ring_from_mirror().await?,
            (MirrorWork::Recent, Err(error)) => self.history_trouble(error.to_string()),
            (MirrorWork::Prune, result) => {
                self.status.catching_up = false;
                self.status.sync_percent = None;
                match result {
                    Ok(()) => self.publish_status(),
                    Err(error) => self.history_trouble(error.to_string()),
                }
            }
            (MirrorWork::Truncated, Ok(())) | (MirrorWork::Read, _) => {}
        }
        Ok(())
    }

    /// Gives up on a reply that is overdue, so its round ends and says so.
    ///
    /// # Errors
    ///
    /// [`RemoteError::Transport`] when an abandoned reply never came at all. It would park
    /// history for the rest of the session, and reconnecting resynchronizes the stream.
    pub(in crate::source) fn check_history_reply(&mut self) -> Result<()> {
        let Some(outstanding) = &mut self.sync.outstanding else {
            return Ok(());
        };
        let now = Instant::now();
        if let Some(at) = outstanding.abandoned {
            if now.duration_since(at) > REPLY_LIMIT {
                return Err(RemoteError::Transport(
                    "a history reply never arrived; reconnecting".into(),
                ));
            }
            return Ok(());
        }
        if !request_lost(now, outstanding.sent, self.last_message) {
            return Ok(());
        }
        outstanding.abandoned = Some(now);
        let asked = outstanding.asked;
        let error = match asked {
            Asked::Recent => "recent history request timed out",
            Asked::Head(_) | Asked::Tier { .. } => "history request timed out",
        };
        self.request_failed(asked, error.into());
        Ok(())
    }

    /// Reports a failed request. Recent rows are asked for again when next due, the head
    /// is skipped, and a tier ends the round.
    pub(in crate::source) fn request_failed(&mut self, asked: Asked, error: String) {
        match asked {
            Asked::Recent => self.history_trouble(error),
            Asked::Head(_) => self.abandon_head(error),
            Asked::Tier { .. } => self.fail_round(error),
        }
    }

    pub(in crate::source) fn abandon_head(&mut self, error: String) {
        self.sync.go_to_tier(0);
        self.history_trouble(error);
    }

    /// Ends the round. The next one starts after the usual period.
    pub(in crate::source) fn fail_round(&mut self, error: String) {
        self.sync.step = Step::Idle;
        self.sync.round_at = Instant::now();
        self.status.catching_up = false;
        self.status.sync_percent = None;
        self.history_trouble(error);
    }

    /// Reports `error`. Open windows stop waiting for a refill: it may still land, but
    /// nothing says when.
    fn history_trouble(&mut self, error: String) {
        self.watermark_failed = false;
        self.refill_failed = true;
        self.sync_refill_pending();
        self.status.history_error = Some(error);
        self.publish_status();
    }
}
