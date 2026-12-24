//! Clicks on the status items: a left click opens what the item is about, and Control-click
//! the menu. macOS opens the menu on a right click by itself.

use std::time::Instant;

use tauri::tray::{MouseButton, MouseButtonState, TrayIcon, TrayIconEvent};

#[cfg(target_os = "macos")]
use super::model::ItemKey;
#[cfg(target_os = "macos")]
use crate::windows;

/// The Containers item's tray id. A click on it opens the Containers page.
#[cfg(target_os = "macos")]
const CONTAINERS_TRAY_ID: &str = ItemKey::Docker.id();

/// Handles an event of any status item.
pub(super) fn on_tray_event(tray: &TrayIcon, event: TrayIconEvent) {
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
