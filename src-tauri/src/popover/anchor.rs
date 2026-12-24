//! Which display the popover opens on.
//!
//! macOS draws a status item on every display's menu bar but gives the app one window for
//! it, and forwards a click on any of them to that window. So the window's screen is not
//! always the clicked one; the pointer's is.

use super::Rect;

/// A menu bar's height when nothing on screen gives it: the bar is auto-hidden, or a
/// full-screen app covers it, on a display without a camera housing.
const MENU_BAR_PT: f64 = 24.0;

/// One display, in AppKit's global space.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Display {
    /// All of it.
    pub frame: Rect,
    /// Without the menu bar and the Dock.
    pub visible: Rect,
    /// The height of the camera housing, 0 on displays without one. The menu bar is never
    /// shorter than it.
    pub housing: f64,
}

/// What the panel hangs from: a rectangle in a menu bar, and that display's whole and
/// visible areas.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Anchor {
    pub item: Rect,
    pub display: Rect,
    pub screen: Rect,
}

fn top(r: Rect) -> f64 {
    r.y + r.h
}

/// AppKit's rule (`NSMouseInRect`): the top edge belongs to a rectangle, the bottom edge
/// to the one below it.
fn contains(r: Rect, (x, y): (f64, f64)) -> bool {
    x >= r.x && x < r.x + r.w && y > r.y && y <= top(r)
}

/// The anchor for a click at `pointer`, given the status item window's own anchor. The
/// item's window wins when it is on the clicked display, when the pointer is not in a menu
/// bar (the item was opened from the keyboard or by VoiceOver), and when there is no pointer.
/// On any other display the panel hangs from the pointer.
pub fn for_click(
    item: Option<Anchor>,
    pointer: Option<(f64, f64)>,
    displays: &[Display],
) -> Option<Anchor> {
    let clicked = pointer.and_then(|p| {
        let display = displays.iter().find(|d| contains(d.frame, p))?;
        let reserved = top(display.frame) - top(display.visible);
        let bar = if reserved > 0.0 {
            reserved
        } else {
            display.housing.max(MENU_BAR_PT)
        };
        let bottom = top(display.frame) - bar;
        (p.1 >= bottom).then_some(Anchor {
            item: Rect {
                x: p.0,
                y: bottom,
                w: 0.0,
                h: bar,
            },
            display: display.frame,
            screen: display.visible,
        })
    });
    match (item, clicked) {
        (Some(item), Some(at_pointer)) => {
            let middle = (item.item.x + item.item.w / 2.0, top(item.item));
            Some(if contains(at_pointer.display, middle) {
                item
            } else {
                at_pointer
            })
        }
        (item, clicked) => item.or(clicked),
    }
}

/// The anchor for resizing a panel shown at `shown_at`: the same place, with the display's
/// visible area as it is now (the Dock may have moved). `None` once the display is gone.
pub fn for_resize(shown_at: Anchor, displays: &[Display]) -> Option<Anchor> {
    let display = displays.iter().find(|d| d.frame == shown_at.display)?;
    Some(Anchor {
        screen: display.visible,
        ..shown_at
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::popover::place_content;

    fn rect(x: f64, y: f64, w: f64, h: f64) -> Rect {
        Rect { x, y, w, h }
    }

    /// The built-in display (menu bar 37 pt), and an external one to its right (24 pt).
    fn displays() -> [Display; 2] {
        [
            Display {
                frame: rect(0.0, 0.0, 1728.0, 1117.0),
                visible: rect(0.0, 0.0, 1728.0, 1080.0),
                housing: 32.0,
            },
            Display {
                frame: rect(1728.0, -200.0, 2560.0, 1440.0),
                visible: rect(1728.0, -200.0, 2560.0, 1416.0),
                housing: 0.0,
            },
        ]
    }

    fn item_on_built_in() -> Anchor {
        Anchor {
            item: rect(1200.0, 1080.0, 40.0, 37.0),
            display: displays()[0].frame,
            screen: displays()[0].visible,
        }
    }

    #[test]
    fn the_items_own_display_uses_the_item() {
        let item = item_on_built_in();
        let got = for_click(Some(item), Some((1205.0, 1100.0)), &displays());
        assert_eq!(got, Some(item));
    }

    #[test]
    fn another_display_opens_under_the_pointer_there() {
        let pointer = (3900.0, 1230.0);
        let got = for_click(Some(item_on_built_in()), Some(pointer), &displays()).unwrap();
        assert_eq!(got.screen, displays()[1].visible);
        let panel = place_content(got.item, got.screen, 680.0);
        assert_eq!(panel.x + panel.w / 2.0, pointer.0);
        assert_eq!(panel.y + panel.h, 1216.0 - 4.0, "just below that menu bar");
    }

    #[test]
    fn the_very_top_row_belongs_to_the_display_below_it() {
        let above = Display {
            frame: rect(0.0, 1117.0, 1728.0, 1000.0),
            visible: rect(0.0, 1117.0, 1728.0, 976.0),
            housing: 0.0,
        };
        let [built_in, external] = displays();
        let got = for_click(None, Some((800.0, 1117.0)), &[above, built_in, external]);
        assert_eq!(got.unwrap().screen, built_in.visible);
    }

    #[test]
    fn a_hidden_menu_bar_still_gets_its_space() {
        let full = Display {
            frame: rect(1728.0, 0.0, 1920.0, 1080.0),
            visible: rect(1728.0, 0.0, 1920.0, 1080.0),
            housing: 0.0,
        };
        let got = for_click(
            Some(item_on_built_in()),
            Some((2000.0, 1070.0)),
            &[displays()[0], full],
        )
        .unwrap();
        let panel = place_content(got.item, got.screen, 680.0);
        assert_eq!(panel.y + panel.h, 1080.0 - MENU_BAR_PT - 4.0);
    }

    #[test]
    fn a_hidden_menu_bar_is_as_tall_as_the_camera_housing() {
        let [built_in, external] = displays();
        let hidden = Display {
            visible: built_in.frame,
            ..built_in
        };
        let item = Anchor {
            item: rect(3900.0, 1216.0, 40.0, 24.0),
            display: external.frame,
            screen: external.visible,
        };
        // 28 pt from the top: under a 24 pt bar, inside this one.
        let got = for_click(Some(item), Some((900.0, 1089.0)), &[hidden, external]).unwrap();
        assert_eq!(got.display, built_in.frame);
        assert_eq!(got.item.y, 1117.0 - 32.0);
    }

    #[test]
    fn a_resize_stays_on_its_display_when_the_dock_moves() {
        let [built_in, external] = displays();
        let shown_at = for_click(
            Some(item_on_built_in()),
            Some((3900.0, 1230.0)),
            &[built_in, external],
        )
        .unwrap();
        let with_dock = Display {
            visible: rect(1728.0, -120.0, 2560.0, 1336.0),
            ..external
        };
        assert_eq!(
            for_resize(shown_at, &[built_in, with_dock]),
            Some(Anchor {
                screen: with_dock.visible,
                ..shown_at
            })
        );
        assert_eq!(for_resize(shown_at, &[built_in]), None, "unplugged");
    }

    #[test]
    fn a_pointer_outside_the_menu_bar_or_none_uses_the_item() {
        let item = Some(item_on_built_in());
        assert_eq!(for_click(item, Some((3900.0, 300.0)), &displays()), item);
        assert_eq!(for_click(item, None, &displays()), item);
        assert_eq!(for_click(None, None, &displays()), None);
    }
}
