//! The graphs ("Graphs" and "Cores + histogram", design-system.md), one function per kind.
//! All but the network rates sit in a 16 pt tall box after a stacked label.

use tiny_skia::{Path, PathBuilder};

use super::HEIGHT_PT;
use super::canvas::{Canvas, ink_height, rect, rounded_rect};
use super::layout::{
    BOX_WIDTH_PT, CLUSTER_GAP_PT, CORE_PITCH_PT, CORE_WIDTH_PT, GAUGE_MIN_CHARS, GAUGE_WIDTH_PT,
    INNER_GAP_PT, labelled_width, rates_width,
};
use super::text::RATE_PITCH_PT;
use crate::tray::model::{CORE_HEIGHT_PT, Graph};

/// The sparkline and history boxes: 16 pt tall, 1 pt outline at 35%, radius 2.
const BOX_HEIGHT_PT: f32 = 16.0;
const BOX_RADIUS_PT: f32 = 2.0;
const BOX_ALPHA: f32 = 0.35;
/// The outline's stroke, and what the fills keep clear of inside it: the stroke and half
/// a point.
const OUTLINE_PT: f32 = 1.0;
const FILL_INSET_PT: f32 = 1.5;
/// Sparkline: 1.2 pt line, first sample 2 pt in, 1.47 pt per sample, bottom 14 pt down.
const SPARK_WIDTH_PT: f32 = 1.2;
const SPARK_LEFT_PT: f32 = 2.0;
const SPARK_STEP_PT: f32 = 1.47;
const SPARK_BOTTOM_PT: f32 = 14.0;
/// History bars: 2 pt wide on a 3 pt pitch, the first 3 pt in.
const HIST_LEFT_PT: f32 = 3.0;
const HIST_PITCH_PT: f32 = 3.0;
const HIST_WIDTH_PT: f32 = 2.0;
/// Memory gauge: outline at 45%, radius 1.5, a fill with a radius of 0.5 inside.
const GAUGE_RADIUS_PT: f32 = 1.5;
const GAUGE_ALPHA: f32 = 0.45;
const GAUGE_FILL_RADIUS_PT: f32 = 0.5;
const CORE_TRACK_ALPHA: f32 = 0.25;

/// Draws `graph`, with its label if it has one, from `x` px.
pub(super) fn draw(canvas: &mut Canvas, x: f32, graph: &Graph) {
    match graph {
        Graph::Spark { label, points } => {
            let left = labelled(canvas, x, label);
            sparkline(canvas, left, points);
        }
        Graph::Hist { label, bars } => {
            let left = labelled(canvas, x, label);
            history_bars(canvas, left, bars);
        }
        Graph::Gauge { label, fill, text } => {
            let left = labelled(canvas, x, label);
            gauge(canvas, left, *fill, text);
        }
        Graph::Rates { up, down } => rates(canvas, x, up, down),
        Graph::Cores { label, clusters } => {
            let left = labelled(canvas, x, label);
            core_strip(canvas, left, clusters);
        }
    }
}

/// Draws the stacked label at `x` and returns the left edge of what it labels.
fn labelled(canvas: &mut Canvas, x: f32, label: &str) -> f32 {
    canvas.label(x, label);
    x + labelled_width(canvas.m.s)
}

/// Top edge in px of the graph boxes, which are centred on the image.
fn box_top(s: f32) -> f32 {
    (HEIGHT_PT - BOX_HEIGHT_PT) / 2.0 * s
}

/// Bottom edge in px of the fill area inside a box.
fn fill_bottom(s: f32) -> f32 {
    box_top(s) + (BOX_HEIGHT_PT - FILL_INSET_PT) * s
}

/// Outlines a box `width_pt` wide, the stroke centred on the half point.
fn outline(canvas: &mut Canvas, left: f32, width_pt: f32, radius_pt: f32, alpha: f32) {
    let s = canvas.m.s;
    let path = rounded_rect(
        left + OUTLINE_PT / 2.0 * s,
        box_top(s) + OUTLINE_PT / 2.0 * s,
        (width_pt - OUTLINE_PT) * s,
        (BOX_HEIGHT_PT - OUTLINE_PT) * s,
        radius_pt * s,
    );
    canvas.stroke(path, alpha, OUTLINE_PT * s);
}

fn sparkline(canvas: &mut Canvas, left: f32, points: &[Option<u16>]) {
    outline(canvas, left, BOX_WIDTH_PT, BOX_RADIUS_PT, BOX_ALPHA);
    let s = canvas.m.s;
    canvas.stroke(spark_path(left, s, points), 1.0, SPARK_WIDTH_PT * s);
}

/// One line per run of samples: a gap breaks it, and a lone sample between gaps is a dot
/// rather than nothing.
fn spark_path(left: f32, s: f32, points: &[Option<u16>]) -> Option<Path> {
    let base = box_top(s) + SPARK_BOTTOM_PT * s;
    let step = SPARK_STEP_PT * s;
    let mut pb = PathBuilder::new();
    let mut in_run = false;
    for (j, point) in points.iter().enumerate() {
        let Some(height) = point else {
            in_run = false;
            continue;
        };
        let px = left + SPARK_LEFT_PT * s + j as f32 * step;
        let py = base - f32::from(*height);
        if in_run {
            pb.line_to(px, py);
            continue;
        }
        pb.move_to(px, py);
        in_run = true;
        if points.get(j + 1).is_none_or(Option::is_none) {
            pb.push_circle(px, py, SPARK_WIDTH_PT * s / 2.0);
        }
    }
    pb.finish()
}

fn history_bars(canvas: &mut Canvas, left: f32, bars: &[Option<u16>]) {
    outline(canvas, left, BOX_WIDTH_PT, BOX_RADIUS_PT, BOX_ALPHA);
    let s = canvas.m.s;
    for (j, height) in bars.iter().enumerate() {
        if let Some(h) = ink_height(*height) {
            let bx = left + (HIST_LEFT_PT + j as f32 * HIST_PITCH_PT) * s;
            canvas.fill(rect(bx, fill_bottom(s) - h, HIST_WIDTH_PT * s, h), 1.0);
        }
    }
}

fn gauge(canvas: &mut Canvas, left: f32, fill: Option<u16>, text: &str) {
    outline(canvas, left, GAUGE_WIDTH_PT, GAUGE_RADIUS_PT, GAUGE_ALPHA);
    let s = canvas.m.s;
    if let Some(h) = ink_height(fill) {
        let path = rounded_rect(
            left + FILL_INSET_PT * s,
            fill_bottom(s) - h,
            (GAUGE_WIDTH_PT - 2.0 * FILL_INSET_PT) * s,
            h,
            GAUGE_FILL_RADIUS_PT * s,
        );
        canvas.fill(path, 1.0);
    }
    let value_left = left + (GAUGE_WIDTH_PT + INNER_GAP_PT) * s;
    canvas.value(value_left, text, GAUGE_MIN_CHARS);
}

/// Up over down, both ending at the right edge.
fn rates(canvas: &mut Canvas, x: f32, up: &str, down: &str) {
    let right = x + rates_width(up, down, &canvas.m);
    let first = canvas.m.text.rate_baseline;
    canvas.rate(right, first, up);
    canvas.rate(right, first + RATE_PITCH_PT * canvas.m.s, down);
}

/// One bar per core over its track, with a wider gap between core kinds.
fn core_strip(canvas: &mut Canvas, left: f32, clusters: &[Vec<Option<u16>>]) {
    let s = canvas.m.s;
    let (top, track_height) = (box_top(s), CORE_HEIGHT_PT as f32 * s);
    let width = CORE_WIDTH_PT * s;
    let mut x = left;
    for (c, cluster) in clusters.iter().filter(|c| !c.is_empty()).enumerate() {
        if c > 0 {
            x += CLUSTER_GAP_PT * s;
        }
        for height in cluster {
            canvas.fill(rect(x, top, width, track_height), CORE_TRACK_ALPHA);
            if let Some(h) = ink_height(*height) {
                canvas.fill(rect(x, top + track_height - h, width, h), 1.0);
            }
            x += CORE_PITCH_PT * s;
        }
    }
}
