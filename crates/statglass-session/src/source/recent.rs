//! Transient history refresh, independent of wire detail demand: when recent rows are due,
//! and the live ring they refill.
use super::sync::Asked;
use super::*;
use statglass_engine::Refill;
use statglass_proto::{WireBucket, WireLayout};

/// How soon a session asks again for the rows its ring is missing.
const RING_RETRY: Duration = Duration::from_secs(5);
/// How much longer than its interval a frame may take before the ring has a hole worth
/// refilling.
const LIVE_HOLE_MS: i64 = 10_000;

impl Session<'_> {
    /// Asks for recent rows when they are due. The caller has made sure no other history
    /// request is outstanding.
    pub(super) async fn request_recent(&mut self) -> Result<()> {
        let (detail, recent) = {
            let control = self.control.borrow();
            (control.interest.detail, control.recent_interest)
        };
        let due = if self.source.mirror.is_some() {
            // A window that just opened waits for its refill, so the request does not sit
            // out the rest of the period since the Hosts page last asked.
            let period = if detail && !self.ring_filled && !self.refill_failed {
                RING_RETRY
            } else {
                Duration::from_secs(if detail { 30 } else { 15 })
            };
            (detail || recent) && self.last_recent.elapsed() >= period
        } else {
            // Without a mirror the snapshot only refills the live ring, once per stretch
            // of live detail; a failed request is tried again after a short pause.
            detail && !self.ring_filled && self.last_recent.elapsed() >= RING_RETRY
        };
        if due {
            let now = self.host_now();
            let from_ms = if !detail && recent {
                if let Some(mirror) = self.source.mirror.clone() {
                    let watermark = tokio::task::spawn_blocking(move || mirror.recent_watermark())
                        .await
                        .map_err(|e| RemoteError::Transport(e.to_string()))
                        .and_then(|result| {
                            result.map_err(|e| RemoteError::Transport(e.to_string()))
                        });
                    match watermark {
                        Ok(from) => from.unwrap_or_else(|| now.saturating_sub(300_000)),
                        Err(error) => {
                            self.watermark_failed = true;
                            self.status.history_error =
                                Some(format!("reading the mirror watermark: {error}"));
                            self.last_recent = Instant::now();
                            (self.source.on_status)(self.status.clone());
                            return Ok(());
                        }
                    }
                } else {
                    now.saturating_sub(300_000)
                }
            } else {
                now.saturating_sub(300_000)
            };
            let request_changed = {
                let control = self.control.borrow();
                control.network != self.network
                    || (control.interest.detail, control.recent_interest) != (detail, recent)
            };
            if request_changed {
                return Ok(());
            }
            if self.watermark_failed {
                self.watermark_failed = false;
                self.status.history_error = None;
                (self.source.on_status)(self.status.clone());
            }
            self.write(&Message::RecentRequest {
                from_ms,
                to_ms: now,
            })
            .await?;
            self.last_recent = Instant::now();
            self.sync.sent(Asked::Recent);
        }

        Ok(())
    }

    /// A recent snapshot goes to the mirror, or without one straight into the live ring.
    pub(super) fn recent_rows(
        &mut self,
        epoch: uuid::Uuid,
        tier: Tier,
        complete_to_ms: i64,
        layouts: Vec<WireLayout>,
        rows: Vec<WireBucket>,
    ) -> Result<()> {
        if self
            .answered("recent snapshot", |asked| asked == Asked::Recent)?
            .is_none()
        {
            return Ok(());
        }
        if epoch != self.epoch {
            return Err(RemoteError::Transport(
                "source history was reset; reconnecting".into(),
            ));
        }
        if let Some(mirror) = self.source.mirror.clone() {
            self.mirror_write.start(MirrorWork::Recent, move || {
                mirror.recent(epoch, tier, complete_to_ms, layouts, rows)
            });
        } else {
            self.refill_ring_from_recent(tier, complete_to_ms, layouts, rows);
        }
        Ok(())
    }

    /// Replaces the summary frames in the live ring with the mirror's history, once per
    /// stretch of live detail, on a new timeline so open windows take the ring again. A
    /// failed read is tried again with the next recent snapshot.
    pub(super) async fn refill_ring_from_mirror(&mut self) -> Result<()> {
        if self.ring_filled || !self.control.borrow().interest.detail {
            return Ok(());
        }
        let Some(mirror) = self.source.mirror.clone() else {
            return Ok(());
        };
        let now = self.host_now();
        let history = tokio::task::spawn_blocking(move || mirror.ring_history(now))
            .await
            .map_err(|e| RemoteError::Transport(e.to_string()))?;
        let Some(history) = history else {
            self.refill_failed = true;
            self.sync_refill_pending();
            return Ok(());
        };
        self.ring_filled = true;
        let timeline = self.source.next_timeline.fetch_add(1, Ordering::Relaxed);
        let added = self.sink.live.refill(&history, timeline);
        if added > 0 {
            self.timeline = timeline;
            tracing::info!(host = %self.source.record.id, added, "live ring refilled from the mirror");
        }
        self.sync_refill_pending();
        Ok(())
    }

    /// Has the next recent snapshot refill the live ring once more.
    pub(super) fn want_ring_refill(&mut self) {
        self.ring_filled = false;
        self.refill_failed = false;
        self.sync_refill_pending();
    }

    /// Notes a live frame's time. A frame that comes long after the one before it on the
    /// same timeline leaves a hole in the ring, which stored rows can fill.
    pub(super) fn watch_for_live_hole(
        &mut self,
        ts_ms: i64,
        interval_ms: u32,
        same_timeline: bool,
    ) {
        let previous = self.last_live_ms.replace(ts_ms).filter(|_| same_timeline);
        let allowed_ms = i64::from(interval_ms) + LIVE_HOLE_MS;
        if previous.is_some_and(|previous| ts_ms.saturating_sub(previous) > allowed_ms) {
            self.want_ring_refill();
        }
    }

    /// A session without a mirror fills its live ring from the host's recent snapshot,
    /// so a window opened on a fresh connection shows the minutes before it. Runs once
    /// per stretch of live detail, like [`Self::refill_ring_from_mirror`]; a snapshot that fails
    /// validation is logged, not asked for again, and the ring keeps its live frames.
    fn refill_ring_from_recent(
        &mut self,
        tier: Tier,
        complete_to_ms: i64,
        layouts: Vec<WireLayout>,
        rows: Vec<WireBucket>,
    ) {
        if self.ring_filled || !self.control.borrow().interest.detail {
            return;
        }
        self.ring_filled = true;
        let host = self.source.record.id;
        let recent = match crate::recent_rows::recent_buckets(
            statglass_schema::Catalog::shared(),
            host,
            tier,
            complete_to_ms,
            layouts,
            rows,
        ) {
            Ok(recent) => recent,
            Err(error) => {
                tracing::warn!(%host, "refilling the live ring from recent rows: {error}");
                self.sync_refill_pending();
                return;
            }
        };
        let now = self.host_now();
        let query = statglass_engine::ring_history_query(host, now);
        let history = match statglass_store::history_recent(&query, &recent.rows) {
            Ok(history) => history,
            Err(error) => {
                tracing::warn!(%host, "reading recent rows for the live ring: {error}");
                self.sync_refill_pending();
                return;
            }
        };
        let timeline = self.source.next_timeline.fetch_add(1, Ordering::Relaxed);
        let added = self.sink.live.refill(&history, timeline);
        if added > 0 {
            self.timeline = timeline;
            tracing::info!(%host, added, "live ring refilled from recent rows");
        }
        self.sync_refill_pending();
    }

    /// Tells open windows whether the ring still waits on a refill from the host's
    /// history (D-159, D-171): until the one for this stretch of detail has run, unless
    /// the host keeps no history or the attempt failed. It does not wait for live detail
    /// to be on: a screen subscribes before its demand reaches the session, and a window
    /// that never sees the refill (detail withheld on cellular) stops waiting after
    /// [`statglass_ipc`]'s bound.
    pub(super) fn sync_refill_pending(&self) {
        let refill = if !self.history_available || self.ring_filled || self.refill_failed {
            Refill::None
        } else if self.control.borrow().interest.detail {
            Refill::Coming
        } else {
            Refill::Promised
        };
        self.sink.live.set_pending_refill(refill);
    }
}
