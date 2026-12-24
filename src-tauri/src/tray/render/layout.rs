//! Measures a frame: what it draws, how wide each part is, and where each one starts.

use super::text::{Fonts, TextSizes, text_width};
use crate::tray::model::{
    Glyph, Graph, Marker, RATE_MIN_CHARS, ReadoutFrame, TrayFrame, min_chars,
};

pub(super) const BAR_WIDTH_PT: f32 = 3.0;
pub(super) const BAR_GAP_PT: f32 = 4.0;
/// Between the bars and the temperature, between a stacked label and its value, and
/// between the memory gauge and its value.
pub(super) const INNER_GAP_PT: f32 = 4.0;
/// Between the bars and a readout with a marker (D-102).
const BARS_READOUT_GAP_PT: f32 = 6.0;
/// Between one element and the next.
const GROUP_GAP_PT: f32 = 10.0;
/// The column a stacked label is centred in.
pub(super) const LABEL_COLUMN_PT: f32 = 6.0;
/// Between a readout's glyph and its value (D-102).
const GLYPH_GAP_PT: f32 = 3.0;
/// Bolt: 7 pt wide, the sidebar's power outline filled.
pub(super) const BOLT_WIDTH_PT: f32 = 7.0;
pub(super) const DRIVE_WIDTH_PT: f32 = 11.0;
/// The sparkline and history boxes.
pub(super) const BOX_WIDTH_PT: f32 = 32.0;
pub(super) const GAUGE_WIDTH_PT: f32 = 6.0;
/// Characters of width the memory gauge's value always reserves.
pub(super) const GAUGE_MIN_CHARS: usize = 3;
/// Per-core strip: 2 pt bars on a 3 pt pitch, 3 pt more between core kinds.
pub(super) const CORE_WIDTH_PT: f32 = 2.0;
pub(super) const CORE_PITCH_PT: f32 = 3.0;
pub(super) const CLUSTER_GAP_PT: f32 = 3.0;

/// What measuring and drawing share: the image scale, the fonts and the text sizes.
#[derive(Clone, Copy)]
pub(super) struct Metrics {
    /// Device pixels per point.
    pub s: f32,
    pub fonts: &'static Fonts,
    pub text: TextSizes,
}

impl Metrics {
    /// The metrics at `scale` device pixels per point; 0 counts as 1.
    pub fn new(scale: u32, fonts: &'static Fonts) -> Self {
        let scale = scale.max(1);
        Self {
            s: scale as f32,
            fonts,
            text: TextSizes::for_scale(scale, fonts),
        }
    }
}

/// One thing to draw, laid out left to right.
pub(super) enum Element<'a> {
    Bars(&'a [Option<u16>]),
    /// A readout: its marker and its value.
    Marked(Marker, &'a str),
    /// An own item's stacked label and its value.
    Labeled(&'static str, &'a str),
    Graph(&'a Graph),
}

/// An element and its left edge in px.
pub(super) struct Placed<'a> {
    pub element: Element<'a>,
    pub x: f32,
}

/// `frame`'s elements placed left to right, and their total width in px.
pub(super) fn place<'a>(frame: &'a TrayFrame, m: &Metrics) -> (Vec<Placed<'a>>, f32) {
    let mut placed: Vec<Placed<'a>> = Vec::new();
    let mut total = 0.0;
    let mut x = 0.0;
    for element in elements(frame) {
        let gap = gap_before(placed.last().map(|p| &p.element), &element, m.s);
        let width = element_width(&element, m);
        // Summed apart from `x`, whose rounding differs in the last bit: the total is
        // rounded up to whole pixels, where that bit can add an empty column.
        total += gap + width;
        x += gap;
        placed.push(Placed { element, x });
        x += width;
    }
    (placed, total)
}

/// What `frame` draws, in order: the bars, the readouts, the values, the graphs.
fn elements(frame: &TrayFrame) -> impl Iterator<Item = Element<'_>> {
    let bars = (!frame.bars.is_empty()).then_some(Element::Bars(&frame.bars));
    let readouts = frame.readouts.iter().map(|r| match r {
        ReadoutFrame::Marked { marker, text } => Element::Marked(*marker, text),
        ReadoutFrame::Graph(g) => Element::Graph(g),
    });
    let values = frame
        .values
        .iter()
        .map(|v| Element::Labeled(v.label, &v.text));
    bars.into_iter()
        .chain(readouts)
        .chain(values)
        .chain(frame.graphs.iter().map(Element::Graph))
}

/// The space in px between `prev` and `element`.
fn gap_before(prev: Option<&Element<'_>>, element: &Element<'_>, s: f32) -> f32 {
    match (prev, element) {
        (None, _) => 0.0,
        // "61°" sits close to the bars, as it always has.
        (Some(Element::Bars(_)), Element::Marked(Marker::None, _)) => INNER_GAP_PT * s,
        (Some(Element::Bars(_)), _) => BARS_READOUT_GAP_PT * s,
        _ => GROUP_GAP_PT * s,
    }
}

fn element_width(element: &Element<'_>, m: &Metrics) -> f32 {
    match element {
        Element::Bars(bars) => {
            let n = bars.len() as f32;
            (n * BAR_WIDTH_PT + (n - 1.0).max(0.0) * BAR_GAP_PT) * m.s
        }
        Element::Marked(marker, text) => {
            marker_width(*marker, m.s) + value_width(text, marker.min_chars(), m)
        }
        Element::Labeled(label, text) => {
            labelled_width(m.s) + value_width(text, min_chars(label), m)
        }
        Element::Graph(graph) => graph_width(graph, m),
    }
}

fn graph_width(graph: &Graph, m: &Metrics) -> f32 {
    let labelled = labelled_width(m.s);
    match graph {
        Graph::Spark { .. } | Graph::Hist { .. } => labelled + BOX_WIDTH_PT * m.s,
        Graph::Gauge { text, .. } => {
            labelled + (GAUGE_WIDTH_PT + INNER_GAP_PT) * m.s + value_width(text, GAUGE_MIN_CHARS, m)
        }
        Graph::Rates { up, down } => rates_width(up, down, m),
        Graph::Cores { clusters, .. } => labelled + cores_width_pt(clusters) * m.s,
    }
}

/// The stacked label and the gap after it, in px.
pub(super) fn labelled_width(s: f32) -> f32 {
    (LABEL_COLUMN_PT + INNER_GAP_PT) * s
}

/// `marker` and the gap after it, in px.
pub(super) fn marker_width(marker: Marker, s: f32) -> f32 {
    match marker {
        Marker::Label(_) => labelled_width(s),
        Marker::Glyph(g) => (glyph_width_pt(g) + GLYPH_GAP_PT) * s,
        Marker::None => 0.0,
    }
}

fn glyph_width_pt(g: Glyph) -> f32 {
    match g {
        Glyph::Bolt => BOLT_WIDTH_PT,
        Glyph::Drive => DRIVE_WIDTH_PT,
    }
}

/// The width in px a value takes. It reserves `min_chars` digits and sits right-aligned in
/// them, so the item does not change width as digits come and go.
pub(super) fn value_width(text: &str, min_chars: usize, m: &Metrics) -> f32 {
    text_width(&m.fonts.regular, m.text.value_em, text).max(min_chars as f32 * m.text.value_digit)
}

/// The width in px of the stacked network rates, which reserve a minimum as values do.
pub(super) fn rates_width(up: &str, down: &str, m: &Metrics) -> f32 {
    let line = |text: &str| {
        text_width(&m.fonts.regular, m.text.rate_em, text)
            .max(RATE_MIN_CHARS as f32 * m.text.rate_digit)
    };
    line(up).max(line(down))
}

/// Width in points of a per-core strip.
fn cores_width_pt(clusters: &[Vec<Option<u16>>]) -> f32 {
    let bars: usize = clusters.iter().map(Vec::len).sum();
    let groups = clusters.iter().filter(|c| !c.is_empty()).count();
    if bars == 0 {
        return 0.0;
    }
    bars as f32 * CORE_PITCH_PT - (CORE_PITCH_PT - CORE_WIDTH_PT)
        + groups.saturating_sub(1) as f32 * CLUSTER_GAP_PT
}
