//! One collector as the engine runs it: its last probe, whether it is sampled, and when
//! it was last read.

use statglass_collect::{Cadence, Collector, Every, Interest, Probe, Tick};
use statglass_schema::SeriesKey;

use super::RateLimit;

pub(super) struct Slot {
    pub(super) collector: Box<dyn Collector>,
    pub(super) probe: Option<Probe>,
    /// Sampled at all: some of its probed series are in the layout, or it produces no
    /// series (process rows) and none of its modules is switched off.
    pub(super) active: bool,
    /// When it was last sampled, for its cadence's minimum period.
    pub(super) every: Every,
    /// Its minimum period on the current tick, for held-value staleness; 0 while its
    /// cadence does not sample it.
    pub(super) period_ms: u32,
    /// When its collector last read the OS (its `sample` ran, whether or not it produced
    /// values); `None` when it has no baseline: never sampled, re-probed, released, or
    /// inactive on a tick. A span average or rate covers the time since that read, not
    /// since the series' previous value (D-092).
    pub(super) read_at_ms: Option<i64>,
    /// Sampled since its [`Cadence::OnDemand`] interest began; it is released when the
    /// interest ends.
    ///
    /// [`Cadence::OnDemand`]: statglass_collect::Cadence::OnDemand
    pub(super) demanded: bool,
    /// The collector's `series_revision` as of its last probe.
    revision: u64,
    pub(super) errors: RateLimit,
}

impl Slot {
    pub(super) fn new(collector: Box<dyn Collector>) -> Self {
        Self {
            collector,
            probe: None,
            active: false,
            every: Every::new(0),
            period_ms: 0,
            read_at_ms: None,
            demanded: false,
            revision: 0,
            errors: RateLimit::default(),
        }
    }

    /// The series the last probe listed.
    pub(super) fn keys(&self) -> &[SeriesKey] {
        match &self.probe {
            Some(Probe::Supported(keys)) => keys,
            _ => &[],
        }
    }

    /// Probes the collector and records the series revision that probe answers.
    pub(super) fn run_probe(&mut self) {
        self.probe = Some(self.collector.probe());
        self.revision = self.collector.series_revision();
    }

    /// Probes the collector and samples it from scratch: a probe resets its rate state, so
    /// its next read is a baseline.
    pub(super) fn restart(&mut self) {
        self.run_probe();
        self.every.reset();
        self.read_at_ms = None;
    }

    /// Whether the collector's series changed since its last probe.
    pub(super) fn revised(&self) -> bool {
        self.collector.series_revision() != self.revision
    }

    /// Whether the collector produces the process rows the network and GPU columns join.
    pub(super) fn samples_processes(&self) -> bool {
        matches!(
            self.collector.cadence(),
            Cadence::Adaptive {
                interest: Interest::Processes,
                ..
            }
        )
    }

    /// Frees what the collector holds open. It is due again as soon as something asks for
    /// it, and that read is a baseline.
    pub(super) fn release(&mut self) {
        self.collector.release();
        self.demanded = false;
        self.every.reset();
        self.read_at_ms = None;
    }

    /// Whether the collector is to be read on tick `t`, at the period its cadence and the
    /// tick's interests give (`None`: not sampled at all). A due tick counts as its read.
    pub(super) fn due(&mut self, t: &Tick, period_ms: Option<u32>) -> bool {
        self.period_ms = period_ms.unwrap_or(0);
        let Some(period_ms) = period_ms.filter(|_| self.active) else {
            // Not sampling: its next read starts a new baseline.
            self.read_at_ms = None;
            return false;
        };
        let due = self.every.due_with(period_ms, t);
        if due && matches!(self.collector.cadence(), Cadence::OnDemand(_)) {
            self.demanded = true;
        }
        due
    }

    /// Records a read at `ts` and returns the time its values cover, ms: since the previous
    /// read, even when that read produced nothing (a counter reset, a dropped rate),
    /// because the collector's baseline moved then. `None` when there was none.
    pub(super) fn note_read(&mut self, ts: i64) -> Option<i64> {
        self.read_at_ms
            .replace(ts)
            .map(|previous| ts.saturating_sub(previous).max(1))
    }
}

#[cfg(test)]
mod tests {
    use statglass_collect::{CollectError, CollectorId, SampleBuf};
    use statglass_schema::Entitlement;

    use super::*;

    struct OnDemand;
    impl Collector for OnDemand {
        fn id(&self) -> CollectorId {
            CollectorId("on_demand")
        }
        fn cadence(&self) -> Cadence {
            Cadence::OnDemand(Interest::Detail)
        }
        fn required_entitlements(&self) -> &'static [Entitlement] {
            &[Entitlement::None]
        }
        fn probe(&mut self) -> Probe {
            Probe::Supported(Vec::new())
        }
        fn sample(&mut self, _: &Tick, _: &mut SampleBuf) -> Result<(), CollectError> {
            Ok(())
        }
    }

    /// A value must not claim to cover the time its collector was closed for.
    #[test]
    fn the_first_read_after_a_release_or_a_probe_covers_no_earlier_time() {
        let mut slot = Slot::new(Box::new(OnDemand));
        assert_eq!(slot.note_read(1_000), None, "never read before");
        assert_eq!(slot.note_read(3_000), Some(2_000));
        slot.release();
        assert_eq!(slot.note_read(60_000), None);
        assert_eq!(slot.note_read(61_000), Some(1_000));
        slot.restart();
        assert_eq!(slot.note_read(90_000), None);
    }
}
