//! The image being drawn, and the marks every element is made of: filled and stroked
//! paths, stacked labels and right-aligned values.

use tiny_skia::{
    Color, FillRule, LineCap, LineJoin, Paint, Path, PathBuilder, Pixmap, Rect, Stroke, Transform,
};

use super::layout::{LABEL_COLUMN_PT, Metrics, value_width};
use super::text::{LABEL_PITCH_PT, draw_text, text_width};

/// An image being drawn in black at the metrics' scale. Coordinates are in px.
pub(super) struct Canvas {
    pub m: Metrics,
    pixmap: Pixmap,
}

impl Canvas {
    /// An empty image, or `None` when one of that size cannot be allocated.
    pub fn new(width: u32, height: u32, m: Metrics) -> Option<Self> {
        Pixmap::new(width, height).map(|pixmap| Self { m, pixmap })
    }

    /// The finished image as straight-alpha RGBA.
    pub fn into_rgba(self) -> Vec<u8> {
        // Black premultiplied by alpha is still black: already straight alpha.
        self.pixmap.take()
    }

    /// Fills `path`; one with no area (`None`) draws nothing.
    pub fn fill(&mut self, path: Option<Path>, alpha: f32) {
        let Some(path) = path else { return };
        self.pixmap.fill_path(
            &path,
            &black(alpha),
            FillRule::Winding,
            Transform::identity(),
            None,
        );
    }

    /// Strokes `path` with round caps and joins; an empty one (`None`) draws nothing.
    pub fn stroke(&mut self, path: Option<Path>, alpha: f32, width: f32) {
        let Some(path) = path else { return };
        let stroke = Stroke {
            width,
            line_cap: LineCap::Round,
            line_join: LineJoin::Round,
            ..Stroke::default()
        };
        self.pixmap
            .stroke_path(&path, &black(alpha), &stroke, Transform::identity(), None);
    }

    /// Draws a stacked three-letter label in the label column at `x`.
    pub fn label(&mut self, x: f32, label: &str) {
        let Metrics { s, fonts, text } = self.m;
        for (k, c) in label.chars().take(3).enumerate() {
            let mut buf = [0u8; 4];
            let letter = c.encode_utf8(&mut buf);
            let width = text_width(&fonts.medium, text.label_em, letter);
            draw_text(
                &mut self.pixmap,
                &fonts.medium,
                text.label_em,
                x + (LABEL_COLUMN_PT * s - width) / 2.0,
                text.label_baseline + k as f32 * LABEL_PITCH_PT * s,
                letter,
            );
        }
    }

    /// Draws a value right-aligned in the `min_chars` it reserves, starting at `x`.
    pub fn value(&mut self, x: f32, value: &str, min_chars: usize) {
        let Metrics { fonts, text, .. } = self.m;
        let right = x + value_width(value, min_chars, &self.m);
        draw_text(
            &mut self.pixmap,
            &fonts.regular,
            text.value_em,
            right - text_width(&fonts.regular, text.value_em, value),
            text.value_baseline,
            value,
        );
    }

    /// Draws one line of network rate text ending at `right`.
    pub fn rate(&mut self, right: f32, baseline: f32, rate: &str) {
        let Metrics { fonts, text, .. } = self.m;
        draw_text(
            &mut self.pixmap,
            &fonts.regular,
            text.rate_em,
            right - text_width(&fonts.regular, text.rate_em, rate),
            baseline,
            rate,
        );
    }
}

fn black(alpha: f32) -> Paint<'static> {
    let mut paint = Paint::default();
    paint.set_color(Color::from_rgba(0.0, 0.0, 0.0, alpha).unwrap_or(Color::BLACK));
    paint.anti_alias = true;
    paint
}

/// A sharp-cornered rectangle; `None` when it has no area.
pub(super) fn rect(x: f32, y: f32, w: f32, h: f32) -> Option<Path> {
    Rect::from_xywh(x, y, w, h).map(PathBuilder::from_rect)
}

/// A rectangle with corners of radius `r`, at most half its shorter side.
pub(super) fn rounded_rect(x: f32, y: f32, w: f32, h: f32, r: f32) -> Option<Path> {
    let r = r.min(w / 2.0).min(h / 2.0).max(0.0);
    if r == 0.0 {
        return rect(x, y, w, h);
    }
    let mut pb = PathBuilder::new();
    pb.move_to(x + r, y);
    pb.line_to(x + w - r, y);
    pb.quad_to(x + w, y, x + w, y + r);
    pb.line_to(x + w, y + h - r);
    pb.quad_to(x + w, y + h, x + w - r, y + h);
    pb.line_to(x + r, y + h);
    pb.quad_to(x, y + h, x, y + h - r);
    pb.line_to(x, y + r);
    pb.quad_to(x, y, x + r, y);
    pb.close();
    pb.finish()
}

/// A bar's height in px; `None` for a gap or zero, which draw nothing.
pub(super) fn ink_height(height: Option<u16>) -> Option<f32> {
    height.filter(|&h| h > 0).map(f32::from)
}
