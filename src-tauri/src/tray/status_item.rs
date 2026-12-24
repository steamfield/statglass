//! One status item in AppKit: its autosave name, image, length and accessibility label.

use tauri::image::Image;
use tauri::tray::TrayIcon;

use super::model::{ItemState, TrayContent};
use super::render;

#[cfg(target_os = "macos")]
fn set_label(tray: &TrayIcon, label: String) {
    let res = tray.with_inner_tray_icon(move |t| {
        if let Some(item) = t.ns_status_item() {
            crate::platform::appkit::set_status_item_label(&item, &label);
        }
    });
    if let Err(e) = res {
        tracing::debug!("setting the tray accessibility label: {e}");
    }
}

#[cfg(not(target_os = "macos"))]
fn set_label(tray: &TrayIcon, label: String) {
    let _ = tray.set_tooltip(Some(label));
}

/// Gives the status item its `autosaveName`, so macOS restores its ⌘-drag position.
#[cfg(target_os = "macos")]
pub(super) fn set_autosave_name(tray: &TrayIcon, name: &'static str) {
    let res = tray.with_inner_tray_icon(move |t| {
        if let Some(item) = t.ns_status_item() {
            crate::platform::appkit::set_status_item_autosave_name(&item, name);
        }
    });
    if let Err(e) = res {
        tracing::warn!(name, "setting the status item's autosave name: {e}");
    }
}

#[cfg(not(target_os = "macos"))]
pub(super) fn set_autosave_name(_tray: &TrayIcon, _name: &'static str) {}

/// Swaps the status item's image for `r` at the same size, and sets `label` if given,
/// in one main-thread call. False if nothing was set.
#[cfg(target_os = "macos")]
fn swap_image(tray: &TrayIcon, r: render::Rendered, label: Option<String>) -> bool {
    let res = tray.with_inner_tray_icon(move |t| {
        let Some(item) = t.ns_status_item() else {
            return false;
        };
        // tray-icon's sizing: 18 pt tall, width scaled to match.
        let h = f64::from(render::HEIGHT_PT);
        let w = f64::from(r.width) * h / f64::from(r.height.max(1));
        let set = crate::platform::appkit::set_status_item_image(
            &item,
            &r.rgba,
            r.width,
            r.height,
            (w, h),
        );
        if set && let Some(label) = label {
            crate::platform::appkit::set_status_item_label(&item, &label);
        }
        set
    });
    match res {
        Ok(set) => set,
        Err(e) => {
            tracing::warn!("setting the tray image: {e}");
            false
        }
    }
}

/// Pins the status item's length to its current width, or releases it before a resize.
#[cfg(target_os = "macos")]
fn pin_length(tray: &TrayIcon, pin: bool) {
    let res = tray.with_inner_tray_icon(move |t| {
        t.ns_status_item()
            .and_then(|item| crate::platform::appkit::pin_status_item_length(&item, pin))
    });
    match res {
        Ok(width) => tracing::debug!(pin, ?width, "tray length"),
        Err(e) => tracing::debug!("pinning the tray length: {e}"),
    }
}

#[cfg(not(target_os = "macos"))]
fn pin_length(_tray: &TrayIcon, _pin: bool) {}

#[cfg(not(target_os = "macos"))]
fn swap_image(_tray: &TrayIcon, _r: render::Rendered, _label: Option<String>) -> bool {
    false
}

fn render_item(content: &TrayContent) -> Option<render::Rendered> {
    render::render(&content.frame)
        .inspect_err(|e| tracing::warn!("rendering the tray icon: {e}"))
        .ok()
}

/// Draws `content` into one status item. Most frames keep the image's size and only
/// swap the image into a status item whose length is pinned, in one main-thread call of
/// its own: several items due together still get one call each, so the main thread is
/// never held for all their `setImage:` calls at once. A size change, or a failed swap,
/// takes [`draw_resized`]. Returns false when nothing was drawn.
pub(super) fn draw(tray: &TrayIcon, item: &mut ItemState, content: TrayContent) -> bool {
    let Some(r) = render_item(&content) else {
        return false;
    };
    let changes = item.changes(r.width, r.height, &content.accessibility);
    if !changes.resize && swap_image(tray, r, changes.label) {
        tracing::trace!(label = %content.accessibility, "tray image swapped");
        return true;
    }
    draw_resized(tray, item, content)
}

/// Draws `content` through tray-icon, which resizes the status item and its click
/// target, then pins the new length. For a size change, or a failed swap. Returns false
/// when nothing was drawn (render or `set_icon` failed).
fn draw_resized(tray: &TrayIcon, item: &mut ItemState, content: TrayContent) -> bool {
    let Some(r) = render_item(&content) else {
        return false;
    };
    item.forget();
    pin_length(tray, false);
    let (w, h) = (r.width, r.height);
    if let Err(e) = tray.set_icon_with_as_template(Some(Image::new_owned(r.rgba, w, h)), true) {
        tracing::warn!("setting the tray icon: {e}");
        return false;
    }
    pin_length(tray, true);
    item.changes(w, h, &content.accessibility);
    tracing::trace!(label = %content.accessibility, "tray drawn");
    set_label(tray, content.accessibility);
    true
}
