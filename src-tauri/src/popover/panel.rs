//! The AppKit side of the popover: a tauri-nspanel `NSPanel` (D-033) with the Popover
//! material behind a transparent webview (D-034).

use std::time::Instant;

use anyhow::Context;
use tauri::{AppHandle, Manager, Webview, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tauri_nspanel::{CollectionBehavior, ManagerExt, PanelLevel, StyleMask, WebviewWindowExt};
use window_vibrancy::{NSVisualEffectMaterial, NSVisualEffectState};

use super::anchor::{self, Anchor};
use super::{Click, LABEL, Popover, ROUTE, place_content};
use crate::platform::{self, appkit};
use crate::state::AppState;

mod panels {
    // `tauri_panel!` injects `use` items, so it gets a module of its own (D-033).
    use tauri_nspanel::tauri_panel;
    tauri_panel! {
        panel!(PopoverPanel {
            config: {
                can_become_key_window: true,
                can_become_main_window: false,
                is_floating_panel: true
            }
        })
    }
}

/// Corner radius of the material, matching the page's 12 px panel radius.
const RADIUS: f64 = 12.0;

fn apply_material(win: &WebviewWindow, reduce_transparency: bool) {
    // Reduce Transparency removes the material; the page switches to its opaque tokens
    // from `data-reduce-transparency` (design-system.md, Vibrant surfaces).
    let res = if reduce_transparency {
        window_vibrancy::clear_vibrancy(win).map(|_| ())
    } else {
        window_vibrancy::apply_vibrancy(
            win,
            NSVisualEffectMaterial::Popover,
            Some(NSVisualEffectState::Active),
            Some(RADIUS),
        )
    };
    if let Err(e) = res {
        tracing::warn!(reduce_transparency, "popover material: {e}");
    }
}

fn set_visible(app: &AppHandle, visible: bool) {
    if let Some(state) = app.try_state::<AppState>() {
        state.live.window_visible(LABEL, visible);
        state.docker_streams.window_visible(&state, LABEL, visible);
    }
}

/// Creates the panel hidden during setup, so the first open only has to show it.
/// Remote setup and background launches defer creation to the first tray click;
/// `toggle` also uses this as a fallback whenever the panel is missing.
pub fn create(app: &AppHandle) -> anyhow::Result<()> {
    if app.get_webview_window(LABEL).is_some() {
        return Ok(());
    }
    app.manage(Popover::default());
    // Hidden from the start: no frames until the first show (D-049).
    set_visible(app, false);
    let builder = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App(ROUTE.into()));
    // Accelerated drawing off: about 250 MB less in the WebKit GPU process while the
    // popover is open (platform/webkit.rs).
    #[cfg(not(feature = "appstore"))]
    let builder = platform::webkit::configure(builder);
    let win = builder
        .title("StatGlass")
        .inner_size(super::WIDTH_PT, super::HEIGHT_PT)
        .decorations(false)
        .resizable(false)
        .visible(false)
        .focused(false)
        .skip_taskbar(true)
        .transparent(true)
        .build()
        .context("creating the popover window")?;
    apply_material(&win, platform::reduce_transparency());

    let panel = win
        .to_panel::<panels::PopoverPanel>()
        .context("converting the popover to a panel")?;
    panel.set_level(PanelLevel::Status.value());
    if let Err(e) = panel.set_style_mask(StyleMask::empty().nonactivating_panel().into()) {
        tracing::warn!("popover style mask: {e}");
    }
    panel.set_collection_behavior(
        CollectionBehavior::new()
            .can_join_all_spaces()
            .full_screen_auxiliary()
            .stationary()
            .value(),
    );
    panel.set_has_shadow(true);

    let ns = panel.as_panel();
    let handle = app.clone();
    appkit::observe_occlusion(LABEL, ns, move |visible| {
        tracing::debug!(visible, "popover occlusion");
        set_visible(&handle, visible);
    });
    let handle = app.clone();
    appkit::on_escape_in(ns, move || hide(&handle));

    let handle = app.clone();
    platform::observe_reduce_transparency(move |reduce| {
        if let Some(w) = handle.get_webview_window(LABEL) {
            apply_material(&w, reduce);
        }
    });
    tracing::info!("popover panel created");
    Ok(())
}

/// Where the status item `tray_id`'s own window is.
fn item_anchor(app: &AppHandle, tray_id: &str) -> Option<Anchor> {
    app.tray_by_id(tray_id)?
        .with_inner_tray_icon(|t| {
            t.ns_status_item()
                .and_then(|item| appkit::status_item_anchor(&item))
        })
        .ok()
        .flatten()
}

/// Whether the panel is on screen.
pub fn showing(app: &AppHandle) -> bool {
    app.get_webview_panel(LABEL).is_ok_and(|p| p.is_visible())
}

/// Left click on the status item `tray_id` (there is one per own-item module, D-080).
/// Shows the panel under it on the clicked display, or hides it if it is showing. Every
/// click is logged with what came of it: a click that opens nothing is otherwise
/// indistinguishable from one macOS never delivered.
pub fn toggle(app: &AppHandle, click: Click, tray_id: &str) {
    let outcome = toggle_panel(app, click, tray_id);
    tracing::info!(tray_id, pointer = ?click.pointer, outcome, "menu bar click");
}

fn toggle_panel(app: &AppHandle, click: Click, tray_id: &str) -> &'static str {
    let Ok(_maintenance) = crate::updates::maintenance(app) else {
        return "ignored: an update is installing";
    };
    if app.get_webview_window(LABEL).is_none()
        && let Err(e) = create(app)
    {
        tracing::warn!("creating popover: {e}");
        return "failed: no popover";
    }
    let (Ok(panel), Some(state)) = (app.get_webview_panel(LABEL), app.try_state::<Popover>())
    else {
        return "failed: no popover";
    };
    if panel.is_visible() {
        hide(app);
        return "closed";
    }
    if state.recently_hidden(click.at) {
        // This click is what took the focus and hid the panel.
        return "closed by losing focus";
    }
    let Some(content_height) = state.opening_height(click, tray_id) else {
        return "waiting for the page";
    };
    let item = item_anchor(app, tray_id);
    let anchor = anchor::for_click(item, click.pointer, &appkit::displays());
    if let Some(a) = anchor {
        appkit::set_frame(
            panel.as_panel(),
            place_content(a.item, a.screen, content_height),
        );
    } else {
        tracing::warn!("status item frame unavailable; showing the popover where it was");
    }
    panel.show_and_make_key();
    state.shown(anchor, Instant::now(), appkit::mouse_presses());
    set_visible(app, true);
    crate::star_prompt::record_engagement(app);
    probe_paint(app, &state, click.at);
    if anchor == item {
        "opened under the item"
    } else {
        "opened on another display"
    }
}

/// Has the page report its first paint for this open.
fn probe_paint(app: &AppHandle, state: &Popover, clicked: Instant) {
    let token = state.start_open(clicked);
    if let Some(w) = app.get_webview_window(LABEL) {
        // The second animation frame runs after the first frame painted with the panel on
        // screen. The page needs no code of its own for this.
        let js = format!(
            "requestAnimationFrame(()=>requestAnimationFrame(()=>window.__TAURI_INTERNALS__\
             ?.invoke('report_popover_paint',{{token:{token}}})))"
        );
        if let Err(e) = w.eval(&js) {
            tracing::debug!("popover paint probe: {e}");
        }
    }
}

/// The panel's window lost key status: an outside click or another app activating closes it
/// (D-033). Right after opening it takes key back instead ([`super::SETTLE`]). The event can
/// arrive after the panel was closed or became key again; then there is nothing to do.
pub fn focus_lost(app: &AppHandle) {
    let Ok(panel) = app.get_webview_panel(LABEL) else {
        return;
    };
    if panel.is_visible() {
        if panel.as_panel().isKeyWindow() {
            return;
        }
        let settling = app
            .try_state::<Popover>()
            .is_some_and(|p| p.takes_key_back(Instant::now(), appkit::mouse_presses()));
        if settling {
            panel.make_key_window();
            // Without key status no later loss would be reported, so nothing would close it.
            if panel.as_panel().isKeyWindow() {
                tracing::info!("popover lost focus while opening and took it back");
                return;
            }
            tracing::info!("popover closed: it lost focus while opening and was refused it");
        } else {
            tracing::info!("popover closed: it lost focus");
        }
    }
    hide(app);
}

/// Hides the panel (outside click, Esc, second tray click) and stops its live channel.
pub fn hide(app: &AppHandle) {
    if let Ok(panel) = app.get_webview_panel(LABEL)
        && panel.is_visible()
    {
        panel.hide();
    }
    set_visible(app, false);
    let reload = app
        .try_state::<Popover>()
        .is_some_and(|p| p.hidden(Instant::now()));
    if reload && let Some(w) = app.get_webview_window(LABEL) {
        if let Some(state) = app.try_state::<Popover>() {
            state.invalidate_content();
        }
        tracing::info!("reloading the popover after its WebContent process ended");
        if let Err(e) = w.reload() {
            tracing::warn!("reloading the popover: {e}");
        }
    }
}

/// A webview's WebContent process died (D-035). A showing popover reloads on its next
/// hide, so the user is not looking at a reload; everything else reloads now.
pub fn web_content_terminated(webview: &Webview) {
    let label = webview.label();
    let app = webview.app_handle();
    let showing = label == LABEL && app.get_webview_panel(LABEL).is_ok_and(|p| p.is_visible());
    tracing::warn!(label, showing, "WebContent process terminated");
    if label == LABEL
        && let Some(state) = app.try_state::<Popover>()
    {
        state.invalidate_content();
    }
    if showing {
        if let Some(p) = app.try_state::<Popover>() {
            p.set_reload_on_hide();
        }
    } else if let Err(e) = webview.reload() {
        tracing::warn!(label, "reloading after WebContent termination: {e}");
    }
}

/// Intrinsic content reports are bounded, deduplicated and applied on the main thread.
/// Hidden reports update the next opening size without moving the hidden panel.
pub fn report_content_height(app: &AppHandle, height: f64) {
    if !height.is_finite() || !(1.0..=100_000.0).contains(&height) {
        return;
    }
    let Some(state) = app.try_state::<Popover>() else {
        return;
    };
    let height = height.ceil().min(super::HEIGHT_PT);
    let (tray, pending, changed, shown_at) = {
        let mut inner = state.lock();
        let changed = inner.content_height != Some(height);
        inner.content_height = Some(height);
        let pending = inner.pending_open.take();
        (inner.tray_id.clone(), pending, changed, inner.anchor)
    };
    let Some(tray) = tray else {
        return;
    };
    if let Some(click) = pending {
        toggle(app, click, &tray);
        return;
    }
    if changed
        && let Ok(panel) = app.get_webview_panel(LABEL)
        && panel.is_visible()
        && let Some(a) = current_anchor(app, &tray, shown_at)
    {
        appkit::set_frame(panel.as_panel(), place_content(a.item, a.screen, height));
    }
}

/// The anchor the panel was shown at, or the item's own once that display is gone.
fn current_anchor(app: &AppHandle, tray_id: &str, shown_at: Option<Anchor>) -> Option<Anchor> {
    shown_at
        .and_then(|a| super::anchor::for_resize(a, &appkit::displays()))
        .or_else(|| item_anchor(app, tray_id))
}
