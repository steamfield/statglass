//! Draws a [`TrayFrame`] into an RGBA template image (design-system.md, Tray icon spec).
//!
//! Shapes go through `tiny-skia`, text through `ab_glyph` in the bundled JetBrains Mono.
//! Everything is drawn in black with coverage in alpha: macOS uses only the alpha of a
//! template image and tints it for light, dark and highlighted menu bars.
//!
//! tray-icon shows the image 18 pt tall and scales its width to match, so the image is
//! `18 * scale` pixels tall and every coordinate is in points times `scale`. `layout`
//! measures and places the elements, `graphs` and `glyphs` draw the ones with shapes of
//! their own, and `canvas` and `text` hold what they all draw with.

mod canvas;
mod glyphs;
mod graphs;
mod layout;
mod text;

use self::canvas::{Canvas, ink_height, rounded_rect};
use self::layout::{
    BAR_GAP_PT, BAR_WIDTH_PT, Element, Metrics, labelled_width, marker_width, place,
};
use self::text::fonts;
use super::model::{BAR_HEIGHT_PT, Marker, TrayFrame, min_chars};

/// Image height in points (tray-icon's fixed status item image height).
pub const HEIGHT_PT: f32 = 18.0;
const BAR_TOP_PT: f32 = (HEIGHT_PT - BAR_HEIGHT_PT as f32) / 2.0;
const BAR_RADIUS_PT: f32 = 1.0;
const TRACK_ALPHA: f32 = 0.3;

/// A rendered icon: straight-alpha RGBA, `width * height * 4` bytes.
#[derive(Debug)]
pub struct Rendered {
    pub width: u32,
    pub height: u32,
    pub rgba: Vec<u8>,
}

/// Why a frame could not be drawn.
#[derive(Debug, thiserror::Error)]
pub enum RenderError {
    #[error("the bundled tray font could not be parsed")]
    Font,
    #[error("could not allocate a {0}x{1} tray image")]
    Pixmap(u32, u32),
}

/// Draws `frame` into an image just wide enough for it.
///
/// # Errors
///
/// [`RenderError::Font`] when a bundled font does not parse, and [`RenderError::Pixmap`]
/// when the image cannot be allocated.
pub fn render(frame: &TrayFrame) -> Result<Rendered, RenderError> {
    let metrics = Metrics::new(frame.scale, fonts().ok_or(RenderError::Font)?);
    let (placed, total) = place(frame, &metrics);
    let width = (total.ceil() as u32).max(1);
    let height = (HEIGHT_PT * metrics.s).round() as u32;
    let mut canvas =
        Canvas::new(width, height, metrics).ok_or(RenderError::Pixmap(width, height))?;
    for p in &placed {
        draw_element(&mut canvas, p.x, &p.element);
    }
    Ok(Rendered {
        width,
        height,
        rgba: canvas.into_rgba(),
    })
}

/// Draws `element` with its left edge at `x` px.
fn draw_element(canvas: &mut Canvas, x: f32, element: &Element<'_>) {
    match element {
        Element::Bars(bars) => draw_bars(canvas, x, bars),
        Element::Marked(marker, text) => {
            match marker {
                Marker::Label(label) => canvas.label(x, label),
                Marker::Glyph(g) => glyphs::draw(canvas, x, *g),
                Marker::None => {}
            }
            let value_left = x + marker_width(*marker, canvas.m.s);
            canvas.value(value_left, text, marker.min_chars());
        }
        Element::Labeled(label, text) => {
            canvas.label(x, label);
            canvas.value(x + labelled_width(canvas.m.s), text, min_chars(label));
        }
        Element::Graph(graph) => graphs::draw(canvas, x, graph),
    }
}

/// The combined item's bars, each filled from the bottom of its track.
fn draw_bars(canvas: &mut Canvas, x: f32, bars: &[Option<u16>]) {
    let s = canvas.m.s;
    let top = BAR_TOP_PT * s;
    let track_height = BAR_HEIGHT_PT as f32 * s;
    let (width, radius) = (BAR_WIDTH_PT * s, BAR_RADIUS_PT * s);
    for (j, height) in bars.iter().enumerate() {
        let bx = x + j as f32 * (BAR_WIDTH_PT + BAR_GAP_PT) * s;
        canvas.fill(
            rounded_rect(bx, top, width, track_height, radius),
            TRACK_ALPHA,
        );
        if let Some(h) = ink_height(*height) {
            let bar = rounded_rect(bx, top + track_height - h, width, h, radius);
            canvas.fill(bar, 1.0);
        }
    }
}

#[cfg(test)]
mod tests {
    use ab_glyph::Font;

    use super::*;
    use crate::tray::model::{Glyph, Graph, Labeled, ReadoutFrame};

    fn alpha(r: &Rendered, x: u32, y: u32) -> u8 {
        r.rgba[((y * r.width + x) * 4 + 3) as usize]
    }

    fn combined(scale: u32, bars: Vec<Option<u16>>, text: Option<&str>) -> TrayFrame {
        TrayFrame {
            scale,
            bars,
            readouts: text
                .map(|t| ReadoutFrame::Marked {
                    marker: Marker::None,
                    text: t.into(),
                })
                .into_iter()
                .collect(),
            values: Vec::new(),
            graphs: Vec::new(),
        }
    }

    #[test]
    fn combined_glyph_geometry_matches_the_spec() {
        // Bars only: 3 * 3 pt + 2 * 4 pt = 17 pt wide, 18 pt tall.
        let r = render(&combined(2, vec![Some(5), Some(10), Some(28)], None)).unwrap();
        assert_eq!((r.width, r.height), (34, 36));
        let r1 = render(&combined(1, vec![Some(3), Some(5), Some(14)], None)).unwrap();
        assert_eq!((r1.width, r1.height), (17, 18));

        // Inside the first bar (x 0..6 at 2x), track rows sit at 30% alpha, fill rows at
        // full. Bars span y 4..32; a 5 px fill covers 27..32.
        let track = alpha(&r, 3, 12);
        assert!((70..=84).contains(&track), "track alpha {track}");
        assert_eq!(alpha(&r, 3, 29), 255);
        // The gap between bars is empty.
        assert_eq!(alpha(&r, 9, 20), 0);
        // The third bar is full to the top (inside the rounded corner).
        assert_eq!(alpha(&r, 31, 10), 255);
        // Nothing above or below the 14 pt bars.
        assert_eq!(alpha(&r, 3, 1), 0);
        assert_eq!(alpha(&r, 3, 34), 0);
    }

    #[test]
    fn temperature_text_follows_the_bars() {
        let bars = render(&combined(2, vec![Some(5); 3], None)).unwrap();
        let r = render(&combined(2, vec![Some(5); 3], Some("61°"))).unwrap();
        // 4 pt gap plus three mono advances at 12 pt (0.6 em each, about 43 px at 2x).
        assert!(
            r.width > bars.width + 8 + 36,
            "{} vs {}",
            r.width,
            bars.width
        );
        let ink: u32 = (bars.width + 8..r.width)
            .flat_map(|x| (0..r.height).map(move |y| (x, y)))
            .map(|(x, y)| u32::from(alpha(&r, x, y)))
            .sum();
        assert!(ink > 0, "the temperature drew nothing");
        // Digits are centred like the bars: no ink in the 2 pt above or below them.
        let rows_ink = |y0: u32, y1: u32| -> u32 {
            (bars.width + 8..r.width)
                .flat_map(|x| (y0..y1).map(move |y| (x, y)))
                .map(|(x, y)| u32::from(alpha(&r, x, y)))
                .sum()
        };
        assert_eq!(rows_ink(0, 4), 0, "text above the bars");
        assert_eq!(rows_ink(32, 36), 0, "text below the bars");
    }

    #[test]
    fn values_layout_draws_labels_and_values() {
        let frame = TrayFrame {
            scale: 2,
            bars: Vec::new(),
            readouts: Vec::new(),
            graphs: Vec::new(),
            values: vec![
                Labeled {
                    label: "CPU",
                    text: "18%".into(),
                },
                Labeled {
                    label: "PWR",
                    text: "14.8W".into(),
                },
            ],
        };
        let r = render(&frame).unwrap();
        assert_eq!(r.height, 36);
        // The label column (12 px at 2x) has ink in its top and bottom thirds.
        let col_ink = |y0: u32, y1: u32| -> u32 {
            (0..12)
                .flat_map(|x| (y0..y1).map(move |y| (x, y)))
                .map(|(x, y)| u32::from(alpha(&r, x, y)))
                .sum()
        };
        assert!(col_ink(0, 12) > 0 && col_ink(24, 36) > 0);
    }

    #[test]
    fn width_does_not_change_with_the_values() {
        let w = |text: &str| {
            render(&combined(2, vec![None; 3], Some(text)))
                .unwrap()
                .width
        };
        assert_eq!(w("61°"), w("\u{2013}"), "paused keeps the width");
        assert_eq!(w("61°"), w("9°"));
        let v = |text: &str| {
            render(&TrayFrame {
                scale: 2,
                bars: Vec::new(),
                readouts: Vec::new(),
                graphs: Vec::new(),
                values: vec![Labeled {
                    label: "CPU",
                    text: text.into(),
                }],
            })
            .unwrap()
            .width
        };
        assert_eq!(v("9%"), v("18%"));
    }

    fn readout(scale: u32, bars: usize, marker: Marker, text: &str) -> Rendered {
        render(&TrayFrame {
            scale,
            bars: vec![Some(5); bars],
            readouts: vec![ReadoutFrame::Marked {
                marker,
                text: text.into(),
            }],
            values: Vec::new(),
            graphs: Vec::new(),
        })
        .unwrap()
    }

    #[test]
    fn readout_glyphs_match_the_spec() {
        // Bolt: 7 pt, 3 pt gap, 5 characters of value. Alone, it starts at x 0.
        let bolt = readout(2, 0, Marker::Glyph(Glyph::Bolt), "14.8W");
        // Ink in the glyph's box (x 0..14 at 2x), centred: the 12 pt box spans y 6..30.
        assert!(ink(&bolt, 0..14, 6..30) > 0, "the bolt");
        assert_eq!(ink(&bolt, 0..14, 0..5), 0, "above the glyph box");
        assert_eq!(ink(&bolt, 0..14, 31..36), 0, "below the glyph box");
        // The bolt's tip at the top sits right of centre, its tail at the bottom left of
        // centre: the top row's ink is in the right half, the bottom row's in the left.
        assert!(ink(&bolt, 7..14, 6..9) > ink(&bolt, 0..7, 6..9));
        assert!(ink(&bolt, 0..7, 27..30) > ink(&bolt, 7..14, 27..30));
        // The gap between glyph and value is empty.
        assert_eq!(ink(&bolt, 14..20, 0..36), 0, "the 3 pt gap");

        // Drive: an 11 x 7 pt outline (22 x 14 px, y 11..25), hollow, with a dot.
        let drive = readout(2, 0, Marker::Glyph(Glyph::Drive), "62%");
        assert_eq!(alpha(&drive, 11, 12), 255, "top edge");
        assert_eq!(alpha(&drive, 6, 18), 0, "hollow inside");
        assert!(
            alpha(&drive, 16, 20) > 200,
            "the dot, 2 pt in from bottom-right"
        );
        assert_eq!(ink(&drive, 0..22, 0..10), 0, "above the box");
        assert_eq!(ink(&drive, 0..22, 26..36), 0, "below the box");
        assert_eq!(ink(&drive, 22..28, 0..36), 0, "the 3 pt gap");
    }

    #[test]
    fn readouts_keep_their_width_and_gap_after_the_bars() {
        for marker in [
            Marker::Label("CPU"),
            Marker::Glyph(Glyph::Bolt),
            Marker::Glyph(Glyph::Drive),
            Marker::None,
        ] {
            let w = |t: &str| readout(2, 3, marker, t).width;
            assert_eq!(w("9%"), w("\u{2013}"), "{marker:?} keeps its width paused");
        }
        // A marked readout sits 6 pt after the bars; "61°" keeps its 4 pt.
        let bars = 34;
        let label = readout(2, 3, Marker::Label("CPU"), "18%");
        assert_eq!(ink(&label, bars..bars + 12, 0..36), 0, "6 pt gap");
        assert!(ink(&label, bars + 12..bars + 24, 0..36) > 0, "the label");
        let temp = readout(2, 3, Marker::None, "61°");
        assert!(temp.width < label.width);
    }

    #[test]
    fn same_frame_renders_the_same_image() {
        let f = combined(2, vec![Some(5), None, Some(12)], Some("–"));
        assert_eq!(render(&f).unwrap().rgba, render(&f).unwrap().rgba);
    }

    fn graph(scale: u32, g: Graph) -> Rendered {
        let mut f = TrayFrame::empty(scale);
        f.graphs.push(g);
        render(&f).unwrap()
    }

    fn ink(r: &Rendered, xs: std::ops::Range<u32>, ys: std::ops::Range<u32>) -> u32 {
        xs.flat_map(|x| ys.clone().map(move |y| (x, y)))
            .map(|(x, y)| u32::from(alpha(r, x, y)))
            .sum()
    }

    // At 2x the stacked label and its gap take 20 px, and the 16 pt boxes start 2 px down.

    #[test]
    fn sparkline_geometry_matches_the_spec() {
        let r = graph(
            2,
            Graph::Spark {
                label: "CPU",
                points: vec![Some(12); 20],
            },
        );
        // Label column, 4 pt gap, 32 pt box; 18 pt tall.
        assert_eq!((r.width, r.height), (84, 36));
        assert!(ink(&r, 0..12, 0..36) > 0, "the CPU label");
        // The 1 pt outline at 35%, on the box's top edge (y 2..4).
        let edge = alpha(&r, 50, 2);
        assert!((80..=95).contains(&edge), "outline alpha {edge}");
        // 50% of the 12 pt travel: a flat line 12 px above the bottom (y 30), at y 18,
        // from the first sample (x 24) to the last (x 80).
        assert_eq!(alpha(&r, 30, 18), 255);
        assert_eq!(alpha(&r, 78, 18), 255);
        assert_eq!(alpha(&r, 50, 10), 0);
        assert_eq!(alpha(&r, 50, 26), 0);
    }

    #[test]
    fn sparkline_breaks_at_gaps_and_dots_a_lone_sample() {
        let mut points = vec![Some(12); 10];
        points.extend(vec![None; 10]);
        points[15] = Some(24);
        let r = graph(
            2,
            Graph::Spark {
                label: "CPU",
                points,
            },
        );
        assert_eq!(alpha(&r, 30, 18), 255, "the run before the gap");
        // No line across the gap (sample 9 ends near x 51; sample 15 is at x 68).
        assert_eq!(ink(&r, 54..64, 5..31), 0, "interpolated across a gap");
        // Sample 15 alone, at the top of the travel (y 6).
        assert!(ink(&r, 66..71, 4..9) > 0, "a lone sample drew nothing");
    }

    #[test]
    fn history_bars_geometry_matches_the_spec() {
        let mut bars = vec![None; 9];
        bars[0] = Some(26);
        bars[1] = Some(13);
        bars[8] = Some(4);
        let r = graph(2, Graph::Hist { label: "GPU", bars });
        assert_eq!((r.width, r.height), (84, 36));
        // Bars 2 pt wide on a 3 pt pitch from 3 pt in (x 26, 32, ... 74), bottom at
        // 14.5 pt into the box (y 31), 13 pt at most (26 px).
        assert_eq!(alpha(&r, 27, 6), 255, "a full bar reaches 26 px up");
        assert_eq!(alpha(&r, 27, 4), 0);
        assert_eq!(alpha(&r, 33, 20), 255);
        assert_eq!(alpha(&r, 33, 16), 0, "half a bar stops at 13 px");
        assert_eq!(ink(&r, 30..32, 5..31), 0, "1 pt between bars");
        assert_eq!(ink(&r, 38..42, 5..31), 0, "a gap is no bar");
        assert_eq!(alpha(&r, 75, 29), 255, "the newest sample at the right");
        assert_eq!(alpha(&r, 27, 31), 0, "nothing below the bars");
    }

    #[test]
    fn memory_gauge_fills_from_the_bottom_with_its_value() {
        let r = graph(
            2,
            Graph::Gauge {
                label: "MEM",
                fill: Some(13),
                text: "42%".into(),
            },
        );
        // Label, gauge 6 pt, 4 pt gap, three digits of value.
        assert!(r.width > 20 + 20 + 36, "{}", r.width);
        // The 3 pt fill (x 23..29) from y 31 up 13 px.
        assert_eq!(alpha(&r, 25, 25), 255);
        assert_eq!(alpha(&r, 25, 15), 0, "above the fill");
        // The outline at 45% on the gauge's left edge (x 20..22).
        let edge = alpha(&r, 20, 18);
        assert!((100..=125).contains(&edge), "gauge outline alpha {edge}");
        assert!(ink(&r, 40..r.width, 0..36) > 0, "the value");
    }

    #[test]
    fn core_strip_has_a_cluster_gap_and_tracks() {
        let r = graph(
            2,
            Graph::Cores {
                label: "CPU",
                clusters: vec![vec![Some(32), Some(2)], vec![Some(16)]],
            },
        );
        // Three 2 pt bars on a 3 pt pitch plus the 3 pt cluster gap: 11 pt after the label.
        assert_eq!((r.width, r.height), (42, 36));
        // P0 full height (y 2..34).
        assert_eq!(alpha(&r, 21, 3), 255);
        // P1: 25% track above a 2 px fill.
        let track = alpha(&r, 27, 3);
        assert!((58..=70).contains(&track), "core track alpha {track}");
        assert_eq!(alpha(&r, 27, 33), 255);
        // 1 pt between cores, 4 pt between P and E (x 30..38).
        assert_eq!(ink(&r, 24..26, 2..34), 0);
        assert_eq!(ink(&r, 30..38, 0..36), 0, "the cluster gap");
        // E0 half full.
        assert_eq!(alpha(&r, 39, 25), 255);
        assert!((58..=70).contains(&alpha(&r, 39, 10)));
    }

    #[test]
    fn network_rates_stack_in_two_lines_at_a_steady_width() {
        let fonts = fonts().unwrap();
        for c in ['\u{2191}', '\u{2193}'] {
            assert_ne!(fonts.regular.glyph_id(c).0, 0, "the font has no {c}");
        }
        let rates = |up: &str, down: &str| {
            graph(
                2,
                Graph::Rates {
                    up: up.into(),
                    down: down.into(),
                },
            )
        };
        let r = rates("1.2 MB/s \u{2191}", "38.4 MB/s \u{2193}");
        assert!(ink(&r, 0..r.width, 0..17) > 0, "the up line");
        assert!(ink(&r, 0..r.width, 19..36) > 0, "the down line");
        // The arrows reach above the caps and below the baseline, but nothing is clipped.
        assert_eq!(ink(&r, 0..r.width, 0..1), 0, "clipped at the top");
        assert_eq!(ink(&r, 0..r.width, 35..36), 0, "clipped at the bottom");
        let quiet = rates("0 KB/s \u{2191}", "\u{2013} \u{2193}");
        assert_eq!(r.width, quiet.width, "the item keeps its width");
    }

    #[test]
    fn network_rates_draw_up_over_down() {
        let r = graph(
            2,
            Graph::Rates {
                up: "888.8 MB/s \u{2191}".into(),
                down: "\u{2013} \u{2193}".into(),
            },
        );
        // Only the up rate reaches the left half: the down line is a dash and an arrow at
        // the right.
        let left = 0..r.width / 2;
        assert!(ink(&r, left.clone(), 0..17) > 0, "the up rate on top");
        assert_eq!(ink(&r, left, 19..36), 0, "the down dash below");
    }

    /// Writes the sample menu bar rows as PNGs for visual review:
    /// `STATGLASS_TRAY_PNG_DIR=<dir> cargo test -p statglass --lib dump_tray_rows -- --ignored`.
    #[test]
    #[ignore = "writes files; run by hand for visual review"]
    fn dump_tray_rows() {
        use crate::tray::model::{ItemKey, Reading, Readings, TrayHistory, build};
        use statglass_schema::Settings;
        use statglass_schema::settings::{BarSettings, ItemMode, ItemSettings, ReadoutSettings};

        let dir = std::env::var("STATGLASS_TRAY_PNG_DIR").unwrap_or_else(|_| ".".into());
        // Sample values for each graph.
        let spark = [
            6, 8, 5, 9, 12, 7, 6, 10, 14, 9, 7, 8, 11, 6, 5, 8, 7, 9, 6, 7,
        ];
        let hist = [20, 28, 35, 31, 44, 38, 30, 41, 36];
        let loads = [34, 22, 41, 18, 12, 9, 27, 15, 8, 6, 52, 38, 44, 29];
        let mut history = TrayHistory::default();
        for (i, v) in spark.iter().enumerate() {
            // Sample v sits at y = 14 - v * 0.75 over a 12 pt travel.
            let cpu = *v as f32 * 0.75 / 12.0 * 100.0;
            let gpu = i.checked_sub(11).and_then(|j| hist.get(j)).copied();
            history.record(&Readings {
                cpu: Reading::Value(cpu),
                gpu: gpu.map_or(Reading::Gap, |g| Reading::Value(g as f32)),
                ..Readings::default()
            });
        }
        let readings = Readings {
            cpu: Reading::Value(18.0),
            gpu: Reading::Value(36.0),
            mem: Reading::Value(42.0),
            temp_c: Reading::Value(61.0),
            watts: Reading::Value(14.84),
            net_bps: Reading::Value(39_600_000.0),
            net_rx_bps: Reading::Value(38_400_000.0),
            net_tx_bps: Reading::Value(1_200_000.0),
            disk_used_pct: Reading::Value(62.0),
            battery: Reading::Value(87.0),
            cores: vec![
                loads[..10]
                    .iter()
                    .map(|&v| Reading::Value(v as f32))
                    .collect(),
                loads[10..]
                    .iter()
                    .map(|&v| Reading::Value(v as f32))
                    .collect(),
            ],
            ..Readings::default()
        };
        let no_bars = BarSettings {
            cpu: false,
            gpu: false,
            memory: false,
        };
        let no_readouts = ReadoutSettings {
            temperature: false,
            ..ReadoutSettings::default()
        };
        let rows: [(&str, BarSettings, ReadoutSettings, ItemSettings); 7] = [
            (
                "combined",
                BarSettings::default(),
                ReadoutSettings::default(),
                ItemSettings::default(),
            ),
            (
                "combined-power-disk",
                BarSettings::default(),
                ReadoutSettings {
                    power: true,
                    disk: true,
                    ..ReadoutSettings::default()
                },
                ItemSettings::default(),
            ),
            (
                "readouts-all",
                BarSettings::default(),
                ReadoutSettings {
                    cpu: true,
                    gpu: true,
                    memory: true,
                    temperature: true,
                    power: true,
                    network: true,
                    disk: true,
                    battery: true,
                },
                ItemSettings::default(),
            ),
            (
                "values",
                no_bars,
                ReadoutSettings {
                    cpu: true,
                    gpu: true,
                    memory: true,
                    ..ReadoutSettings::default()
                },
                ItemSettings::default(),
            ),
            (
                "graphs",
                no_bars,
                no_readouts,
                ItemSettings {
                    cpu: ItemMode::Graph,
                    memory: ItemMode::Graph,
                    network: ItemMode::Graph,
                    ..ItemSettings::default()
                },
            ),
            (
                "cores-histogram",
                no_bars,
                no_readouts,
                ItemSettings {
                    cpu: ItemMode::Cores,
                    gpu: ItemMode::Graph,
                    ..ItemSettings::default()
                },
            ),
            (
                "values-own",
                no_bars,
                no_readouts,
                ItemSettings {
                    cpu: ItemMode::Value,
                    gpu: ItemMode::Value,
                    memory: ItemMode::Value,
                    power: ItemMode::Value,
                    ..ItemSettings::default()
                },
            ),
        ];
        for (name, bars, readouts, items) in rows {
            let mut s = Settings::default();
            for e in s.modules.values_mut() {
                e.enabled = true;
            }
            s.menu_bar.bars = bars;
            s.menu_bar.readouts = readouts;
            s.menu_bar.items = items;
            let items = build(&readings, &history, &s, false, 2);
            let images: Vec<Rendered> = items
                .iter()
                .inspect(|i| assert!(i.key == ItemKey::Combined || !name.starts_with("combined")))
                .map(|i| render(&i.content.frame).unwrap())
                .collect();
            // Items 14 pt apart, 8 px margin, on dark (ink #f5f5f7 on #18181b) and
            // light (#1d1d1f on #f4f4f5) bars.
            for (theme, ink_rgb, bg) in [
                ("dark", [0xf5u8, 0xf5, 0xf7], [0x18u8, 0x18, 0x1b]),
                ("light", [0x1d, 0x1d, 0x1f], [0xf4, 0xf4, 0xf5]),
            ] {
                let gap = 28;
                let w = images.iter().map(|r| r.width).sum::<u32>()
                    + gap * (images.len() as u32 - 1)
                    + 16;
                let h = 36 + 16;
                let mut out = Vec::with_capacity((w * h * 4) as usize);
                for _ in 0..w * h {
                    out.extend_from_slice(&[bg[0], bg[1], bg[2], 255]);
                }
                let mut x0 = 8;
                for r in &images {
                    for y in 0..r.height {
                        for x in 0..r.width {
                            let a = f32::from(alpha(r, x, y)) / 255.0;
                            let i = (((y + 8) * w + x0 + x) * 4) as usize;
                            for c in 0..3 {
                                out[i + c] = (f32::from(ink_rgb[c]) * a
                                    + f32::from(bg[c]) * (1.0 - a))
                                    .round() as u8;
                            }
                        }
                    }
                    x0 += r.width + gap;
                }
                let path = format!("{dir}/tray-{name}-{theme}.png");
                let file = std::fs::File::create(&path).unwrap();
                let mut enc = png::Encoder::new(std::io::BufWriter::new(file), w, h);
                enc.set_color(png::ColorType::Rgba);
                enc.set_depth(png::BitDepth::Eight);
                enc.write_header().unwrap().write_image_data(&out).unwrap();
                println!("{path}");
            }
        }
    }
}
