//! The status items on screen: which exist, when each is drawn, and when one that could
//! not be created is tried again.

use std::collections::BTreeSet;
use std::time::{Duration, Instant};

use super::model::{ItemKey, Pacer, Retries, TrayItem, item_change};
use super::shell::Shell;

/// The status items on screen, paced together.
#[derive(Default)]
pub(super) struct Items {
    on_screen: BTreeSet<ItemKey>,
    pacer: Pacer,
    /// Items that could not be created, and when each is tried again.
    retries: Retries,
}

impl Items {
    /// Makes the status items on screen exactly `wanted`, and offers their content.
    pub fn show(
        &mut self,
        shell: &mut impl Shell,
        wanted: Vec<TrayItem>,
        now: Instant,
        period: Duration,
        urgent: bool,
    ) {
        let waiting = self.retries.waiting(&wanted, now);
        let change = item_change(&self.on_screen, &wanted, &waiting);
        for key in change.remove {
            self.on_screen.remove(&key);
            self.pacer.remove(key);
            shell.remove(key);
        }
        for key in change.create {
            self.create(shell, key, now);
        }
        let wanted = wanted
            .into_iter()
            .filter(|w| self.on_screen.contains(&w.key))
            .collect();
        let due = self.pacer.offer(wanted, now, period, urgent);
        self.draw(shell, due);
    }

    fn create(&mut self, shell: &mut impl Shell, key: ItemKey, now: Instant) {
        match shell.create(key) {
            Ok(()) => {
                self.retries.created(key);
                self.on_screen.insert(key);
            }
            // Logged once per streak; tried again after `RETRY_AFTER`.
            Err(e) => {
                if self.retries.failed(key, now) {
                    tracing::warn!("{e:#}; trying again every 30 s");
                } else {
                    tracing::debug!("{e:#}");
                }
            }
        }
    }

    /// Draws the items the [`Pacer`] found due, each with its own main-thread call. An
    /// item that was not drawn has the [`Pacer`] forget its frame, so the next one
    /// redraws instead of being skipped as already shown.
    fn draw(&mut self, shell: &mut impl Shell, due: Vec<TrayItem>) {
        for item in due {
            if !shell.draw(item.key, item.content) {
                self.pacer.forget_last(item.key);
            }
        }
    }

    /// Draws the held frames once their deadline has passed.
    pub fn draw_held(&mut self, shell: &mut impl Shell, now: Instant, period: Duration) {
        let due = self.pacer.due(now, period);
        self.draw(shell, due);
    }

    /// Drops the held frames: the display went idle.
    pub fn drop_held(&mut self) {
        self.pacer.drop_pending();
    }

    /// Tries the items that could not be created again with the next build (the
    /// settings changed, or the display woke).
    pub fn retry_now(&mut self, now: Instant) {
        self.retries.retry_now(now);
    }

    /// Whether an item that could not be created is due to be tried again.
    pub fn retry_due(&self, now: Instant) -> bool {
        self.retries.deadline().is_some_and(|at| at <= now)
    }

    /// When the held frames draw, or, while the display is awake, an item that could
    /// not be created is tried again.
    pub fn deadline(&self, period: Duration, display_idle: bool) -> Option<Instant> {
        let retry = if display_idle {
            None
        } else {
            self.retries.deadline()
        };
        [self.pacer.deadline(period), retry]
            .into_iter()
            .flatten()
            .min()
    }

    /// How many status items are on screen.
    pub fn len(&self) -> usize {
        self.on_screen.len()
    }

    pub fn is_empty(&self) -> bool {
        self.on_screen.is_empty()
    }

    /// The frame counts over every item, for the debug log.
    pub fn pacer(&self) -> &Pacer {
        &self.pacer
    }
}
