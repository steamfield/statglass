//! Asks for process rows less often while the link is backed up.
//!
//! Process rows are most of the live stream, over 40 KB/s on a busy Linux host. The host
//! sends them only when nothing else is waiting, but it cannot see past its own socket: on
//! a link slower than the stream they queue in the buffers along the way, and every frame,
//! page and Pong behind them arrives later and later.
use statglass_proto::RemoteInterest;
use std::time::Duration;

/// Time a heartbeat spends queued before the link counts as backed up. More than the one
/// second a history page may take.
const BACKED_UP: Duration = Duration::from_millis(1500);
const CLEAR: Duration = Duration::from_millis(500);
const MAX_SLOWDOWN: u32 = 16;
/// A host this close is on the local network, or as good as.
const NEARBY: Duration = Duration::from_millis(100);
/// Until the link is known. The buffers of a slow link fill within the first seconds,
/// before any heartbeat can tell, and then take minutes to drain.
const UNKNOWN_LINK: u32 = 8;
const SAMPLE_PERIOD_MS: u32 = 1000;

/// How many times slower than the viewer asked its process rows come.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct ProcessPace(u32);

impl ProcessPace {
    pub(super) fn new() -> Self {
        Self(UNKNOWN_LINK)
    }

    /// Learns from a heartbeat's round trip and the fastest one before it this session.
    /// Returns true when the host has to be told.
    pub(super) fn observe(&mut self, round_trip: Duration, fastest: Option<Duration>) -> bool {
        let queued = round_trip.saturating_sub(fastest.unwrap_or(round_trip));
        let before = self.0;
        if round_trip < NEARBY {
            self.0 = 1;
        } else if fastest.is_none() {
            // One round trip says how far the host is, not how much the link carries.
        } else if queued > BACKED_UP {
            self.0 = (self.0 * 2).min(MAX_SLOWDOWN);
        } else if queued < CLEAR {
            self.0 = (self.0 / 2).max(1);
        }
        self.0 != before
    }

    /// `interest` with its process period slowed down. A period of 0 asks for every
    /// sample, which come once a second.
    pub(super) fn applied(self, mut interest: RemoteInterest) -> RemoteInterest {
        interest.process_period_ms = interest.process_period_ms.map(|period| match self.0 {
            1 => period,
            slowdown => period.max(SAMPLE_PERIOD_MS).saturating_mul(slowdown),
        });
        interest
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn period_after(asked_ms: u32, round_trips_ms: &[u64]) -> Option<u32> {
        let mut pace = ProcessPace::new();
        let mut fastest: Option<Duration> = None;
        for ms in round_trips_ms {
            let round_trip = Duration::from_millis(*ms);
            pace.observe(round_trip, fastest);
            fastest = Some(fastest.map_or(round_trip, |rtt| rtt.min(round_trip)));
        }
        let asked = RemoteInterest {
            process_period_ms: Some(asked_ms),
            ..RemoteInterest::default()
        };
        pace.applied(asked).process_period_ms
    }

    #[test]
    fn a_backed_up_link_slows_process_rows_and_a_clear_one_restores_them() {
        for (case, round_trips, period) in [
            ("nothing heard yet", &[][..], 8000),
            ("a host on the local network", &[4], 1000),
            ("a far host, first heard from", &[250], 8000),
            ("a far host on a clear link", &[250, 260, 400, 700], 1000),
            ("one history page ahead", &[250, 260, 1700], 4000),
            ("backed up for minutes", &[250, 9000, 9000, 9000], 16_000),
            ("draining", &[250, 9000, 1200], 16_000),
            ("clear again", &[250, 9000, 300, 300, 300, 300], 1000),
        ] {
            assert_eq!(period_after(1000, round_trips), Some(period), "{case}");
        }
    }

    /// The Processes page asks for every sample with a period of 0.
    #[test]
    fn a_viewer_that_asks_for_every_sample_is_slowed_down_too() {
        for (case, round_trips, period) in [
            ("nothing heard yet", &[][..], 8000),
            ("backed up for minutes", &[250, 9000, 9000, 9000], 16_000),
            ("a far host on a clear link", &[250, 260, 400, 700], 0),
            ("a host on the local network", &[4], 0),
        ] {
            assert_eq!(period_after(0, round_trips), Some(period), "{case}");
        }
    }

    #[test]
    fn a_viewer_that_wants_no_processes_still_gets_none() {
        let asked = ProcessPace::new().applied(RemoteInterest::default());
        assert_eq!(asked.process_period_ms, None);
    }
}
