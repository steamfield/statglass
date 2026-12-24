//! A wall clock that disagrees with the time that really passed: steps (NTP, a manual
//! change), stalls without a sleep event, and the hold on history after a step back.

use std::sync::Arc;

use statglass_collect::Tick;
use statglass_schema::{Gap, GapReason, ceil_to};

use super::Engine;
use crate::bus::{BusMsg, FrameLayout};

/// Ticks of continuous time without a tick, and without a sleep event, after which the
/// engine records the hole as a `stalled` gap. The host was awake (a sleep would have
/// sent an event on macOS; Linux has no sleep source) and the process was not scheduled:
/// cgroup memory or CPU throttling, a stopped process, a blocked thread. Fewer missing
/// ticks are just skipped ticks.
const STALL_TICKS: i64 = 5;

/// A wall clock that moved this many base ticks more (or less) than the continuous
/// clock between two ticks was stepped (NTP, a manual change, a time zone bug), not
/// merely late (D-064). At least [`CLOCK_STEP_MIN_MS`], so ordinary NTP slews at a fast
/// interval are not steps.
const CLOCK_STEP_TICKS: i64 = 2;

/// The smallest wall-clock jump that counts as a step, whatever the interval.
const CLOCK_STEP_MIN_MS: i64 = 2_000;

/// The longest the engine holds persistence after the wall clock stepped back (D-070).
/// Rows the old clock wrote beyond it are discarded, so a clock that ran months ahead
/// does not stop history for months.
pub(super) const MAX_PERSIST_HOLD_MS: i64 = 3_600_000;

const MINUTE_MS: i64 = 60_000;

/// How far the wall clock may move beyond the continuous clock before it was stepped.
pub(super) fn clock_step_threshold(interval_ms: i64) -> i64 {
    (CLOCK_STEP_TICKS * interval_ms).max(CLOCK_STEP_MIN_MS)
}

impl Engine {
    /// Checks the time since the last tick: a wall-clock step, or a stall with no sleep
    /// event, which gets a `stalled` gap.
    pub(super) fn check_clock(&mut self, t: Tick) {
        let Some(prev) = self.last_tick else {
            return;
        };
        let ts = t.wall_ms;
        let held_ns = t.continuous_ns.saturating_sub(prev.continuous_ns);
        let held_ms = i64::try_from(held_ns / 1_000_000).unwrap_or(i64::MAX);
        let interval = i64::from(self.interval_ms);
        // How far the wall clock moved beyond what actually elapsed.
        let step = (ts - prev.wall_ms).saturating_sub(held_ms);
        if step.abs() > clock_step_threshold(interval) || ts <= prev.wall_ms {
            self.on_clock_step(ts, step);
        } else if held_ms > STALL_TICKS * interval {
            self.on_stall(prev.wall_ms + interval, ts, held_ms);
        }
    }

    /// No tick and no sleep event for several intervals: nothing was measured over
    /// `[start, ts)`.
    fn on_stall(&mut self, start: i64, ts: i64, held_ms: i64) {
        if start < ts {
            match Gap::host(start, Some(ts), GapReason::Stalled) {
                Ok(gap) => self.write_gap(gap),
                Err(e) => tracing::warn!("stall gap rejected: {e}"),
            }
        }
        self.reprobe.all = true;
        self.sink.live.usage_recording().recorder.restart(ts);
        tracing::warn!(held_ms, "ticks stalled without a sleep event");
    }

    /// The wall clock moved `step` ms more than the continuous clock since the last tick
    /// (negative: it went back), and now reads `ts`. Treated like a sleep: the open buckets
    /// are flushed and dropped, and the hole gets a `clock_changed` gap. Going back,
    /// nothing is persisted until the clock passes the newest bucket already written
    /// (D-064). Frames from here on carry the next `timeline`, which tells subscribers to
    /// drop what they hold from the stepped time on; the hub's ring does the same when the
    /// stepped frame arrives.
    pub(super) fn on_clock_step(&mut self, ts: i64, step: i64) {
        tracing::warn!(step_ms = step, "wall clock stepped");
        self.flush_buckets(ts - step);
        let written_to = self.reset_buckets(ts, step);
        self.detect.reset();
        self.last_proc_bucket = None;
        // `flush_buckets` wrote the open per-app buckets; a sample reaching back before
        // the step would put time that was not lived on the new timeline.
        self.close_net_as_is(self.ticker.now());
        self.sink.live.usage_recording().recorder.restart(ts);
        if step < 0 {
            self.sink.live.net_drop_after(ts);
            self.sink.live.usage_drop_after(ts);
            self.sink.live.drop_usage_after(ts);
        }
        self.shift_read_times(step);
        let gap = if step > 0 {
            // Forward: the minutes the clock skipped were never lived.
            Gap::host(ts - step, Some(ts), GapReason::ClockChanged)
        } else {
            let until = self.hold_persistence(ts, written_to.unwrap_or(ts).max(ts));
            Gap::host(ts, Some(until), GapReason::ClockChanged)
        };
        match gap {
            Ok(gap) => self.write_step_gap(gap),
            Err(e) => tracing::warn!("clock step gap rejected: {e}"),
        }
        // After the gap: the discard commits what was queued before it, the gap with it.
        self.discard_ahead(ts);
        self.timeline = self.timeline.wrapping_add(1);
        self.bump_layout();
        self.publish_status();
    }

    /// Drops the open rollup buckets. Returns how far the old clock's buckets reach, the
    /// ones an earlier step still holds back included.
    fn reset_buckets(&mut self, ts: i64, step: i64) -> Option<i64> {
        let mut rollups = self.sink.live.rollups();
        let end = rollups.bucket_end();
        rollups.reset();
        if step < 0 {
            rollups.drop_after(ts);
        }
        end.into_iter().chain(self.persist_from).max()
    }

    /// Moves the times of past readings onto the stepped clock, so held values keep their
    /// age and the next spans count only time that passed.
    fn shift_read_times(&mut self, step: i64) {
        let readings = self.readings.iter_mut().flatten().map(|r| &mut r.at_ms);
        let reads = self.slots.iter_mut().filter_map(|s| s.read_at_ms.as_mut());
        for at_ms in readings.chain(reads) {
            *at_ms = at_ms.saturating_add(step);
        }
    }

    /// Holds persistence after a step back to `ts`, until the clock passes `written_to`,
    /// what the old clock already wrote. Returns when the hold ends.
    fn hold_persistence(&mut self, ts: i64, written_to: i64) -> i64 {
        // Hold for at most an hour, ending on a minute boundary so the first minute
        // written again is whole (D-070).
        let cap = ceil_to(ts + MAX_PERSIST_HOLD_MS, MINUTE_MS);
        let until = written_to.min(cap);
        if written_to > until {
            // The old clock wrote past the hold: drop those rows so the new timeline
            // never upserts into them.
            tracing::warn!(
                from_ms = until,
                to_ms = written_to,
                "discarding history the wall clock wrote ahead of itself"
            );
            self.discard_pending = Some(self.discard_pending.map_or(until, |p| p.min(until)));
        }
        // A pending discard keeps the hold even when this step needs none: the next
        // tick past it retries the discard before anything is persisted again.
        self.persist_from = (until > ts || self.discard_pending.is_some()).then_some(until);
        until
    }

    /// Writes a step's `clock_changed` gap, unless the step left no hole.
    fn write_step_gap(&mut self, gap: Gap) {
        let Some(end) = gap.end_ms.filter(|&end| end > gap.start_ms) else {
            return;
        };
        // While a discard is pending nothing is persisted, so an earlier step's
        // gap that began before this one widens to cover both instead of being
        // forgotten.
        self.clock_gap = self.discard_pending.map(|_| match self.clock_gap {
            Some((s, e)) if s < gap.start_ms => (s, e.max(end)),
            _ => (gap.start_ms, end),
        });
        self.write_gap(gap);
    }

    /// Republishes the current series under a new layout number after the wall clock
    /// stepped. Subscribers reset on the frame's `timeline`, not on this.
    fn bump_layout(&mut self) {
        let frame = Arc::new(FrameLayout {
            layout_no: self.layout.frame.layout_no + 1,
            series: Arc::clone(&self.layout.frame.series),
        });
        self.layout.frame = Arc::clone(&frame);
        self.sink.live.publish(BusMsg::Layout(frame));
    }
}
