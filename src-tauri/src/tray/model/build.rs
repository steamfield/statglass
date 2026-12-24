//! Builds the status items' content from the readings and the menu bar settings (D-102):
//! the combined item here, its readouts in `readouts`, each module's own item in
//! `own_items`, and the value texts and their VoiceOver words in `parts`.

use statglass_schema::settings::BarSettings;
use statglass_schema::{Module, Settings};

use super::format::words_name;
use super::{
    BAR_HEIGHT_PT, ItemKey, Reading, Readings, TrayContent, TrayFrame, TrayHistory, TrayItem,
};

mod own_items;
mod parts;
mod readouts;

/// Tracks in a combined item that has nothing else to show.
const EMPTY_TRACKS: usize = 3;

/// What every status item is built from.
struct Source<'a> {
    readings: &'a Readings,
    history: &'a TrayHistory,
    settings: &'a Settings,
    paused: bool,
    /// Device pixels per point.
    scale: u32,
}

impl Source<'_> {
    /// `r` as it is shown: a gap while sampling is paused.
    fn shown(&self, r: Reading) -> Reading {
        if self.paused { Reading::Gap } else { r }
    }

    fn enabled(&self, module: Module) -> bool {
        self.settings.module(module).is_some_and(|m| m.enabled)
    }

    /// The percentage a CPU, GPU or Memory bar and own item show.
    fn load(&self, module: Module) -> Reading {
        match module {
            Module::Cpu => self.readings.cpu,
            Module::Gpu => self.readings.gpu,
            _ => self.readings.mem,
        }
    }
}

/// Builds every status item for `readings` under `settings` (D-102): the combined item
/// first (bars, then the readouts in
/// [`Readout::ALL`](statglass_schema::settings::Readout::ALL) order), if it has anything to
/// show or nothing else is shown, then the own items in module order. `paused` drops bars
/// and graphs to their tracks and shows a dash for every text, as a gap does.
pub fn build(
    readings: &Readings,
    history: &TrayHistory,
    settings: &Settings,
    paused: bool,
    scale: u32,
) -> Vec<TrayItem> {
    if !settings.general.show_menu_bar {
        return Vec::new();
    }
    let source = Source {
        readings,
        history,
        settings,
        paused,
        scale,
    };
    let own = own_items::build(&source);
    let mut items: Vec<TrayItem> = combined(&source, own.is_empty()).into_iter().collect();
    items.extend(own);
    items
}

/// The combined item: the bars, then the readouts. It goes away when it has nothing to
/// show and an own item is there to click; when it is the `only_item`, it shows empty
/// tracks, never an empty, unclickable item.
fn combined(source: &Source<'_>, only_item: bool) -> Option<TrayItem> {
    let mut frame = TrayFrame::empty(source.scale);
    let mut words = Vec::new();
    for (bar, bar_words) in bars(source) {
        frame.bars.push(bar);
        words.push(bar_words);
    }
    for (readout, readout_words) in readouts::build(source) {
        frame.readouts.push(readout);
        words.push(readout_words);
    }
    if frame.is_empty() {
        if !only_item {
            return None;
        }
        frame.bars = vec![None; EMPTY_TRACKS];
    }
    let accessibility = if source.paused {
        "StatGlass, sampling paused".to_owned()
    } else if words.is_empty() {
        "StatGlass".to_owned()
    } else {
        words.join(", ")
    };
    Some(TrayItem {
        key: ItemKey::Combined,
        content: TrayContent {
            frame,
            accessibility,
        },
    })
}

/// The fill and words of each bar that is on and whose module is there.
fn bars(source: &Source<'_>) -> Vec<(Option<u16>, String)> {
    BarSettings::MODULES
        .into_iter()
        .filter(|&module| source.settings.menu_bar.bars.get(module) && source.enabled(module))
        .filter(|&module| source.load(module) != Reading::Absent)
        .map(|module| {
            let r = source.shown(source.load(module));
            let fill = r.value().map(|v| px(v, BAR_HEIGHT_PT, source.scale));
            (fill, parts::percent(r, words_name(module)).1)
        })
        .collect()
}

/// `pct` of `range_pt` points, in device pixels.
fn px(pct: f32, range_pt: u32, scale: u32) -> u16 {
    let steps = (range_pt * scale) as f32;
    // Clamped to [0, steps], which fits in u16.
    (pct.clamp(0.0, 100.0) / 100.0 * steps).round() as u16
}
