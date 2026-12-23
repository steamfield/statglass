//! A source's platform choices, and the rules its history sync follows: when a reply
//! counts as lost, where a finished or failed step leads, and how far a long catch-up is.
use super::quiesce::{MirrorWork, WriteResult};
use super::sync::{Asked, Step};
use super::{RemoteSource, Session};
use crate::network::{self, LocalNetwork};
use crate::{RemoteError, Result};
use statglass_proto::WireBucket;
use statglass_schema::Tier;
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
const REPLY_LIMIT: Duration = Duration::from_secs(120);

/// Whether the host stopped answering. Any message counts as life, since a Pong can queue
/// behind a page on a slow link, but the Pong itself must still come within two minutes.
pub(super) fn heartbeat_lost(now: Instant, sent: Instant, last_message: Instant) -> bool {
    unanswered(now, sent, last_message, HEARTBEAT_SILENCE)
}

/// Whether to stop waiting for a history reply and drop it if it still comes.
fn request_lost(now: Instant, sent: Instant, last_message: Instant) -> bool {
    unanswered(now, sent, last_message, REQUEST_SILENCE)
}

fn unanswered(now: Instant, sent: Instant, last_message: Instant, silence: Duration) -> bool {
    now.duration_since(sent) > REPLY_LIMIT || now.duration_since(sent.max(last_message)) > silence
}

impl Session<'_> {
    /// Continues a round, or reports what went wrong, once the mirror finished `work`.
    pub(super) async fn mirror_write_finished(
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
                }
            }
            (MirrorWork::Page { .. } | MirrorWork::Truncated, Err(error)) => {
                self.fail_round(error.to_string());
            }
            (MirrorWork::Head { next: Some(page) }, Ok(())) => self.sync.step = Step::Head(page),
            (MirrorWork::Head { next: None }, Ok(())) => {
                self.sync.go_to_tier(0);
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
    pub(super) fn check_history_reply(&mut self) -> Result<()> {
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
        self.sync_refill_pending();
        Ok(())
    }

    /// Reports a failed request. Recent rows are asked for again when next due, the head
    /// is skipped, and a tier ends the round.
    pub(super) fn request_failed(&mut self, asked: Asked, error: String) {
        match asked {
            Asked::Recent => self.history_trouble(error),
            Asked::Head(_) => self.abandon_head(error),
            Asked::Tier { .. } => self.fail_round(error),
        }
    }

    pub(super) fn abandon_head(&mut self, error: String) {
        self.sync.go_to_tier(0);
        self.history_trouble(error);
    }

    /// Ends the round. The next one starts after the usual period.
    pub(super) fn fail_round(&mut self, error: String) {
        self.sync.step = Step::Idle;
        self.sync.round_at = Instant::now();
        self.status.catching_up = false;
        self.status.sync_percent = None;
        self.history_trouble(error);
    }

    fn history_trouble(&mut self, error: String) {
        self.watermark_failed = false;
        self.status.history_error = Some(error);
        self.publish_status();
    }
}

/// A catch-up shorter than this shows no percentage: it is over before it can be read.
const LONG_CATCH_UP_MS: i64 = 10 * 60_000;
const PROGRESS_PERIOD: Duration = Duration::from_secs(1);

/// How much of one sync round has arrived, as rows across all its tiers.
#[derive(Default)]
pub(super) struct SyncProgress {
    /// The host's time when the round began, which every tier is syncing up to.
    now_ms: i64,
    tiers: Vec<TierProgress>,
    /// Some tier began far enough behind for the percentage to be worth showing.
    long: bool,
    published: Option<(Instant, u8)>,
}

struct TierProgress {
    tier: Tier,
    from_ms: i64,
    reached_ms: i64,
    started: bool,
}

impl TierProgress {
    fn rows_until(&self, to_ms: i64) -> i64 {
        to_ms.saturating_sub(self.from_ms).max(0) / self.tier.bucket_ms().unwrap_or(i64::MAX)
    }
}

impl SyncProgress {
    /// Starts a round at `now_ms`, host time. Each tier comes with the time its missing
    /// rows begin, `None` when only its first page will tell.
    pub(super) fn begin(
        now_ms: i64,
        missing_from: impl Iterator<Item = (Tier, Option<i64>)>,
    ) -> Self {
        let tiers: Vec<_> = missing_from
            .map(|(tier, from_ms)| {
                let from_ms = from_ms.unwrap_or(now_ms);
                TierProgress {
                    tier,
                    from_ms,
                    reached_ms: from_ms,
                    started: false,
                }
            })
            .collect();
        Self {
            now_ms,
            long: tiers
                .iter()
                .any(|tier| now_ms.saturating_sub(tier.from_ms) > LONG_CATCH_UP_MS),
            tiers,
            published: None,
        }
    }

    /// Counts a page of `tier` as arrived. The tier's first page also says where its
    /// missing rows really begin.
    pub(super) fn page_arrived(&mut self, tier: Tier, rows: &[WireBucket], more: bool) {
        let Some(progress) = self.tiers.iter_mut().find(|progress| progress.tier == tier) else {
            return;
        };
        let width = tier.bucket_ms().unwrap_or(0);
        let starts = || rows.iter().map(|row| row.bucket_ts);
        if !progress.started
            && let Some(oldest) = starts().min()
        {
            progress.started = true;
            progress.from_ms = oldest;
            progress.reached_ms = oldest;
            // Without `more`, one page is the whole tier. It can hold a single old row, a
            // newly closed 15-minute bucket for one, which is no long catch-up.
            let behind_ms = self.now_ms.saturating_sub(oldest.saturating_add(width));
            self.long |= more && behind_ms > LONG_CATCH_UP_MS;
        }
        if let Some(newest) = starts().max() {
            progress.reached_ms = progress.reached_ms.max(newest.saturating_add(width));
        }
        if !more {
            progress.reached_ms = self.now_ms;
        }
    }

    /// The percentage to show at `now`, or `None` for a short catch-up. It changes at most
    /// once a second and never goes down, though a tier's size is corrected along the way.
    pub(super) fn percent(&mut self, now: Instant) -> Option<u8> {
        if !self.long {
            return None;
        }
        let previous = match self.published {
            Some((at, shown)) if now.duration_since(at) < PROGRESS_PERIOD => return Some(shown),
            Some((_, shown)) => shown,
            None => 0,
        };
        let total: i64 = self.tiers.iter().map(|t| t.rows_until(self.now_ms)).sum();
        let arrived: i64 = self
            .tiers
            .iter()
            .map(|t| t.rows_until(t.reached_ms.min(self.now_ms)))
            .sum();
        let percent = u8::try_from(arrived * 100 / total.max(1)).unwrap_or(100);
        let shown = percent.min(100).max(previous);
        self.published = Some((now, shown));
        Some(shown)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: i64 = 1_800_000_000_000;
    const MINUTE: i64 = 60_000;
    const HOUR: i64 = 60 * MINUTE;

    fn rows(from_ms: i64, to_ms: i64, tier: Tier) -> Vec<WireBucket> {
        let width = tier.bucket_ms().unwrap();
        (from_ms / width..to_ms / width)
            .map(|bucket| WireBucket {
                seq: bucket,
                bucket_ts: bucket * width,
                layout_no: 0,
                stats: vec![],
            })
            .collect()
    }

    #[test]
    fn a_tier_counts_by_its_rows_and_a_corrected_start_never_lowers_the_figure() {
        let mut at = Instant::now();
        let mut next = || {
            at += PROGRESS_PERIOD;
            at
        };
        // 40 M15 rows and 3600 S10 rows.
        let starts = [(Tier::M15, NOW - 10 * HOUR), (Tier::S10, NOW - 10 * HOUR)];
        let mut progress = SyncProgress::begin(
            NOW,
            starts.map(|(tier, from)| (tier, Some(from))).into_iter(),
        );
        assert_eq!(progress.percent(next()), Some(0));
        progress.page_arrived(Tier::M15, &rows(NOW - 10 * HOUR, NOW, Tier::M15), false);
        assert_eq!(progress.percent(next()), Some(1));
        let half = rows(NOW - 10 * HOUR, NOW - 5 * HOUR, Tier::S10);
        progress.page_arrived(Tier::S10, &half, true);
        assert_eq!(progress.percent(next()), Some(50));
        // An older row than any before cannot take back what was shown.
        progress.page_arrived(
            Tier::S10,
            &rows(NOW - 9 * HOUR, NOW - 8 * HOUR, Tier::S10),
            true,
        );
        assert_eq!(progress.percent(next()), Some(50));
        progress.page_arrived(Tier::S10, &[], false);
        assert_eq!(progress.percent(next()), Some(100));
    }

    #[test]
    fn the_figure_moves_at_most_once_a_second() {
        let start = Instant::now();
        let mut progress = SyncProgress::begin(NOW, [(Tier::S10, Some(NOW - HOUR))].into_iter());
        assert_eq!(progress.percent(start), Some(0));
        progress.page_arrived(
            Tier::S10,
            &rows(NOW - HOUR, NOW - HOUR / 2, Tier::S10),
            true,
        );
        assert_eq!(
            progress.percent(start + Duration::from_millis(999)),
            Some(0)
        );
        assert_eq!(progress.percent(start + PROGRESS_PERIOD), Some(50));
    }

    #[test]
    fn a_first_page_reveals_a_long_catch_up_but_one_old_bucket_does_not() {
        for (more, shown) in [(true, true), (false, false)] {
            let mut progress = SyncProgress::begin(NOW, [(Tier::M15, None)].into_iter());
            assert_eq!(progress.percent(Instant::now()), None);
            progress.page_arrived(
                Tier::M15,
                &rows(NOW - 2 * HOUR, NOW - HOUR, Tier::M15),
                more,
            );
            assert_eq!(progress.percent(Instant::now()).is_some(), shown);
        }
    }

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
