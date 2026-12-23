//! How many bytes of history to ask for at a time, from how fast earlier pages came.
use std::time::Duration;

/// Every page repeats its series layouts, over 12 KiB on a busy Linux host, so a page much
/// smaller than this carries a row or two and a slow link spends itself on layouts.
const FLOOR_BYTES: u32 = 64 * 1024;
const START_BYTES: u32 = FLOOR_BYTES;
const CAP_BYTES: u32 = 256 * 1024;
/// How long one page should spend on the wire: long enough that a distant link is not
/// mostly waiting, short enough that live frames and recent rows get their turn.
const TARGET_TRANSFER: Duration = Duration::from_secs(1);
/// A page under this share of what was asked is the end of a tier. Its few bytes say more
/// about the host's read and the jitter than about the link.
const SHORT_PAGE_DIVISOR: u32 = 4;

/// The page budget of one session, moved toward one second of transfer per page.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct PageSize(u32);

impl PageSize {
    /// The budget before anything is known about the link.
    pub(super) fn new() -> Self {
        Self(START_BYTES)
    }

    /// The most bytes the next page should hold.
    pub(super) fn bytes(self) -> u32 {
        self.0
    }

    /// Learns from a page of `received_bytes` that arrived `elapsed` after its request.
    /// `min_rtt` is the smallest round trip seen on this link: that part of the wait is
    /// distance, which a smaller page would not shorten. At most doubles or halves.
    pub(super) fn observe(&mut self, received_bytes: usize, elapsed: Duration, min_rtt: Duration) {
        let transfer = elapsed
            .saturating_sub(min_rtt)
            .max(Duration::from_millis(1));
        let received = u32::try_from(received_bytes).unwrap_or(u32::MAX);
        if received < self.0 / SHORT_PAGE_DIVISOR && transfer < TARGET_TRANSFER {
            return;
        }
        let on_target =
            f64::from(received) * TARGET_TRANSFER.as_secs_f64() / transfer.as_secs_f64();
        // The clamp keeps the value inside u32, so the cast cannot truncate it.
        self.0 = on_target
            .clamp(f64::from(self.0 / 2), f64::from(self.0) * 2.0)
            .clamp(f64::from(FLOOR_BYTES), f64::from(CAP_BYTES)) as u32;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const KB: u32 = 1024;

    /// The budget after `pages` full pages over a link of `rtt_ms` and `bytes_per_s`.
    fn settled(rtt_ms: u64, bytes_per_s: f64, pages: usize) -> u32 {
        let rtt = Duration::from_millis(rtt_ms);
        let mut size = PageSize::new();
        for _ in 0..pages {
            let page = size.bytes();
            let transfer = Duration::from_secs_f64(f64::from(page) / bytes_per_s);
            size.observe(page as usize, rtt + transfer, rtt);
        }
        size.bytes()
    }

    #[test]
    fn a_page_starts_at_64_kib() {
        assert_eq!(PageSize::new().bytes(), 64 * KB);
    }

    #[test]
    fn the_budget_settles_at_about_a_second_of_transfer() {
        for (link, rtt_ms, bytes_per_s, settles_in) in [
            ("a fast LAN", 1, 100e6, 256 * KB..=256 * KB),
            ("250 ms and 1 MB/s", 250, 1e6, 128 * KB..=256 * KB),
            ("50 KB/s", 250, 50e3, 64 * KB..=64 * KB),
            ("5 KB/s", 250, 5e3, 64 * KB..=64 * KB),
            // Distance alone must not shrink a page: 900 ms of each wait is round trip.
            (
                "a satellite at 200 KB/s",
                900,
                200e3,
                190 * 1000..=210 * 1000,
            ),
        ] {
            let bytes = settled(rtt_ms, bytes_per_s, 20);
            assert!(settles_in.contains(&bytes), "{link}: {bytes}");
        }
    }

    #[test]
    fn one_page_at_most_doubles_or_halves_the_budget() {
        let mut fast = PageSize::new();
        fast.observe(64 * 1024, Duration::from_millis(1), Duration::ZERO);
        assert_eq!(fast.bytes(), 128 * KB);
        fast.observe(128 * 1024, Duration::from_millis(1), Duration::ZERO);
        assert_eq!(fast.bytes(), 256 * KB);
        fast.observe(256 * 1024, Duration::from_secs(60), Duration::ZERO);
        assert_eq!(fast.bytes(), 128 * KB);
    }

    #[test]
    fn a_reply_quicker_than_the_smallest_round_trip_counts_as_fast() {
        let mut size = PageSize::new();
        size.observe(
            64 * 1024,
            Duration::from_millis(10),
            Duration::from_millis(20),
        );
        assert_eq!(size.bytes(), 128 * KB);
    }

    #[test]
    fn the_short_last_page_of_a_tier_shrinks_the_budget_only_when_it_was_slow() {
        let mut size = PageSize::new();
        size.observe(64 * 1024, Duration::from_millis(1), Duration::ZERO);
        size.observe(200, Duration::from_millis(80), Duration::ZERO);
        assert_eq!(size.bytes(), 128 * KB);
        size.observe(200, Duration::from_secs(2), Duration::ZERO);
        assert_eq!(size.bytes(), 64 * KB);
    }
}
