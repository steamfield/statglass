//! The modules' own status items (D-080), one function per kind: a labelled value or the
//! module's graph.

use statglass_schema::Module;
use statglass_schema::settings::ItemMode;

use super::super::format::{rate_text, rate_words, words_name};
use super::super::{
    BOX_FILL_PT, CORE_HEIGHT_PT, Graph, ItemKey, Labeled, Reading, Ring, SPARK_RANGE_PT,
    TrayContent, TrayFrame, TrayItem,
};
use super::{Source, parts, px};

/// Every own item that is on and whose series the host has, in module order.
pub(super) fn build(source: &Source<'_>) -> Vec<TrayItem> {
    let r = source.readings;
    [
        load(source, Module::Cpu, "CPU"),
        load(source, Module::Gpu, "GPU"),
        load(source, Module::Memory, "MEM"),
        power(source),
        throughput(source, Module::Network, r.net_bps, "NET"),
        throughput(source, Module::Disk, r.disk_bps, "DSK"),
        battery(source),
    ]
    .into_iter()
    .flatten()
    .collect()
}

/// `module`'s own item mode, `Off` when the module is switched off.
fn mode(source: &Source<'_>, module: Module) -> ItemMode {
    if source.enabled(module) {
        source.settings.menu_bar.items.get(module)
    } else {
        ItemMode::Off
    }
}

/// CPU, GPU or Memory: the percentage, or the graph the module draws.
fn load(source: &Source<'_>, module: Module, label: &'static str) -> Option<TrayItem> {
    let reading = source.load(module);
    let mode = mode(source, module);
    if reading == Reading::Absent || mode == ItemMode::Off {
        return None;
    }
    let r = source.shown(reading);
    let (text, words) = parts::percent(r, words_name(module));
    let graph = match (mode, module) {
        (ItemMode::Graph, Module::Cpu) => Graph::Spark {
            label,
            points: ring_px(source, &source.history.cpu, SPARK_RANGE_PT),
        },
        (ItemMode::Graph, Module::Gpu) => Graph::Hist {
            label,
            bars: ring_px(source, &source.history.gpu, BOX_FILL_PT),
        },
        (ItemMode::Graph, _) => Graph::Gauge {
            label,
            fill: r.value().map(|v| px(v, BOX_FILL_PT, source.scale)),
            text,
        },
        (ItemMode::Cores, _) if !source.readings.cores.is_empty() => Graph::Cores {
            label,
            clusters: core_bars(source),
        },
        // Value, or Cores on a host without per-core series: the value is still worth an
        // item.
        _ => return Some(value_item(source, module, Labeled { label, text }, words)),
    };
    Some(graph_item(source, module, graph, words))
}

fn power(source: &Source<'_>) -> Option<TrayItem> {
    let reading = source.readings.watts;
    if reading == Reading::Absent || mode(source, Module::Power) != ItemMode::Value {
        return None;
    }
    let (text, words) = parts::watts(source.shown(reading));
    let value = Labeled { label: "PWR", text };
    Some(value_item(source, Module::Power, value, words))
}

fn battery(source: &Source<'_>) -> Option<TrayItem> {
    let reading = source.readings.battery;
    if reading == Reading::Absent || mode(source, Module::Battery) != ItemMode::Value {
        return None;
    }
    let (text, words) = parts::percent(source.shown(reading), "battery");
    let value = Labeled { label: "BAT", text };
    Some(value_item(source, Module::Battery, value, words))
}

/// Network or Disk: both directions as one rate, or the network's two stacked lines.
fn throughput(
    source: &Source<'_>,
    module: Module,
    total: Reading,
    label: &'static str,
) -> Option<TrayItem> {
    let mode = mode(source, module);
    if total == Reading::Absent || mode == ItemMode::Off {
        return None;
    }
    let unit = source.settings.units.network;
    let word = words_name(module);
    let (text, words) = match source.shown(total).value() {
        Some(v) => (
            rate_text(v, unit),
            format!("{word} {}", rate_words(v, unit)),
        ),
        None => parts::missing(word),
    };
    if mode != ItemMode::Graph {
        return Some(value_item(source, module, Labeled { label, text }, words));
    }
    let (graph, direction_words) = parts::rates(
        source.shown(source.readings.net_tx_bps),
        source.shown(source.readings.net_rx_bps),
        unit,
    );
    let words = direction_words.unwrap_or(words);
    Some(graph_item(source, module, graph, words))
}

/// `ring`'s slots in device pixels of `range_pt` points; all gaps while paused.
fn ring_px(source: &Source<'_>, ring: &Ring, range_pt: u32) -> Vec<Option<u16>> {
    ring.slots()
        .map(|v| v.filter(|_| !source.paused))
        .map(|v| v.map(|v| px(v, range_pt, source.scale)))
        .collect()
}

/// One bar per core, by core kind. Any load shows at least 1 pt.
fn core_bars(source: &Source<'_>) -> Vec<Vec<Option<u16>>> {
    let min = u16::try_from(source.scale).unwrap_or(1);
    let bar = |&core: &Reading| {
        source
            .shown(core)
            .value()
            .map(|v| px(v, CORE_HEIGHT_PT, source.scale).max(min))
    };
    source
        .readings
        .cores
        .iter()
        .map(|kind| kind.iter().map(bar).collect())
        .collect()
}

fn value_item(source: &Source<'_>, module: Module, value: Labeled, words: String) -> TrayItem {
    let mut frame = TrayFrame::empty(source.scale);
    frame.values.push(value);
    item(source, module, frame, words)
}

fn graph_item(source: &Source<'_>, module: Module, graph: Graph, words: String) -> TrayItem {
    let mut frame = TrayFrame::empty(source.scale);
    frame.graphs.push(graph);
    item(source, module, frame, words)
}

fn item(source: &Source<'_>, module: Module, frame: TrayFrame, words: String) -> TrayItem {
    let accessibility = if source.paused {
        format!("StatGlass {}, sampling paused", words_name(module))
    } else {
        words
    };
    TrayItem {
        key: ItemKey::Own(module),
        content: TrayContent {
            frame,
            accessibility,
        },
    }
}
