//! Takes the host's answers to history requests: matches each to what was asked, checks it
//! and hands it to the mirror.
use super::super::quiesce::MirrorWork;
use super::{Asked, HeadPage, HistorySync, Instant, Session};
use crate::{MirrorSink, RemoteError, Result};
use statglass_proto::{Message, SyncPage};
use statglass_schema::{Cursor, Tier};
use std::sync::Arc;

const MAX_PAGE_BYTES: usize = 256 * 1024;
/// Pruning the mirror costs a write, so it runs once per this much synced history.
const PRUNE_EVERY_BYTES: usize = 1024 * 1024;
const PRUNE_EVERY_PAGES: usize = 16;

impl HistorySync<'_> {
    /// Counts a page toward the next prune, and says whether that is now.
    fn prune_due(&mut self, page_bytes: usize) -> bool {
        self.unpruned_bytes = self.unpruned_bytes.saturating_add(page_bytes);
        self.unpruned_pages += 1;
        let due =
            self.unpruned_bytes >= PRUNE_EVERY_BYTES || self.unpruned_pages >= PRUNE_EVERY_PAGES;
        if due {
            self.unpruned_bytes = 0;
            self.unpruned_pages = 0;
        }
        due
    }
}

impl Session<'_> {
    /// Matches a reply to the request it answers. `None` is a reply that came after its
    /// request was given up on, to be dropped.
    ///
    /// # Errors
    ///
    /// [`RemoteError::Transport`] when nothing outstanding asked for it.
    pub(in crate::source) fn answered(
        &mut self,
        reply: &str,
        answers: impl Fn(Asked) -> bool,
    ) -> Result<Option<(Asked, Instant)>> {
        let Some(outstanding) = self.sync.outstanding.take_if(|o| answers(o.asked)) else {
            return Err(RemoteError::Transport(format!("unsolicited {reply}")));
        };
        if outstanding.abandoned.is_some() {
            tracing::debug!(reply, asked = ?outstanding.asked, "dropping a late reply");
            return Ok(None);
        }
        Ok(Some((outstanding.asked, outstanding.sent)))
    }

    /// Takes a page: the newest hour goes to the mirror's memory, any other to its store.
    pub(in crate::source) fn page_reply(&mut self, page: SyncPage) -> Result<()> {
        let tier = page.tier;
        let Some((asked, sent)) = self.answered("sync page", |asked| asked.tier() == Some(tier))?
        else {
            return Ok(());
        };
        // Taken before the mirror sees the page: a slow disk says nothing about the link.
        let elapsed = sent.elapsed();
        self.check_epoch(page.epoch)?;
        let after = asked.after().map_or(0, |cursor| cursor.seq);
        if page.last_seq < after || (page.more && page.last_seq == after) {
            return Err(RemoteError::Protocol("sync cursor did not advance".into()));
        }
        let received_bytes =
            statglass_proto::encode_message(&Message::SyncPage(page.clone()))?.len();
        if received_bytes > MAX_PAGE_BYTES {
            return Err(RemoteError::Protocol("oversized history page".into()));
        }
        let Some(mirror) = self.source.mirror.clone() else {
            return Err(RemoteError::Transport(
                "a sync page without a mirror".into(),
            ));
        };
        self.sync.page_size.observe(
            received_bytes,
            elapsed,
            self.fastest_pong.unwrap_or_default(),
        );
        if let Asked::Head(head) = asked {
            let next = page.more.then_some(HeadPage {
                after: Some(Cursor {
                    epoch: page.epoch,
                    seq: page.last_seq,
                }),
                ..head
            });
            self.mirror_write.start(MirrorWork::Head { next }, move || {
                mirror.head(page, head.after.is_none())
            });
            return Ok(());
        }
        self.sync.progress.page_arrived(tier, &page.rows, page.more);
        self.show_progress();
        self.store_page(mirror, page, received_bytes);
        Ok(())
    }

    fn store_page(&mut self, mirror: Arc<dyn MirrorSink>, page: SyncPage, page_bytes: usize) {
        let prune = self.sync.prune_due(page_bytes);
        let (kinds, now, more) = (self.kinds, self.host_now(), page.more);
        self.mirror_write.start(MirrorWork::Page { more }, move || {
            let result = mirror
                .ingest(page, kinds)
                .and_then(|()| mirror.enforce_budget(now));
            if prune || result.is_err() {
                mirror.prune(now)?;
            }
            result
        });
    }

    /// The host pruned past the cursor it was given: the tier starts over at its earliest
    /// row, and the newest hour is left to the ordinary sync.
    pub(in crate::source) fn truncated_reply(
        &mut self,
        tier: Tier,
        earliest_ms: i64,
        epoch: uuid::Uuid,
    ) -> Result<()> {
        let Some((asked, _)) = self.answered("truncation", |asked| asked.tier() == Some(tier))?
        else {
            return Ok(());
        };
        self.check_epoch(epoch)?;
        if let Asked::Head(_) = asked {
            self.abandon_head("the host pruned the newest hour while it was being read".into());
            return Ok(());
        }
        if let Some(mirror) = self.source.mirror.clone() {
            self.mirror_write.start(MirrorWork::Truncated, move || {
                mirror.truncated(tier, epoch, earliest_ms)
            });
        }
        self.sync.floors.insert(tier, earliest_ms);
        self.sync.restart_cursor.insert(tier);
        Ok(())
    }

    /// The host answered a history request with an error. Errors name no request either, so
    /// one that may belong to a request already given up on reconnects.
    pub(in crate::source) fn history_refused(&mut self, message: String) -> Result<()> {
        match self.sync.outstanding.take() {
            Some(outstanding) if outstanding.abandoned.is_some() => {
                return Err(RemoteError::Transport(message));
            }
            Some(outstanding) => self.request_failed(outstanding.asked, message),
            None => self.fail_round(message),
        }
        Ok(())
    }

    fn check_epoch(&self, epoch: uuid::Uuid) -> Result<()> {
        if epoch == self.epoch {
            return Ok(());
        }
        Err(RemoteError::Transport(
            "source history was reset; reconnecting".into(),
        ))
    }

    fn show_progress(&mut self) {
        let percent = self.sync.progress.percent(Instant::now());
        if self.status.sync_percent != percent {
            self.status.sync_percent = percent;
            self.publish_status();
        }
    }
}
