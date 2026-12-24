//! The tray thread's loop: keeps the menu bar items in step with the local host's bus,
//! the settings and the display. [`TrayLoop`] has one method per event; [`follow`] waits
//! for the events and hands them over.

use std::time::{Duration, Instant};

use statglass_engine::{BusMsg, EngineStatus, LiveFrame, Subscriber};
use statglass_schema::Settings;
use tokio::sync::Notify;

use super::items::Items;
use super::model::{self, Pacer, Readings, TrayHistory, TraySeries};
use super::shell::Shell;

/// How often the debug log reports the pacing counters.
const COUNTER_LOG_EVERY: Duration = Duration::from_secs(60);

/// Hands `tray` every bus message, settings change and timer until the bus closes.
pub(super) async fn follow<S: Shell>(
    tray: &mut TrayLoop<S>,
    mut bus: Subscriber,
    settings_changed: &Notify,
) {
    loop {
        tokio::select! {
            msg = bus.recv() => match msg {
                Some(msg) => tray.on_message(msg, Instant::now()),
                None => break,
            },
            () = settings_changed.notified() => tray.on_settings_changed(Instant::now()),
            () = until(tray.deadline()) => tray.on_timer(Instant::now()),
        }
    }
    tracing::info!("tray thread stopped: the bus closed");
}

/// Sleeps until `deadline`, or forever when there is none.
async fn until(deadline: Option<Instant>) {
    match deadline {
        Some(d) => tokio::time::sleep_until(d.into()).await,
        None => std::future::pending().await,
    }
}

/// What the menu bar items are built from, and the items themselves.
pub(super) struct TrayLoop<S> {
    shell: S,
    items: Items,
    /// The Disk readout's volume; host facts do not change while the app runs.
    boot_mount: Option<String>,
    /// Device pixels per point of the images.
    scale: u32,
    status: EngineStatus,
    series: TraySeries,
    readings: Readings,
    history: TrayHistory,
    counter_log: CounterLog,
}

impl<S: Shell> TrayLoop<S> {
    /// A loop with no status items yet; [`TrayLoop::start`] creates the first ones.
    pub fn new(
        shell: S,
        boot_mount: Option<String>,
        scale: u32,
        status: EngineStatus,
        now: Instant,
    ) -> Self {
        Self {
            shell,
            items: Items::default(),
            boot_mount,
            scale,
            status,
            series: TraySeries::default(),
            readings: Readings::default(),
            history: TrayHistory::default(),
            counter_log: CounterLog::new(now),
        }
    }

    /// Creates the status items the settings ask for, before any reading has arrived.
    ///
    /// # Errors
    ///
    /// When the menu bar is on and no status item could be created.
    pub fn start(&mut self, now: Instant) -> anyhow::Result<()> {
        let settings = self.shell.settings();
        self.redraw(&settings, now, true);
        if self.items.is_empty() && settings.general.show_menu_bar {
            anyhow::bail!("no status item could be created");
        }
        Ok(())
    }

    /// When [`TrayLoop::on_timer`] is next due, if at all.
    pub fn deadline(&self) -> Option<Instant> {
        self.items.deadline(self.period(), self.status.display_idle)
    }

    pub fn on_message(&mut self, msg: BusMsg, now: Instant) {
        match msg {
            BusMsg::Frame(frame) => self.on_frame(&frame, now),
            BusMsg::Status(status) => self.on_status(status, now),
            _ => {}
        }
        self.counter_log.report_if_due(&self.items, now);
    }

    /// Records the frame's readings and offers the items built from them. While the
    /// display is idle or the menu bar is off, a frame only counts as idle.
    fn on_frame(&mut self, frame: &LiveFrame, now: Instant) {
        let drawing = (!self.status.display_idle)
            .then(|| self.shell.settings())
            .filter(|settings| settings.general.show_menu_bar);
        let Some(settings) = drawing else {
            self.counter_log.idle_frames += 1;
            return;
        };
        if self.series.layout_no != Some(frame.layout.layout_no) {
            self.series = TraySeries::resolve(&frame.layout, self.boot_mount.as_deref());
        }
        self.readings = self.series.readings(&frame.held);
        self.history.record(&self.readings);
        self.redraw(&settings, now, false);
    }

    fn on_status(&mut self, status: EngineStatus, now: Instant) {
        let before = std::mem::replace(&mut self.status, status);
        if before.interval_ms != self.status.interval_ms {
            tracing::debug!(
                interval_ms = self.status.interval_ms,
                on_battery = self.status.on_battery,
                "tray cadence"
            );
        }
        if before.display_idle != self.status.display_idle {
            self.on_display_change(now);
        }
        if before.paused != self.status.paused {
            self.on_pause_change(now);
        }
    }

    /// The display went idle, so nothing is drawn until it wakes, or it woke.
    fn on_display_change(&mut self, now: Instant) {
        let display_idle = self.status.display_idle;
        tracing::debug!(
            display_idle,
            "tray redraw {}",
            if display_idle { "stopped" } else { "resumed" }
        );
        if display_idle {
            self.items.drop_held();
            // The next sample is not next to the last one in time.
            self.history.clear();
        } else {
            self.items.retry_now(now);
        }
    }

    fn on_pause_change(&mut self, now: Instant) {
        self.shell.show_paused(self.status.paused);
        if self.status.paused {
            self.history.clear();
        }
        // No frames arrive while paused: draw the paused state now.
        if !self.status.display_idle {
            let settings = self.shell.settings();
            self.redraw(&settings, now, true);
        }
    }

    /// Applies a settings change at once rather than with the next frame: it can add or
    /// remove an item, and while paused no frame comes.
    pub fn on_settings_changed(&mut self, now: Instant) {
        self.items.retry_now(now);
        if !self.status.display_idle {
            let settings = self.shell.settings();
            self.redraw(&settings, now, false);
        }
    }

    /// Draws the held frames whose deadline has passed, and tries an item that could not
    /// be created again.
    pub fn on_timer(&mut self, now: Instant) {
        let period = self.period();
        self.items.draw_held(&mut self.shell, now, period);
        if self.items.retry_due(now) && !self.status.display_idle {
            let settings = self.shell.settings();
            self.redraw(&settings, now, false);
        }
    }

    /// Builds every item from the newest readings and offers them; `urgent` ones draw
    /// without waiting for the redraw period.
    fn redraw(&mut self, settings: &Settings, now: Instant, urgent: bool) {
        let mut wanted = model::build(
            &self.readings,
            &self.history,
            settings,
            self.status.paused,
            self.scale,
        );
        // The same pacer owns the Containers item; no extra Docker timer or collector.
        if settings.docker.enabled
            && settings.docker.show_tray_count
            && let Some((status, aggregate)) = self.shell.containers()
        {
            wanted.push(model::docker_item(&status, &aggregate, self.scale));
        }
        let period = self.period();
        self.items
            .show(&mut self.shell, wanted, now, period, urgent);
    }

    fn period(&self) -> Duration {
        Pacer::for_status(&self.status)
    }
}

/// Reports what the pacing did with the frames, now and then, in the debug log.
struct CounterLog {
    every: Duration,
    last: Instant,
    /// Frames that arrived while the display was idle or the menu bar was off.
    idle_frames: u64,
}

impl CounterLog {
    fn new(now: Instant) -> Self {
        Self {
            every: crate::bench::tray_counters_every().unwrap_or(COUNTER_LOG_EVERY),
            last: now,
            idle_frames: 0,
        }
    }

    fn report_if_due(&mut self, items: &Items, now: Instant) {
        if now.saturating_duration_since(self.last) < self.every {
            return;
        }
        self.last = now;
        let pacer = items.pacer();
        tracing::debug!(
            items = items.len(),
            drawn = pacer.drawn,
            skipped = pacer.skipped,
            held = pacer.held,
            idle = self.idle_frames,
            "tray frames"
        );
    }
}

#[cfg(test)]
mod tests;
