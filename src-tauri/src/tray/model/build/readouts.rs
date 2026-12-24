//! The combined item's readouts after the bars (D-102), one function per kind.

use statglass_schema::settings::Readout;

use super::super::format::{temp_text, words_name};
use super::super::{Glyph, Marker, Reading, ReadoutFrame};
use super::{Source, parts};

/// The readouts that are on and whose series the host has, in [`Readout::ALL`] order, each
/// with its words.
pub(super) fn build(source: &Source<'_>) -> Vec<(ReadoutFrame, String)> {
    Readout::ALL
        .into_iter()
        .filter(|&r| source.settings.menu_bar.readouts.get(r) && source.enabled(r.module()))
        .filter(|&r| reading(source, r) != Reading::Absent)
        .map(|r| draw(source, r))
        .collect()
}

/// The reading that decides whether `readout` is there at all.
fn reading(source: &Source<'_>, readout: Readout) -> Reading {
    let r = source.readings;
    match readout {
        Readout::Cpu => r.cpu,
        Readout::Gpu => r.gpu,
        Readout::Memory => r.mem,
        Readout::Temperature => r.temp_c,
        Readout::Power => r.watts,
        Readout::Network => r.net_bps,
        Readout::Disk => r.disk_used_pct,
        Readout::Battery => r.battery,
    }
}

fn draw(source: &Source<'_>, readout: Readout) -> (ReadoutFrame, String) {
    let r = source.shown(reading(source, readout));
    match readout {
        Readout::Cpu => percentage(r, readout, "CPU"),
        Readout::Gpu => percentage(r, readout, "GPU"),
        Readout::Memory => percentage(r, readout, "MEM"),
        Readout::Battery => percentage(r, readout, "BAT"),
        Readout::Temperature => temperature(source, r),
        Readout::Power => power(r),
        Readout::Network => network(source),
        Readout::Disk => disk_used(r),
    }
}

fn percentage(r: Reading, readout: Readout, label: &'static str) -> (ReadoutFrame, String) {
    let (text, words) = parts::percent(r, words_name(readout.module()));
    (ReadoutFrame::marked(Marker::Label(label), text), words)
}

fn temperature(source: &Source<'_>, r: Reading) -> (ReadoutFrame, String) {
    let (text, words) = match r.value() {
        Some(c) => {
            let text = temp_text(c, source.settings.units.temperature);
            let words = format!("temperature {} degrees", text.trim_end_matches('°'));
            (text, words)
        }
        None => parts::missing("temperature"),
    };
    // The degree sign says what it is: no marker (D-102).
    (ReadoutFrame::marked(Marker::None, text), words)
}

fn power(r: Reading) -> (ReadoutFrame, String) {
    let (text, words) = parts::watts(r);
    (
        ReadoutFrame::marked(Marker::Glyph(Glyph::Bolt), text),
        words,
    )
}

/// Each direction on its own line, so one that is missing leaves the other shown.
fn network(source: &Source<'_>) -> (ReadoutFrame, String) {
    let (graph, words) = parts::rates(
        source.shown(source.readings.net_tx_bps),
        source.shown(source.readings.net_rx_bps),
        source.settings.units.network,
    );
    let words = words.unwrap_or_else(|| parts::missing("network").1);
    (ReadoutFrame::Graph(graph), words)
}

fn disk_used(r: Reading) -> (ReadoutFrame, String) {
    let (text, words) = parts::percent(r, "disk");
    let words = match r.value() {
        Some(_) => format!("{words} used"),
        None => words,
    };
    (
        ReadoutFrame::marked(Marker::Glyph(Glyph::Drive), text),
        words,
    )
}
