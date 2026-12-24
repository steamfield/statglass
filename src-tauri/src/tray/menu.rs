//! The menu every status item opens, and its items that follow the engine.

use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::{AppHandle, Manager, Wry};

use crate::app_menu;
use crate::state::AppState;
use crate::windows;

/// Menu item id for "Open Dashboard".
const OPEN_MENU_ID: &str = "open";
/// Menu item id for "Pause Sampling".
const PAUSE_MENU_ID: &str = "pause";

/// Menu items whose state follows the engine.
struct TrayMenu {
    pause: CheckMenuItem<Wry>,
}

/// Builds the menu and keeps its "Pause Sampling" item for [`show_paused`].
///
/// # Errors
///
/// When macOS refuses the menu or one of its items.
pub(super) fn build(app: &AppHandle, paused: bool) -> tauri::Result<Menu<Wry>> {
    let pause = CheckMenuItem::with_id(
        app,
        PAUSE_MENU_ID,
        "Pause Sampling",
        true,
        paused,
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
    Ok(menu)
}

/// Checks or unchecks "Pause Sampling".
pub(super) fn show_paused(app: &AppHandle, paused: bool) {
    if let Some(menu) = app.try_state::<TrayMenu>()
        && let Err(e) = menu.pause.set_checked(paused)
    {
        tracing::debug!("updating the pause item: {e}");
    }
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
