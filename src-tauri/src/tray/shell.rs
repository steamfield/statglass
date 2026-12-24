//! What the tray loop reads from the app and changes in the menu bar, and the real one
//! over [`AppState`] and tray-icon. The loop's tests put a recording one in its place.

use std::collections::BTreeMap;
use std::sync::Arc;

use anyhow::Context;
use statglass_schema::Settings;
use statglass_schema::docker::{DockerAggregate, DockerStatus};
use tauri::menu::Menu;
use tauri::tray::{TrayIcon, TrayIconBuilder};
use tauri::{AppHandle, Manager, Wry};

use super::model::{ItemKey, ItemState, TrayContent};
use super::status_item::{draw, set_autosave_name};
use super::{TrayMenu, on_tray_event};
use crate::state::AppState;

/// The app as the tray loop sees it.
pub(super) trait Shell {
    fn settings(&self) -> Arc<Settings>;
    /// Docker's status and container counts, `None` before the app state is up.
    fn containers(&self) -> Option<(DockerStatus, DockerAggregate)>;
    /// Checks or unchecks "Pause Sampling" in the tray menu.
    fn show_paused(&self, paused: bool);
    /// Creates the status item for `key`, empty: its first frame draws on arrival.
    ///
    /// # Errors
    ///
    /// When macOS or tray-icon refuses the item, which the caller tries again later.
    fn create(&mut self, key: ItemKey) -> anyhow::Result<()>;
    fn remove(&mut self, key: ItemKey);
    /// Draws `content` into `key`'s status item. False when nothing was drawn, so the item
    /// still shows an older image.
    fn draw(&mut self, key: ItemKey, content: TrayContent) -> bool;
}

/// One status item on screen.
struct Shown {
    tray: TrayIcon,
    state: ItemState,
}

/// The running app: its state, and the status items it has in the menu bar.
pub(super) struct AppShell {
    app: AppHandle,
    menu: Menu<Wry>,
    shown: BTreeMap<ItemKey, Shown>,
}

impl AppShell {
    /// A shell with no status items yet. Each one it creates opens `menu`.
    pub fn new(app: AppHandle, menu: Menu<Wry>) -> Self {
        Self {
            app,
            menu,
            shown: BTreeMap::new(),
        }
    }
}

impl Shell for AppShell {
    fn settings(&self) -> Arc<Settings> {
        self.app
            .try_state::<AppState>()
            .map(|s| s.settings.settings())
            .unwrap_or_default()
    }

    fn containers(&self) -> Option<(DockerStatus, DockerAggregate)> {
        self.app
            .try_state::<AppState>()
            .map(|state| state.docker.glance())
    }

    fn show_paused(&self, paused: bool) {
        if let Some(menu) = self.app.try_state::<TrayMenu>()
            && let Err(e) = menu.pause.set_checked(paused)
        {
            tracing::debug!("updating the pause item: {e}");
        }
    }

    fn create(&mut self, key: ItemKey) -> anyhow::Result<()> {
        let tray = TrayIconBuilder::with_id(key.id())
            .icon_as_template(true)
            .menu(&self.menu)
            .show_menu_on_left_click(false)
            .on_tray_icon_event(on_tray_event)
            .build(&self.app)
            .with_context(|| format!("creating the {} status item", key.id()))?;
        set_autosave_name(&tray, key.id());
        tracing::debug!(id = key.id(), "status item created");
        let state = ItemState::default();
        self.shown.insert(key, Shown { tray, state });
        Ok(())
    }

    /// Removes the status item on the main thread, where AppKit wants it removed and
    /// where tray-icon's handle may be dropped.
    fn remove(&mut self, key: ItemKey) {
        let Some(shown) = self.shown.remove(&key) else {
            return;
        };
        let app = self.app.clone();
        let res = self.app.run_on_main_thread(move || {
            drop(app.remove_tray_by_id(key.id()));
            drop(shown);
        });
        match res {
            Ok(()) => tracing::debug!(id = key.id(), "status item removed"),
            Err(e) => tracing::warn!(id = key.id(), "removing a status item: {e}"),
        }
    }

    fn draw(&mut self, key: ItemKey, content: TrayContent) -> bool {
        self.shown
            .get_mut(&key)
            .is_some_and(|shown| draw(&shown.tray, &mut shown.state, content))
    }
}
