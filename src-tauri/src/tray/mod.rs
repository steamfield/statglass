//! The menu bar items (architecture.md, Tray rendering pipeline; v1-local-monitor.md 4.2).
//!
//! A `statglass-tray` thread follows the local host's bus. On each frame it records the
//! graph history and builds the quantized [`TrayItem`](model::TrayItem)s for the current
//! menu bar settings: the combined item, and one item per module in an own-item mode
//! (D-080). Status items are created and removed so exactly those exist; each has a
//! stable `autosaveName` (its tray id, D-037), so macOS keeps its ⌘-drag position. A
//! settings change applies at once, even while paused.
//!
//! The items are paced together (D-077, D-080): a frame equal to the item's last drawn one
//! is skipped, and the changed items draw at most once per redraw period (2 s, 4 s while
//! backed off), all at the same moment. A changed frame inside the period is held, and a
//! timer draws the held frames if no newer ones arrive by then. Frames whose images keep
//! their size are handed to AppKit directly as template bitmaps, with the accessibility
//! label only if its words changed, one main-thread call per item, into status items
//! whose length is pinned (D-073). A size change
//! goes through tray-icon, which sets image and template flag in one call (D-030) and
//! resizes its click target, and then the new length is pinned. Pausing draws at once.
//! While the display sleeps or the screen is locked it draws nothing.
//!
//! Left click on any item toggles the popover under that item; right click or
//! Control-click opens the menu.

mod clicks;
mod follow;
mod items;
mod menu;
pub mod model;
pub mod render;
mod shell;
mod status_item;

use std::sync::Arc;
use std::time::Instant;

use anyhow::Context;
use tauri::{AppHandle, Listener, Manager};
use tauri_specta::Event;

use self::follow::{TrayLoop, follow};
pub(crate) use self::menu::on_menu_item;
use self::model::ItemKey;
use self::shell::AppShell;
use crate::hosts::HostEntry;
use crate::ipc::SettingsChanged;
use crate::live::LiveFeed;
use crate::state::AppState;

/// The combined item's tray id.
pub const TRAY_ID: &str = ItemKey::Combined.id();

/// Device pixels per point for the tray image: 2 if any display is Retina. A 2x image on
/// a 1x display is downsampled by AppKit; a 1x image on Retina would be blurry.
fn image_scale(app: &AppHandle) -> u32 {
    let max = app
        .available_monitors()
        .map(|ms| ms.iter().map(|m| m.scale_factor()).fold(1.0, f64::max))
        .unwrap_or(2.0);
    if max >= 1.5 { 2 } else { 1 }
}

/// Creates the status items and starts the tray thread. Runs in `setup`, after
/// [`AppState::start`].
pub fn create(app: &AppHandle) -> anyhow::Result<()> {
    let state = app.state::<AppState>();
    let entry = state.host(state.local).context("the local host")?;
    let status = entry.status();

    let menu = menu::build(app, status.paused)?;
    let mut tray = TrayLoop::new(
        AppShell::new(app.clone(), menu),
        entry.record().info.boot_mounts.first().cloned(),
        image_scale(app),
        status,
        Instant::now(),
    );
    tray.start(Instant::now())?;

    // Settings apply at once, not with the next frame: a mode change can add or remove an
    // item, and while paused no frame comes.
    let changed = Arc::new(tokio::sync::Notify::new());
    let notify = Arc::clone(&changed);
    app.listen_any(SettingsChanged::NAME, move |_| notify.notify_one());

    std::thread::Builder::new()
        .name("statglass-tray".into())
        .spawn(move || run(tray, &entry, &changed))
        .context("starting the tray thread")?;
    Ok(())
}

/// The tray thread: follows `entry`'s bus until it closes.
fn run(mut tray: TrayLoop<AppShell>, entry: &HostEntry, changed: &tokio::sync::Notify) {
    // A runtime of its own on this thread, for the held frames' timer next to the bus.
    let rt = match tokio::runtime::Builder::new_current_thread()
        .enable_time()
        .build()
    {
        Ok(rt) => rt,
        Err(e) => {
            tracing::error!("tray thread: no runtime, the menu bar will not update: {e}");
            return;
        }
    };
    rt.block_on(follow(&mut tray, entry.bus().subscribe(), changed));
}
