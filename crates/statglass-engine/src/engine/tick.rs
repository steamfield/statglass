//! The per-tick path: what happens on a tick, in order. The frame, the rollups and the
//! events are here; sampling and the clock checks have their own modules.

use std::sync::Arc;

use statglass_collect::{ProcessSample, Tick};

use super::{Engine, hold_ms, stale_ms};
use crate::bus::{BusMsg, LiveFrame};

impl Engine {
    pub(super) fn on_tick(&mut self, t: Tick) {
        let ts = t.wall_ms;
        self.ticks += 1;
        self.update_power();

        self.sync_usage_generation(ts);
        self.check_clock(t);
        self.last_tick = Some(t);

        if !self.reprobe.is_empty() {
            let which = std::mem::take(&mut self.reprobe);
            self.do_reprobe(&which);
        }

        let interval = self.interval_ms;
        let t = Tick {
            interval_ms: interval,
            ..t
        };
        let procs = self.sample(t);
        let frame = self.publish_frame(ts, interval);
        self.persist_tick(t, &frame, procs);
    }

    /// Works out each series' sampling period on this tick: a held value stays current for
    /// 2.5 times it (the larger of the catalog period, its collector's current period and
    /// the base tick), so a collector that drops to its idle rate does not blink to a gap.
    fn update_series_periods(&mut self, interval: u32) {
        let slots = &self.slots;
        self.series_period.clear();
        self.series_period.extend(self.layout.meta.iter().map(|m| {
            let own = m
                .owner
                .and_then(|o| slots.get(o))
                .map_or(0, |slot| slot.period_ms);
            m.period_ms.max(own).max(interval)
        }));
        let holds = self.series_period.iter().map(|&p| hold_ms(p));
        if !self.holds.iter().copied().eq(holds.clone()) {
            self.holds = holds.collect();
        }
    }

    /// Builds this tick's frame from the scratch values and the last readings, and
    /// publishes it.
    fn publish_frame(&mut self, ts: i64, interval: u32) -> Arc<LiveFrame> {
        self.update_series_periods(interval);
        // One allocation each for the raw values, the held values and the frame: the
        // frame is shared with the hub's ring, the bus and every subscriber.
        let values: Arc<[f32]> = Arc::from(self.scratch.as_slice());
        let held: Arc<[f32]> = self
            .readings
            .iter()
            .zip(&self.series_period)
            .map(|(reading, &period)| {
                reading
                    .filter(|r| r.at_ms.saturating_add(stale_ms(period)) >= ts)
                    .map_or(f32::NAN, |r| r.value)
            })
            .collect();
        let frame = Arc::new(LiveFrame {
            ts_ms: ts,
            interval_ms: interval,
            layout: Arc::clone(&self.layout.frame),
            timeline: self.timeline,
            values,
            held,
            holds: Arc::clone(&self.holds),
        });
        self.sink.live.publish(BusMsg::Frame(Arc::clone(&frame)));
        frame
    }

    /// Feeds the frame to the rollups and the store, runs the detectors and publishes
    /// the process rows.
    fn persist_tick(&mut self, t: Tick, frame: &LiveFrame, procs: Vec<ProcessSample>) {
        let ts = t.wall_ms;
        let persist = self.persisting(ts);
        self.account_net(&t, persist);
        if !persist {
            if !procs.is_empty() {
                self.publish_processes(ts, procs);
            }
            return;
        }
        self.account_usage(t, &procs);
        self.roll_up(ts, frame);

        let batch = (!procs.is_empty()).then_some(procs.as_slice());
        self.detect_events(ts, &frame.values, batch);

        if !procs.is_empty() {
            self.on_processes(ts, procs);
        }
    }

    /// Whether this tick may be persisted: not while the wall clock is behind buckets
    /// already written (D-064). Ends the hold once the clock has passed them.
    fn persisting(&mut self, ts: i64) -> bool {
        let Some(from) = self.persist_from else {
            return true;
        };
        // A discard the store has not confirmed keeps the hold: persisting now would
        // upsert into the old clock's rows.
        if ts < from || !self.discard_ahead(ts) {
            return false;
        }
        self.sink.live.usage_recording().recorder.restart(from);
        self.persist_from = None;
        self.publish_status();
        tracing::info!("wall clock passed the held span; persisting again");
        true
    }

    /// Adds the frame's persisted values to the rollups and queues the rows of the buckets
    /// that closed.
    fn roll_up(&mut self, ts: i64, frame: &LiveFrame) {
        let persisted = &self.layout.persisted;
        let (meta, readings, periods) = (&self.layout.meta, &self.readings, &self.series_period);
        // Each value with its rollup weight (D-092): for a span average, the span it
        // covers (its current period when the read was a new baseline); for a gauge, 1.
        let vals = self.layout.persisted_idx.iter().map(|&i| {
            let v = frame.values.get(i).copied().unwrap_or(f32::NAN);
            let span = readings.get(i).copied().flatten().and_then(|r| r.span_ms);
            let weight = match (meta.get(i), span, periods.get(i)) {
                (Some(m), Some(span), _) if m.span_weighted => span as f64,
                (Some(m), _, Some(&period)) if m.span_weighted => f64::from(period.max(1)),
                _ => 1.0,
            };
            (v, weight)
        });
        let minute_closed =
            self.sink
                .live
                .rollups()
                .add(self.host, ts, persisted, vals, &mut self.rows);
        self.write_rows(ts);
        if minute_closed {
            tracing::info!(
                ticks = self.ticks,
                series = self.layout.frame.series.len(),
                persisted = self.layout.persisted.len(),
                layout_no = self.layout.frame.layout_no,
                interval_ms = self.interval_ms,
                "engine minute"
            );
        }
    }

    /// Runs the detectors and alert rules on a persisted tick. Each event is queued to
    /// the store with a commit request behind it, so readers see it within one writer
    /// round trip rather than at the next batch commit (D-083), and published on the bus
    /// right away, before that commit lands.
    fn detect_events(&mut self, ts: i64, values: &[f32], batch: Option<&[ProcessSample]>) {
        let mut events = std::mem::take(&mut self.events);
        self.detect
            .on_tick(ts, values, &self.series_period, batch, &mut events);
        if !events.is_empty() {
            if let Some(store) = &self.sink.store {
                let r = events
                    .iter()
                    .try_for_each(|e| store.record_event(self.host, e))
                    .and_then(|()| store.commit_soon());
                self.store_result("event", r, ts);
            }
            for e in events.drain(..) {
                tracing::info!(kind = e.detail.kind(), processes = ?e.processes, "event");
                self.sink.live.publish(BusMsg::Event(Arc::new(e)));
            }
        }
        self.events = events;
    }
}
