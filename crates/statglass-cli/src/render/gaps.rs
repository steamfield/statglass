//! Gap labels and times shared by history and events.

use statglass_query::GapDto;

use crate::format::Clock;

/// Number of gaps to print before counting the rest.
pub(super) const MAX_GAP_LINES: usize = 5;

/// `gap 14:31 to 14:37: host offline`. A gap within one minute prints seconds, so it
/// never reads `14:31 to 14:31`.
pub(super) fn gap_line(g: &GapDto, clock: &Clock, secs: bool) -> String {
    let secs = secs
        || g.to
            .as_deref()
            .is_some_and(|to| clock.short(to) == clock.short(&g.from));
    let t = |s: &str| {
        if secs {
            clock.short_secs(s)
        } else {
            clock.short(s)
        }
    };
    let to = g.to.as_deref().map_or_else(|| "now (open)".to_owned(), t);
    let module = g
        .module
        .as_ref()
        .map(|m| format!(" ({m} only)"))
        .unwrap_or_default();
    format!(
        "gap {} to {to}: {}{module}\n",
        t(&g.from),
        reason(&g.reason)
    )
}

/// A gap reason in words. An unfamiliar reason is shown as it is; it is still a gap.
pub(super) fn reason(r: &str) -> String {
    match r {
        "source_offline" => "host offline".to_owned(),
        "app_not_running" => "StatGlass not running".to_owned(),
        "not_synced" => "not synced yet".to_owned(),
        "no_data" => "no data recorded".to_owned(),
        "module_disabled" => "module disabled".to_owned(),
        "truncated" => "pruned on the host before it synced".to_owned(),
        "clock_changed" => "clock changed".to_owned(),
        "write_failed" => "write failed".to_owned(),
        "stalled" => "sampling stalled (host awake)".to_owned(),
        other => other.replace('_', " "),
    }
}
