//! Text in the bundled JetBrains Mono: the fonts, glyph measurements, the text sizes for
//! an image scale, and compositing a line of text into an image.

use std::sync::OnceLock;

use ab_glyph::{Font, FontRef, PxScale, ScaleFont, point};
use tiny_skia::Pixmap;

use super::HEIGHT_PT;

/// Values at the menu bar text size.
const VALUE_EM_PT: f32 = 12.0;
/// Stacked labels: 6.5 pt letters on a 6 pt pitch.
const LABEL_EM_PT: f32 = 6.5;
pub(super) const LABEL_PITCH_PT: f32 = 6.0;
/// Network rates: two lines of 8 pt text (design-system.md) on a 9 pt pitch. 9 px text
/// on a 10 px line does not fit the 18 pt image once "/" reaches past the caps.
const RATE_EM_PT: f32 = 8.0;
pub(super) const RATE_PITCH_PT: f32 = 9.0;

/// The bundled faces: regular for values, medium for the stacked labels.
pub(super) struct Fonts {
    pub regular: FontRef<'static>,
    pub medium: FontRef<'static>,
}

static REGULAR: &[u8] = include_bytes!("../../../fonts/JetBrainsMonoNL-Regular.ttf");
static MEDIUM: &[u8] = include_bytes!("../../../fonts/JetBrainsMonoNL-Medium.ttf");

/// The bundled fonts, parsed once. `None` if either does not parse.
pub(super) fn fonts() -> Option<&'static Fonts> {
    static FONTS: OnceLock<Option<Fonts>> = OnceLock::new();
    FONTS
        .get_or_init(|| {
            Some(Fonts {
                regular: FontRef::try_from_slice(REGULAR).ok()?,
                medium: FontRef::try_from_slice(MEDIUM).ok()?,
            })
        })
        .as_ref()
}

/// Text sizes and baselines in px that depend only on the image scale.
#[derive(Clone, Copy, Debug)]
pub(super) struct TextSizes {
    pub value_em: f32,
    /// Advance of one digit of a value.
    pub value_digit: f32,
    pub value_baseline: f32,
    pub label_em: f32,
    /// Baseline of a stacked label's first letter.
    pub label_baseline: f32,
    pub rate_em: f32,
    /// Advance of one digit of a network rate.
    pub rate_digit: f32,
    /// Baseline of the first of the two network rate lines.
    pub rate_baseline: f32,
}

impl TextSizes {
    /// The sizes for `scale` device pixels per point. The menu bar draws at 1x and 2x,
    /// which are measured once; any other scale is measured on each call.
    pub fn for_scale(scale: u32, fonts: &Fonts) -> Self {
        static MEASURED: [OnceLock<TextSizes>; 2] = [const { OnceLock::new() }; 2];
        let slot = (scale as usize)
            .checked_sub(1)
            .and_then(|i| MEASURED.get(i));
        match slot {
            Some(slot) => *slot.get_or_init(|| Self::measure(scale as f32, fonts)),
            None => Self::measure(scale as f32, fonts),
        }
    }

    fn measure(s: f32, fonts: &Fonts) -> Self {
        let value_em = VALUE_EM_PT * s;
        let label_em = LABEL_EM_PT * s;
        let rate_em = RATE_EM_PT * s;
        let label_cap = cap_height(&fonts.medium, label_em);
        let label_top = (HEIGHT_PT * s - (2.0 * LABEL_PITCH_PT * s + label_cap)) / 2.0;
        Self {
            value_em,
            value_digit: text_width(&fonts.regular, value_em, "0"),
            value_baseline: ((HEIGHT_PT * s + cap_height(&fonts.regular, value_em)) / 2.0).round(),
            label_em,
            label_baseline: label_top + label_cap,
            rate_em,
            rate_digit: text_width(&fonts.regular, rate_em, "0"),
            rate_baseline: rate_baseline(&fonts.regular, rate_em, s),
        }
    }
}

/// Centres the ink of the two rate lines, from the top of the first to the bottom of the
/// second; "/" and the arrows reach past the caps and baseline. Measured on fixed glyphs,
/// so the lines do not move as the digits change.
fn rate_baseline(font: &FontRef<'_>, rate_em: f32, s: f32) -> f32 {
    let above = "0/\u{2191}"
        .chars()
        .map(|c| ink_above(font, rate_em, c))
        .fold(0.0, f32::max);
    let below = "0/\u{2193}"
        .chars()
        .map(|c| -ink_above_bottom(font, rate_em, c))
        .fold(0.0, f32::max);
    let pitch = RATE_PITCH_PT * s;
    ((HEIGHT_PT * s - (above + pitch + below)) / 2.0 + above).round()
}

/// `ab_glyph` scales by the font's line height; this converts a CSS-style em size.
fn px_scale(font: &FontRef<'_>, em_px: f32) -> PxScale {
    let upem = font.units_per_em().unwrap_or(1000.0);
    PxScale::from(em_px * font.height_unscaled() / upem)
}

/// The advance width of `text` in px at `em_px`.
pub(super) fn text_width(font: &FontRef<'_>, em_px: f32, text: &str) -> f32 {
    let scaled = font.as_scaled(px_scale(font, em_px));
    text.chars()
        .map(|c| scaled.h_advance(font.glyph_id(c)))
        .sum()
}

/// Cap height in px for `em_px`, used to centre digits and capitals vertically.
fn cap_height(font: &FontRef<'_>, em_px: f32) -> f32 {
    let upem = font.units_per_em().unwrap_or(1000.0);
    let cap = font
        .outline(font.glyph_id('H'))
        // ab_glyph reports outline bounds with min.y at the top (730) and max.y at the
        // baseline (0), so the height is the absolute difference.
        .map_or(730.0, |o| (o.bounds.max.y - o.bounds.min.y).abs());
    cap / upem * em_px
}

/// How far `c`'s outline reaches above the baseline, in px at `em_px`.
fn ink_above(font: &FontRef<'_>, em_px: f32, c: char) -> f32 {
    let upem = font.units_per_em().unwrap_or(1000.0);
    // As in `cap_height`: min.y and max.y bound the outline, either way up.
    font.outline(font.glyph_id(c)).map_or(0.73 * em_px, |o| {
        o.bounds.min.y.max(o.bounds.max.y) / upem * em_px
    })
}

/// How far above the baseline `c`'s outline ends at the bottom (negative below it).
fn ink_above_bottom(font: &FontRef<'_>, em_px: f32, c: char) -> f32 {
    let upem = font.units_per_em().unwrap_or(1000.0);
    font.outline(font.glyph_id(c))
        .map_or(0.0, |o| o.bounds.min.y.min(o.bounds.max.y) / upem * em_px)
}

/// Composites glyph coverage over the pixmap (black, so only alpha changes).
pub(super) fn draw_text(
    pixmap: &mut Pixmap,
    font: &FontRef<'_>,
    em_px: f32,
    x: f32,
    baseline: f32,
    text: &str,
) {
    let scale = px_scale(font, em_px);
    let scaled = font.as_scaled(scale);
    let (w, h) = (pixmap.width() as i32, pixmap.height() as i32);
    let data = pixmap.data_mut();
    let mut caret = x;
    for c in text.chars() {
        let id = font.glyph_id(c);
        let glyph = id.with_scale_and_position(scale, point(caret, baseline));
        caret += scaled.h_advance(id);
        let Some(outline) = font.outline_glyph(glyph) else {
            continue;
        };
        let b = outline.px_bounds();
        outline.draw(|gx, gy, coverage| {
            let px = b.min.x as i32 + gx as i32;
            let py = b.min.y as i32 + gy as i32;
            if px < 0 || py < 0 || px >= w || py >= h {
                return;
            }
            let i = ((py * w + px) * 4 + 3) as usize;
            if let Some(a) = data.get_mut(i) {
                let src = coverage.clamp(0.0, 1.0);
                let dst = f32::from(*a) / 255.0;
                *a = ((src + dst * (1.0 - src)) * 255.0).round() as u8;
            }
        });
    }
}
