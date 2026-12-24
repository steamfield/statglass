//! A reading's text in the menu bar and its words for VoiceOver, for the values that
//! appear both as a readout and in an own item.

use statglass_schema::settings::NetworkUnit;

use super::super::format::{pct_text, rate_line, rate_words, watts_text};
use super::super::{DASH, Graph, Reading};

/// Largest percentage VoiceOver says.
const MAX_SPOKEN_PERCENT: f32 = 999.0;

/// A percentage's text and words ("CPU 18 percent").
pub(super) fn percent(r: Reading, word: &str) -> (String, String) {
    match r.value() {
        Some(v) => {
            let spoken = v.clamp(0.0, MAX_SPOKEN_PERCENT).round() as i32;
            (pct_text(v), format!("{word} {spoken} percent"))
        }
        None => missing(word),
    }
}

/// The power draw's text and words ("power 14.8 watts").
pub(super) fn watts(r: Reading) -> (String, String) {
    match r.value() {
        Some(w) => (watts_text(w), format!("power {w:.1} watts")),
        None => missing("power"),
    }
}

/// A dash, and the words for a value that is missing.
pub(super) fn missing(word: &str) -> (String, String) {
    (DASH.into(), format!("{word} no data"))
}

/// Network up over down, in the stacked two-line form. The words are `None` when either
/// direction is missing.
pub(super) fn rates(tx: Reading, rx: Reading, unit: NetworkUnit) -> (Graph, Option<String>) {
    let line = |r: Reading| {
        r.value()
            .map_or_else(|| DASH.into(), |v| rate_line(v, unit))
    };
    let graph = Graph::Rates {
        up: format!("{} \u{2191}", line(tx)),
        down: format!("{} \u{2193}", line(rx)),
    };
    let words = match (tx, rx) {
        (Reading::Value(tx), Reading::Value(rx)) => Some(format!(
            "network up {}, down {}",
            rate_words(tx, unit),
            rate_words(rx, unit)
        )),
        _ => None,
    };
    (graph, words)
}
