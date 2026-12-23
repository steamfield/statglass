//! Schedules a session's history requests: what is asked for, and in which order.
//!
//! A round syncs every tier once. It surveys the mirror, takes the newest hour first when
//! that is far behind, then the tiers from their durable cursors, coarsest first. Recent
//! rows go in between two pages. Replies carry no request id, so one request is
//! outstanding at a time.
use super::page_size::PageSize;
use super::quiesce::MirrorWork;
use super::{Instant, Session};
use crate::{MirrorError, MirrorSink, Result};
use progress::SyncProgress;
use statglass_proto::{Message, SyncRequest};
use statglass_schema::{Cursor, SyncKinds, Tier};
use std::collections::{HashMap, HashSet};
use std::sync::atomic::Ordering;
use std::time::Duration;

mod progress;
mod replies;
mod steps;

/// The span asked for ahead of the rest of history, and how far behind the 10 s tier has
/// to be before that is worth doing.
const HEAD_MS: i64 = 60 * 60_000;
/// What a recent snapshot covers. The live ring gets anything older from the 10 s tier.
const RECENT_MS: i64 = 5 * 60_000;
const MAX_PAGE_ROWS: u32 = 2000;

/// What a session knows about its history sync.
pub(super) struct HistorySync<'a> {
    /// The mirror's tiers, finest first. Empty without a mirror, so no round ever starts.
    tiers: &'a [Tier],
    pub(super) step: Step,
    /// When the last round began, or failed.
    pub(super) round_at: Instant,
    pub(super) outstanding: Option<Outstanding>,
    page_size: PageSize,
    progress: SyncProgress,
    /// The newest hour is asked for once per session.
    head_asked: bool,
    /// Whether the live ring still misses stored minutes that this session has to copy.
    ring: RingCatchUp,
    /// The mirror has seen this host's epoch. It refuses recent rows until then.
    pub(super) epoch_known: bool,
    /// The earliest row the host still had for a tier it truncated.
    pub(super) floors: HashMap<Tier, i64>,
    restart_cursor: HashSet<Tier>,
    unpruned_bytes: usize,
    unpruned_pages: usize,
}

/// Whether the live ring waits for a session's first sync. The recent snapshot fills only
/// its last minutes, so after a longer absence it is refilled once the rest has landed.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum RingCatchUp {
    /// No round has finished. `behind` once one began with minutes older than the recent
    /// snapshot to copy, even if it then failed with some of them landed.
    Waiting { behind: bool },
    /// A round has finished. Later ones trail by the host's commit period, never more.
    Done,
}

/// Where a round is.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Step {
    /// No round is running.
    Idle,
    /// A round is due and starts by reading how far the mirror reaches.
    Survey,
    Head(HeadPage),
    /// Syncing the tier at this place in the order, 0 being the coarsest.
    Tier(usize),
}

/// The next page of the newest hour. Its cursor lives only as long as the session, so the
/// durable 10 s cursor still covers every row before the hour.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct HeadPage {
    after: Option<Cursor>,
    from_ms: i64,
}

/// The one history request on the wire.
#[derive(Clone, Copy, Debug)]
pub(super) struct Outstanding {
    pub(super) asked: Asked,
    pub(super) sent: Instant,
    /// When it was given up on. Its reply is then dropped, not taken for a later one's.
    pub(super) abandoned: Option<Instant>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Asked {
    Recent,
    Head(HeadPage),
    Tier { tier: Tier, after: Option<Cursor> },
}

impl Asked {
    /// The tier a page or truncation must name to answer this request.
    pub(super) fn tier(self) -> Option<Tier> {
        match self {
            Self::Recent => None,
            Self::Head(_) => Some(Tier::S10),
            Self::Tier { tier, .. } => Some(tier),
        }
    }

    fn after(self) -> Option<Cursor> {
        match self {
            Self::Recent => None,
            Self::Head(HeadPage { after, .. }) | Self::Tier { after, .. } => after,
        }
    }
}

/// How far the mirror reaches, read as a round starts.
struct Survey {
    tiers: Vec<(Tier, Option<Cursor>, i64)>,
    s10_through: Option<i64>,
}

impl Survey {
    fn read(
        mirror: &dyn MirrorSink,
        tiers: impl Iterator<Item = Tier>,
        epoch: uuid::Uuid,
        kinds: SyncKinds,
        now: i64,
    ) -> std::result::Result<Self, MirrorError> {
        let tiers = tiers
            .map(|tier| {
                let cursor = mirror.cursor(tier, epoch, kinds)?;
                Ok((tier, cursor, mirror.history_floor(tier, now)))
            })
            .collect::<std::result::Result<_, MirrorError>>()?;
        Ok(Self {
            tiers,
            s10_through: mirror.recent_watermark()?,
        })
    }

    /// The newest hour goes first when the 10 s tier has no cursor, no rows left, or ends
    /// more than an hour ago.
    fn wants_head(&self, now: i64) -> bool {
        self.tiers.iter().any(|(tier, cursor, _)| {
            *tier == Tier::S10
                && (cursor.is_none()
                    || self
                        .s10_through
                        .is_none_or(|through| now.saturating_sub(through) > HEAD_MS))
        })
    }

    /// Whether 10 s rows from before the recent snapshot are still to be copied.
    fn beyond_recent(&self, now: i64) -> bool {
        self.s10_through
            .is_none_or(|through| now.saturating_sub(through) > RECENT_MS)
    }

    /// Where each tier's missing rows begin. The mirror only says so for the 10 s tier.
    /// The others were synced in the same rounds, so its end stands in for theirs until
    /// their first page tells.
    fn missing_from(&self) -> impl Iterator<Item = (Tier, Option<i64>)> {
        self.tiers.iter().map(|(tier, cursor, floor)| {
            let from = match cursor {
                None => Some(*floor),
                Some(_) if *tier == Tier::S10 => Some(self.s10_through.unwrap_or(*floor)),
                Some(_) => self.s10_through,
            };
            (*tier, from.map(|from| from.max(*floor)))
        })
    }
}

impl<'a> HistorySync<'a> {
    pub(super) fn new(tiers: &'a [Tier]) -> Self {
        Self {
            tiers,
            step: if tiers.is_empty() {
                Step::Idle
            } else {
                Step::Survey
            },
            round_at: Instant::now(),
            outstanding: None,
            page_size: PageSize::new(),
            progress: SyncProgress::default(),
            head_asked: false,
            ring: RingCatchUp::Waiting { behind: false },
            epoch_known: tiers.is_empty(),
            floors: HashMap::new(),
            restart_cursor: HashSet::new(),
            unpruned_bytes: 0,
            unpruned_pages: 0,
        }
    }

    /// Starts a round unless one is running or there is nothing to sync into.
    pub(super) fn start_round(&mut self) {
        if self.step == Step::Idle && !self.tiers.is_empty() {
            self.step = Step::Survey;
        }
    }

    /// Coarsest first: a few rows cover the longest charts while the many follow.
    fn in_order(&self) -> impl Iterator<Item = Tier> + use<'a> {
        self.tiers.iter().rev().copied()
    }

    pub(super) fn go_to_tier(&mut self, place: usize) {
        self.step = if place < self.tiers.len() {
            Step::Tier(place)
        } else {
            Step::Idle
        };
    }

    /// Notes that the 10 s rows the live ring reads have landed. Returns true when the
    /// ring was filled without them.
    fn ring_caught_up(&mut self) -> bool {
        std::mem::replace(&mut self.ring, RingCatchUp::Done)
            == RingCatchUp::Waiting { behind: true }
    }

    pub(super) fn sent(&mut self, asked: Asked) {
        self.outstanding = Some(Outstanding {
            asked,
            sent: Instant::now(),
            abandoned: None,
        });
    }

    /// A recent request was given up on, and its reply may still come.
    pub(super) fn recent_abandoned(&self) -> bool {
        self.outstanding
            .is_some_and(|o| o.asked == Asked::Recent && o.abandoned.is_some())
    }
}

impl Session<'_> {
    /// Now on the host's clock, which history is timed by.
    pub(super) fn host_now(&self) -> i64 {
        self.source
            .clock
            .now_ms()
            .unwrap_or_else(statglass_engine::wall_ms)
    }

    pub(super) fn publish_status(&self) {
        (self.source.on_status)(self.status.clone());
    }

    /// Sends the next history request when none is outstanding. Returns true when the
    /// session should look at its control state again before waiting for anything.
    pub(super) async fn request_history(&mut self) -> Result<bool> {
        if !self.clock_ready
            || !self.history_available
            || self.sync.outstanding.is_some()
            || self.mirror_write.running()
        {
            return Ok(false);
        }
        if self.sync.step == Step::Survey && !self.begin_round().await? {
            return Ok(true);
        }
        if self.sync.epoch_known {
            self.request_recent().await?;
        }
        if self.sync.outstanding.is_some() {
            return Ok(false);
        }
        self.request_page().await
    }

    /// Reads how far the mirror reaches and picks the round's first step. Returns false
    /// when the mirror could not be read, which ends the round.
    async fn begin_round(&mut self) -> Result<bool> {
        let Some(mirror) = self.source.mirror.clone() else {
            self.sync.step = Step::Idle;
            return Ok(true);
        };
        let now = self.host_now();
        let (order, epoch, kinds) = (
            self.sync.in_order().collect::<Vec<_>>(),
            self.epoch,
            self.kinds,
        );
        let survey = self
            .mirror_write
            .read(move || Survey::read(&*mirror, order.into_iter(), epoch, kinds, now))
            .await?;
        let survey = match survey {
            Ok(survey) => survey,
            Err(error) => {
                self.fail_round(error.to_string());
                return Ok(false);
            }
        };
        self.sync.epoch_known = true;
        self.sync.round_at = Instant::now();
        self.sync.progress = SyncProgress::begin(now, survey.missing_from());
        if self.sync.ring == (RingCatchUp::Waiting { behind: false }) {
            self.sync.ring = RingCatchUp::Waiting {
                behind: survey.beyond_recent(now),
            };
        }
        if !self.sync.head_asked && survey.wants_head(now) {
            self.sync.head_asked = true;
            self.sync.step = Step::Head(HeadPage {
                after: None,
                from_ms: now.saturating_sub(HEAD_MS),
            });
        } else {
            self.sync.go_to_tier(0);
        }
        Ok(true)
    }

    async fn request_page(&mut self) -> Result<bool> {
        let (asked, from_ms) = match self.sync.step {
            Step::Idle | Step::Survey => return Ok(false),
            Step::Head(page) => (Asked::Head(page), page.from_ms),
            Step::Tier(place) => match self.resume_point(place).await? {
                Some((tier, after, from_ms)) => (Asked::Tier { tier, after }, from_ms),
                None => return Ok(true),
            },
        };
        let Some(tier) = asked.tier() else {
            return Ok(false);
        };
        if self.control.has_changed().unwrap_or(false) {
            return Ok(true);
        }
        self.write(&Message::SyncRequest(SyncRequest {
            tier,
            after: asked.after(),
            max_rows: MAX_PAGE_ROWS,
            from_ms: Some(from_ms),
            max_bytes: Some(self.sync.page_size.bytes()),
        }))
        .await?;
        if matches!(asked, Asked::Tier { .. }) {
            self.sync.restart_cursor.remove(&tier);
        }
        self.sync.sent(asked);
        self.status.catching_up = true;
        self.status.sync_percent = self.sync.progress.percent(Instant::now());
        self.publish_status();
        Ok(false)
    }

    /// The tier at `place`, its durable cursor and the oldest time worth asking for.
    /// `None` when the mirror could not be read, which ends the round.
    async fn resume_point(&mut self, place: usize) -> Result<Option<(Tier, Option<Cursor>, i64)>> {
        let tier = self.sync.in_order().nth(place);
        let (Some(tier), Some(mirror)) = (tier, self.source.mirror.clone()) else {
            self.sync.step = Step::Idle;
            return Ok(None);
        };
        let restart = self.sync.restart_cursor.contains(&tier);
        let (epoch, kinds, now) = (self.epoch, self.kinds, self.host_now());
        let position = self
            .mirror_write
            .read(move || {
                let after = if restart {
                    None
                } else {
                    mirror.cursor(tier, epoch, kinds)?
                };
                Ok((after, mirror.history_floor(tier, now)))
            })
            .await?;
        match position {
            Ok((after, floor)) => {
                let earliest = self.sync.floors.get(&tier).copied().unwrap_or(i64::MIN);
                Ok(Some((tier, after, floor.max(earliest))))
            }
            Err(error) => {
                self.fail_round(error.to_string());
                Ok(None)
            }
        }
    }

    /// Between rounds: prunes the mirror after a finished one, then starts the next when
    /// it is due.
    pub(super) fn tend_idle_history(&mut self) {
        if self.sync.step != Step::Idle
            || self.sync.outstanding.is_some()
            || self.mirror_write.running()
        {
            return;
        }
        if self.status.catching_up
            && let Some(mirror) = self.source.mirror.clone()
        {
            let now = self.host_now();
            self.mirror_write
                .start(MirrorWork::Prune, move || mirror.prune(now));
            return;
        }
        let period = if self.source.controller_battery.load(Ordering::Relaxed) {
            Duration::from_secs(300)
        } else {
            Duration::from_secs(60)
        };
        if self.sync.round_at.elapsed() >= period {
            self.sync.start_round();
        }
    }
}
