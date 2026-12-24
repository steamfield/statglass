//! The glyphs drawn before a readout's value (D-102), in a 12 pt tall box centred on the
//! image.

use tiny_skia::PathBuilder;

use super::HEIGHT_PT;
use super::canvas::{Canvas, rounded_rect};
use super::layout::{BOLT_WIDTH_PT, DRIVE_WIDTH_PT};
use crate::tray::model::Glyph;

const GLYPH_HEIGHT_PT: f32 = 12.0;
/// The bolt's outline: the sidebar's 24 pt power path (M13 2 3 14h9l-1 8 10-12h-9l1-8z),
/// which spans x 3 to 21 and y 2 to 22.
const BOLT_PATH: [(f32, f32); 6] = [
    (13.0, 2.0),
    (3.0, 14.0),
    (12.0, 14.0),
    (11.0, 22.0),
    (21.0, 10.0),
    (12.0, 10.0),
];
const BOLT_PATH_LEFT: f32 = 3.0;
const BOLT_PATH_TOP: f32 = 2.0;
const BOLT_PATH_WIDTH: f32 = 18.0;
const BOLT_PATH_HEIGHT: f32 = 20.0;
/// Drive: an 11 x 7 pt box, radius 1.5, 1.2 pt stroke, a 1.5 pt dot 2 pt in from the
/// bottom-right corner.
const DRIVE_HEIGHT_PT: f32 = 7.0;
const DRIVE_RADIUS_PT: f32 = 1.5;
const DRIVE_STROKE_PT: f32 = 1.2;
const DRIVE_DOT_PT: f32 = 1.5;
const DRIVE_DOT_INSET_PT: f32 = 2.0;

/// Draws `glyph` with its left edge at `x` px.
pub(super) fn draw(canvas: &mut Canvas, x: f32, glyph: Glyph) {
    match glyph {
        Glyph::Bolt => bolt(canvas, x),
        Glyph::Drive => drive(canvas, x),
    }
}

/// The power path squeezed into the glyph box and filled.
fn bolt(canvas: &mut Canvas, x: f32) {
    let s = canvas.m.s;
    let top = (HEIGHT_PT - GLYPH_HEIGHT_PT) / 2.0 * s;
    let sx = BOLT_WIDTH_PT / BOLT_PATH_WIDTH * s;
    let sy = GLYPH_HEIGHT_PT / BOLT_PATH_HEIGHT * s;
    let mut pb = PathBuilder::new();
    for (k, (px, py)) in BOLT_PATH.into_iter().enumerate() {
        let (gx, gy) = (
            x + (px - BOLT_PATH_LEFT) * sx,
            top + (py - BOLT_PATH_TOP) * sy,
        );
        if k == 0 {
            pb.move_to(gx, gy);
        } else {
            pb.line_to(gx, gy);
        }
    }
    pb.close();
    canvas.fill(pb.finish(), 1.0);
}

fn drive(canvas: &mut Canvas, x: f32) {
    let s = canvas.m.s;
    let y = (HEIGHT_PT - DRIVE_HEIGHT_PT) / 2.0 * s;
    let half = DRIVE_STROKE_PT / 2.0 * s;
    let outline = rounded_rect(
        x + half,
        y + half,
        DRIVE_WIDTH_PT * s - 2.0 * half,
        DRIVE_HEIGHT_PT * s - 2.0 * half,
        DRIVE_RADIUS_PT * s,
    );
    canvas.stroke(outline, 1.0, DRIVE_STROKE_PT * s);
    let r = DRIVE_DOT_PT / 2.0 * s;
    let inset = DRIVE_DOT_INSET_PT * s + r;
    let mut dot = PathBuilder::new();
    dot.push_circle(
        x + DRIVE_WIDTH_PT * s - inset,
        y + DRIVE_HEIGHT_PT * s - inset,
        r,
    );
    canvas.fill(dot.finish(), 1.0);
}
