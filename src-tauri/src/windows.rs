//! The dashboard and onboarding windows (architecture.md, Window and channel lifecycle).
//!
//! - `dashboard`: overlay title bar with the traffic lights inset over the sidebar,
//!   minimum 1024 × 700, size and position remembered by tauri-plugin-window-state.
//!   Closing hides it; after 10 seconds hidden it is destroyed. `open_dashboard(route)`
//!   creates it at `route` (the URL path) or shows it and sends `NavigateRequested`.
//! - `onboarding`: fixed 820 × 566, shown at launch, and when the app is opened again, while
//!   `onboarding.completed` is false.
//!
//! Both report visibility to the live registry on show and hide, and through an occlusion
//! observer for minimize and being covered (D-036, D-049).

use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use serde::Serialize;
use tauri::{
    AppHandle, LogicalPosition, Manager, State, TitleBarStyle, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, Window,
};
use tauri_plugin_window_state::{AppHandleExt, StateFlags};
use tauri_specta::Event;

use crate::dock;
use crate::error::CommandError;
use crate::ipc::NavigateRequested;
use crate::state::AppState;

/// Sent only to the window whose native visibility changed.
#[derive(Clone, Debug, Serialize, specta::Type, Event)]
pub struct WindowVisibilityChanged {
    pub visible: bool,
}

pub fn install_visibility_events(app: &AppHandle) {
    wire_visibility_events(app, &app.state::<AppState>().live);
}

fn wire_visibility_events<R: tauri::Runtime>(app: &AppHandle<R>, live: &crate::live::LiveRegistry) {
    let handle = app.clone();
    live.set_visibility_emitter(move |label, visible| {
        if let Err(error) = (WindowVisibilityChanged { visible }).emit_to(&handle, label) {
            tracing::warn!(label, %error, "sending window visibility");
        }
    });
}

#[cfg(test)]
mod visibility_tests {
    use super::*;
    use crate::live::LiveRegistry;
    use serde_json::{Value, json};
    use tauri::Listener;

    #[test]
    fn only_the_changed_window_receives_a_visibility_event() {
        let app = tauri::test::mock_builder()
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        tauri_specta::Builder::new()
            .events(tauri_specta::collect_events![WindowVisibilityChanged])
            .mount_events(&app);
        let (tx, rx) = std::sync::mpsc::channel();
        for label in ["dashboard", "popover"] {
            let window = WebviewWindowBuilder::new(&app, label, WebviewUrl::default())
                .build()
                .unwrap();
            let tx = tx.clone();
            window
                .as_ref()
                .window()
                .listen(WindowVisibilityChanged::NAME, move |event| {
                    let payload = serde_json::from_str::<Value>(event.payload()).unwrap();
                    tx.send((label, payload)).unwrap();
                });
        }
        let live = LiveRegistry::new();
        wire_visibility_events(app.handle(), &live);
        live.window_visible("dashboard", true);
        live.window_visible("dashboard", true);
        live.window_visible("popover", true);
        live.window_visible("dashboard", false);
        assert_eq!(
            rx.try_iter().collect::<Vec<_>>(),
            [
                ("dashboard", json!({"visible": true})),
                ("popover", json!({"visible": true})),
                ("dashboard", json!({"visible": false})),
            ],
        );
    }
}

#[tauri::command]
#[specta::specta]
pub fn window_visible(window: WebviewWindow, state: State<'_, AppState>) -> bool {
    state.live.is_visible(window.label())
}

pub const DASHBOARD: &str = "dashboard";
pub const ONBOARDING: &str = "onboarding";
const DEFAULT_ROUTE: &str = "/dashboard/overview";
/// A hidden dashboard keeps its webview this long, so a close and quick reopen is instant
/// (D-127). Longer costs 330 to 450 MB of WebContent while nothing is on screen; a cold
/// open measured about 110 ms to the page's live subscription.
const DESTROY_AFTER: Duration = Duration::from_secs(10);
/// Traffic lights inset over the 220 px sidebar.
const TRAFFIC_LIGHTS: LogicalPosition<f64> = LogicalPosition::new(18.0, 22.0);

/// Bumped on every dashboard show and hide; a teardown timer only fires if nothing
/// happened since it started.
#[derive(Default)]
pub struct DashboardLifecycle {
    generation: AtomicU64,
}

fn window_err(e: tauri::Error) -> CommandError {
    CommandError::Window {
        message: e.to_string(),
    }
}

fn set_visible(app: &AppHandle, label: &str, visible: bool) {
    if let Some(state) = app.try_state::<AppState>() {
        state.live.window_visible(label, visible);
        state.docker_streams.window_visible(&state, label, visible);
    }
}

fn bump(app: &AppHandle) -> u64 {
    app.try_state::<DashboardLifecycle>()
        .map_or(0, |l| l.generation.fetch_add(1, Ordering::AcqRel) + 1)
}

#[cfg(target_os = "macos")]
fn observe_occlusion(app: &AppHandle, window: &WebviewWindow) {
    use crate::platform::appkit;
    let Some(ns) = appkit::ns_window(window) else {
        return;
    };
    let label = window.label().to_owned();
    let handle = app.clone();
    appkit::observe_occlusion(&label.clone(), &ns, move |visible| {
        tracing::debug!(label, visible, "window occlusion");
        set_visible(&handle, &label, visible);
    });
}

#[cfg(not(target_os = "macos"))]
fn observe_occlusion(_app: &AppHandle, _window: &WebviewWindow) {}

/// Drops per-window observers when a window is destroyed.
pub fn destroyed(app: &AppHandle, label: &str) {
    dock::window_closed(app, label);
    #[cfg(target_os = "macos")]
    crate::platform::appkit::remove_occlusion_observer(label);
    #[cfg(not(target_os = "macos"))]
    let _ = label;
}

/// `/dashboard/...` only: the dashboard window has no other routes.
fn check_route(route: &str) -> Result<(), CommandError> {
    if route == "/dashboard" || route.starts_with("/dashboard/") {
        Ok(())
    } else {
        Err(CommandError::InvalidArgument {
            message: format!("{route} is not a dashboard route"),
        })
    }
}

/// Setup comes first until it is finished, unless the user closed it and has only the
/// dashboard open: the Dock icon is then that window's, and has to bring it back.
fn setup_first(onboarded: bool, setup_open: bool, dashboard_open: bool) -> bool {
    !onboarded && (setup_open || !dashboard_open)
}

/// What opening the app shows: setup or the dashboard ([`setup_first`]).
pub fn open_main(app: &AppHandle) -> anyhow::Result<()> {
    let onboarded = app
        .try_state::<AppState>()
        .is_none_or(|s| s.settings.settings().onboarding.completed);
    let open = |label| {
        app.try_state::<dock::Dock>()
            .is_some_and(|d| d.is_open(label))
    };
    if setup_first(onboarded, open(ONBOARDING), open(DASHBOARD)) {
        show_onboarding(app)?;
    } else {
        open_dashboard(app, None)?;
    }
    Ok(())
}

/// The app was opened again while running: the Dock icon, Finder, Spotlight or a second
/// launch.
pub fn reopen(app: &AppHandle) {
    if let Err(e) = open_main(app) {
        tracing::warn!("opening the app again: {e:#}");
    }
}

pub fn open_dashboard(app: &AppHandle, route: Option<&str>) -> Result<(), CommandError> {
    let _maintenance = crate::updates::maintenance(app)?;
    if let Some(r) = route {
        check_route(r)?;
    }
    bump(app);
    // Closed here rather than by losing focus, which the popover may take back just after
    // it opened.
    #[cfg(target_os = "macos")]
    if crate::popover::showing(app) {
        crate::popover::hide(app);
    }
    let was_open = app
        .try_state::<dock::Dock>()
        .is_some_and(|d| d.is_open(DASHBOARD));
    dock::window_opened(app, DASHBOARD);
    let shown = show_dashboard(app, route);
    // An open window can be minimized or on another Space, so only one that was closed
    // before counts as still closed when it isn't visible.
    if shown.is_err() && !was_open && !dashboard_visible(app) {
        dock::window_closed(app, DASHBOARD);
        destroy_later(app);
    }
    shown
}

fn dashboard_visible(app: &AppHandle) -> bool {
    app.get_webview_window(DASHBOARD)
        .is_some_and(|w| w.is_visible().unwrap_or(true))
}

fn show_dashboard(app: &AppHandle, route: Option<&str>) -> Result<(), CommandError> {
    if let Some(w) = app.get_webview_window(DASHBOARD) {
        w.unminimize().map_err(window_err)?;
        w.show().map_err(window_err)?;
        w.set_focus().map_err(window_err)?;
        set_visible(app, DASHBOARD, true);
        crate::star_prompt::record_engagement(app);
        if let Some(route) = route {
            let event = NavigateRequested {
                route: route.to_owned(),
            };
            event.emit_to(app, DASHBOARD).map_err(window_err)?;
        }
        return Ok(());
    }
    let path = route.unwrap_or(DEFAULT_ROUTE).trim_start_matches('/');
    let w = WebviewWindowBuilder::new(app, DASHBOARD, WebviewUrl::App(path.into()))
        .title("StatGlass")
        .inner_size(1200.0, 800.0)
        .min_inner_size(1024.0, 700.0)
        .title_bar_style(TitleBarStyle::Overlay)
        .hidden_title(true)
        .traffic_light_position(TRAFFIC_LIGHTS)
        .visible(false)
        .build()
        .map_err(window_err)?;
    // The window-state plugin restored the remembered frame during build.
    observe_occlusion(app, &w);
    w.show().map_err(window_err)?;
    w.set_focus().map_err(window_err)?;
    set_visible(app, DASHBOARD, true);
    crate::star_prompt::record_engagement(app);
    tracing::info!(route = path, "dashboard created");
    Ok(())
}

/// The dashboard's close button: hide, remember the frame, and destroy it after
/// [`DESTROY_AFTER`] unless it is shown again first.
pub fn hide_dashboard(window: &Window) {
    let app = window.app_handle().clone();
    if let Err(e) = app.save_window_state(StateFlags::all()) {
        tracing::warn!("saving the dashboard frame: {e}");
    }
    if let Err(e) = window.hide() {
        tracing::warn!("hiding the dashboard: {e}");
    }
    dock::window_closed(&app, DASHBOARD);
    set_visible(&app, DASHBOARD, false);
    // A scan never runs in the backgrounded app; the report stays until the window goes.
    if let Some(state) = app.try_state::<AppState>() {
        state.listeners.clear();
        state.disk_space.cancel();
    }
    destroy_later(&app);
}

/// Destroys the hidden dashboard after [`DESTROY_AFTER`] unless it is shown again first.
fn destroy_later(app: &AppHandle) {
    let app = app.clone();
    let generation = bump(&app);
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(DESTROY_AFTER).await;
        let current = app
            .try_state::<DashboardLifecycle>()
            .map(|l| l.generation.load(Ordering::Acquire));
        if current != Some(generation) {
            return;
        }
        if let Some(w) = app.get_webview_window(DASHBOARD)
            && !w.is_visible().unwrap_or(true)
        {
            tracing::info!(after = ?DESTROY_AFTER, "destroying the hidden dashboard");
            if let Err(e) = w.destroy() {
                tracing::warn!("destroying the dashboard: {e}");
            }
        }
    });
}

/// Shows the onboarding window: on a first run, and when the app is opened again before
/// setup is finished.
fn show_onboarding(app: &AppHandle) -> anyhow::Result<()> {
    let _maintenance = crate::updates::maintenance(app)?;
    if let Some(w) = app.get_webview_window(ONBOARDING) {
        w.unminimize()?;
        w.show()?;
        w.set_focus()?;
        return Ok(());
    }
    dock::window_opened(app, ONBOARDING);
    let shown = build_onboarding(app);
    if shown.is_err() && app.get_webview_window(ONBOARDING).is_none() {
        dock::window_closed(app, ONBOARDING);
    }
    shown
}

fn build_onboarding(app: &AppHandle) -> anyhow::Result<()> {
    let w = WebviewWindowBuilder::new(app, ONBOARDING, WebviewUrl::App("onboarding".into()))
        .title("Set up StatGlass")
        .inner_size(820.0, 566.0)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .title_bar_style(TitleBarStyle::Overlay)
        .hidden_title(true)
        .center()
        .build()?;
    observe_occlusion(app, &w);
    set_visible(app, ONBOARDING, true);
    w.set_focus()?;
    tracing::info!("onboarding shown");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn opening_the_app_shows_setup_until_only_the_dashboard_is_open() {
        // (onboarded, setup window open, dashboard open)
        assert!(setup_first(false, false, false), "first launch");
        assert!(setup_first(false, true, true), "setup is still open");
        assert!(!setup_first(false, false, true), "setup was closed");
        assert!(!setup_first(true, false, false), "setup is finished");
    }

    #[test]
    fn only_dashboard_routes() {
        assert!(check_route("/dashboard/settings").is_ok());
        assert!(check_route("/dashboard").is_ok());
        assert!(check_route("/popover").is_err());
        assert!(check_route("/dashboardx").is_err());
        assert!(check_route("dashboard/cpu").is_err());
    }
}
