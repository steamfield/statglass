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

mod follow;
mod items;
pub mod model;
pub mod render;
mod shell;
mod status_item;

use std::sync::Arc;
use std::time::Instant;

use anyhow::Context;
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIcon, TrayIconEvent};
use tauri::{AppHandle, Listener, Manager, Wry};
use tauri_specta::Event;

use self::follow::{TrayLoop, follow};
use self::model::ItemKey;
use self::shell::AppShell;
use crate::app_menu;
use crate::hosts::HostEntry;
use crate::ipc::SettingsChanged;
use crate::live::LiveFeed;
use crate::state::AppState;
use crate::windows;

/// The combined item's tray id.
pub const TRAY_ID: &str = ItemKey::Combined.id();
/// The Containers item's tray id. A click on it opens the Containers page.
#[cfg(target_os = "macos")]
const CONTAINERS_TRAY_ID: &str = ItemKey::Docker.id();
/// Menu item id for "Open Dashboard" in the tray right-click menu.
const OPEN_MENU_ID: &str = "open";
/// Menu item id for "Pause Sampling" in the tray right-click menu.
const PAUSE_MENU_ID: &str = "pause";

/// Menu items whose state follows the engine.
pub struct TrayMenu {
    pause: CheckMenuItem<Wry>,
}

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

    let pause = CheckMenuItem::with_id(
        app,
        PAUSE_MENU_ID,
        "Pause Sampling",
        true,
        status.paused,
        None::<&str>,
    )?;
    let menu = Menu::with_items(
        app,
        &[
            &MenuItem::with_id(app, OPEN_MENU_ID, "Open Dashboard", true, None::<&str>)?,
            &app_menu::settings_item(app)?,
            &pause,
            &app_menu::tray_feedback_item(app)?,
            &PredefinedMenuItem::separator(app)?,
            &app_menu::quit_item(app)?,
        ],
    )?;
    app.manage(TrayMenu { pause });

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

/// Handles the tray-only menu items. `app_menu` owns the app's one menu listener and
/// passes on ids it doesn't handle.
pub(crate) fn on_menu_item(app: &AppHandle, id: &str) {
    match id {
        OPEN_MENU_ID => {
            if let Err(e) = windows::open_dashboard(app, None) {
                tracing::warn!("opening the dashboard from the menu: {e}");
            }
        }
        PAUSE_MENU_ID => {
            // The check item has already toggled itself.
            let paused = app
                .try_state::<TrayMenu>()
                .and_then(|m| m.pause.is_checked().ok())
                .unwrap_or(false);
            if let Some(state) = app.try_state::<AppState>()
                && let Err(e) = state.set_paused(state.local, paused)
            {
                tracing::warn!("pausing from the tray: {e}");
            }
        }
        _ => {}
    }
}

fn on_tray_event(tray: &TrayIcon, event: TrayIconEvent) {
    if let TrayIconEvent::Click {
        button: MouseButton::Left,
        button_state: MouseButtonState::Down,
        ..
    } = event
    {
        let clicked = Instant::now();
        left_click(tray, clicked);
    }
}

#[cfg(target_os = "macos")]
fn left_click(tray: &TrayIcon, clicked: Instant) {
    if crate::platform::appkit::control_key_down() {
        // Control-click is a right click on macOS; tray-icon only knows the button.
        if let Err(e) = tray.with_inner_tray_icon(|t| t.show_menu()) {
            tracing::warn!("showing the tray menu: {e}");
        }
        return;
    }
    if tray.id().as_ref() == CONTAINERS_TRAY_ID {
        if let Err(error) =
            windows::open_dashboard(tray.app_handle(), Some("/dashboard/containers"))
        {
            tracing::warn!(%error, "opening Containers from the tray");
        }
        return;
    }
    crate::popover::toggle(tray.app_handle(), clicked, tray.id().as_ref());
}

#[cfg(not(target_os = "macos"))]
fn left_click(_tray: &TrayIcon, _clicked: Instant) {}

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
