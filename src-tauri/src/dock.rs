//! Whether StatGlass has a Dock icon and a ⌘-Tab entry (the activation policy).
//!
//! It has them while the dashboard or onboarding window is open, so a window behind others
//! can be found again, and always when "Show in Dock" is on. With only the menu bar item
//! showing it has neither. A minimized window or one on another Space still counts as open;
//! AppKit's `isVisible` says otherwise, so the open windows are tracked here.
//!
//! The icon appears at once and leaves [`LEAVE_AFTER`] after the last window closes:
//! changing the policy back and forth quickly can leave a stale icon in the Dock.

use std::collections::BTreeSet;
use std::sync::Mutex;
use std::time::Duration;

use statglass_schema::lock::LockExt;
use tauri::{AppHandle, Manager};

const LEAVE_AFTER: Duration = Duration::from_secs(1);

/// The Dock state managed by Tauri, from before the settings load until the app exits.
#[derive(Debug, Default)]
pub struct Dock {
    inner: Mutex<Inner>,
}

#[derive(Debug, Default)]
struct Inner {
    /// "Show in Dock".
    always: bool,
    /// This launch opens a window, which does not exist yet.
    launching: bool,
    /// The labels of the open windows.
    open: BTreeSet<String>,
    /// The policy last applied; `None` before the first.
    shown: Option<bool>,
    /// Bumped by every change, so a scheduled removal knows it is out of date.
    generation: u64,
}

#[derive(Debug, PartialEq, Eq)]
enum Change {
    Nothing,
    Show,
    Hide,
    /// Hide after [`LEAVE_AFTER`], if this is still the latest change.
    HideLater(u64),
}

impl Inner {
    fn wanted(&self) -> bool {
        self.always || self.launching || !self.open.is_empty()
    }

    fn change(&mut self) -> Change {
        self.generation = self.generation.wrapping_add(1);
        match (self.wanted(), self.shown) {
            (true, Some(true)) | (false, Some(false)) => Change::Nothing,
            (true, _) => {
                self.shown = Some(true);
                Change::Show
            }
            (false, None) => {
                self.shown = Some(false);
                Change::Hide
            }
            (false, Some(true)) => Change::HideLater(self.generation),
        }
    }

    /// Whether the removal scheduled as `generation` still applies.
    fn hide_due(&self, generation: u64) -> bool {
        self.generation == generation && !self.wanted()
    }
}

impl Dock {
    /// For a launch that opens a window at the end of setup, or one that does not.
    pub fn launching(opens_window: bool) -> Self {
        Self {
            inner: Mutex::new(Inner {
                launching: opens_window,
                ..Inner::default()
            }),
        }
    }

    /// Whether the window with this label is open, minimized included.
    pub fn is_open(&self, label: &str) -> bool {
        self.inner.lock_ok().open.contains(label)
    }

    /// Whether the dashboard or onboarding window is open, minimized included.
    pub fn window_open(&self) -> bool {
        !self.inner.lock_ok().open.is_empty()
    }
}

/// Applies "Show in Dock".
pub fn set_always(app: &AppHandle, always: bool) {
    update(app, |i| i.always = always);
}

/// Setup is over: from here on only open windows and the setting count.
pub fn launched(app: &AppHandle) {
    update(app, |i| i.launching = false);
}

/// Call before the window is built or shown, so it opens as a normal app's window.
pub fn window_opened(app: &AppHandle, label: &str) {
    update(app, |i| {
        i.open.insert(label.to_owned());
    });
}

/// The window was closed (hidden for good, destroyed, or never built). Repeats do nothing.
pub fn window_closed(app: &AppHandle, label: &str) {
    update(app, |i| {
        i.open.remove(label);
    });
}

fn update(app: &AppHandle, edit: impl FnOnce(&mut Inner)) {
    let Some(dock) = app.try_state::<Dock>() else {
        return;
    };
    let change = {
        let mut inner = dock.inner.lock_ok();
        edit(&mut inner);
        inner.change()
    };
    match change {
        Change::Nothing => {}
        Change::Show => apply(app, true),
        Change::Hide => apply(app, false),
        Change::HideLater(generation) => hide_later(app.clone(), generation),
    }
}

fn hide_later(app: AppHandle, generation: u64) {
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(LEAVE_AFTER).await;
        let handle = app.clone();
        let res = app.run_on_main_thread(move || {
            let Some(dock) = handle.try_state::<Dock>() else {
                return;
            };
            // Changing the policy can take key status from the popover and close it.
            let wait = popover_showing(&handle);
            {
                let mut inner = dock.inner.lock_ok();
                if !inner.hide_due(generation) {
                    return;
                }
                inner.shown = Some(wait);
            }
            if wait {
                hide_later(handle.clone(), generation);
            } else {
                apply(&handle, false);
            }
        });
        if let Err(e) = res {
            tracing::warn!("removing the Dock icon: {e}");
        }
    });
}

#[cfg(target_os = "macos")]
fn popover_showing(app: &AppHandle) -> bool {
    crate::popover::showing(app)
}

#[cfg(not(target_os = "macos"))]
fn popover_showing(_app: &AppHandle) -> bool {
    false
}

#[cfg(target_os = "macos")]
fn apply(app: &AppHandle, shown: bool) {
    let policy = if shown {
        tauri::ActivationPolicy::Regular
    } else {
        tauri::ActivationPolicy::Accessory
    };
    tracing::debug!(shown, "Dock icon");
    if let Err(e) = app.set_activation_policy(policy) {
        tracing::warn!("setting the activation policy: {e}");
    }
}

#[cfg(not(target_os = "macos"))]
fn apply(_app: &AppHandle, _shown: bool) {}

#[cfg(test)]
mod tests {
    use super::*;

    fn open(i: &mut Inner, label: &str) -> Change {
        i.open.insert(label.to_owned());
        i.change()
    }

    fn close(i: &mut Inner, label: &str) -> Change {
        i.open.remove(label);
        i.change()
    }

    #[test]
    fn the_icon_follows_the_windows() {
        let mut i = Inner::default();
        assert_eq!(i.change(), Change::Hide, "a menu-bar-only launch");
        assert_eq!(open(&mut i, "dashboard"), Change::Show);
        assert_eq!(open(&mut i, "dashboard"), Change::Nothing, "reopened");
        assert_eq!(open(&mut i, "onboarding"), Change::Nothing);
        assert_eq!(close(&mut i, "dashboard"), Change::Nothing, "one is left");
        let Change::HideLater(generation) = close(&mut i, "onboarding") else {
            panic!("the last window closed");
        };
        assert!(i.hide_due(generation));
    }

    #[test]
    fn reopening_in_time_keeps_the_icon() {
        let mut i = Inner::default();
        open(&mut i, "dashboard");
        let Change::HideLater(generation) = close(&mut i, "dashboard") else {
            panic!("the last window closed");
        };
        assert_eq!(open(&mut i, "dashboard"), Change::Nothing);
        assert!(!i.hide_due(generation));
        let Change::HideLater(second) = close(&mut i, "dashboard") else {
            panic!("closed again");
        };
        assert!(!i.hide_due(generation), "only the latest close counts");
        assert!(i.hide_due(second));
    }

    #[test]
    fn a_launch_with_a_window_never_hides_the_icon_first() {
        let mut i = Inner {
            launching: true,
            ..Inner::default()
        };
        assert_eq!(i.change(), Change::Show, "the settings loaded");
        assert_eq!(open(&mut i, "dashboard"), Change::Nothing);
        i.launching = false;
        assert_eq!(i.change(), Change::Nothing);
    }

    #[test]
    fn show_in_dock_keeps_the_icon_without_windows() {
        let mut i = Inner {
            always: true,
            ..Inner::default()
        };
        assert_eq!(i.change(), Change::Show);
        open(&mut i, "dashboard");
        assert_eq!(close(&mut i, "dashboard"), Change::Nothing);
        i.always = false;
        assert!(matches!(i.change(), Change::HideLater(_)));
    }
}
