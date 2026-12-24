//! Scenario hook for the coalition benchmark (`scripts/bench-coalition.sh`, D-067).
//!
//! Only builds with the `bench` feature read `STATGLASS_BENCH_SCENARIO`; every other build
//! compiles [`scenario`] to `None`, so a shipped app has no way in. The benchmark builds
//! its own bundle with the feature and a separate identifier, so it never touches the
//! user's history or settings.
//!
//! - `tray`: nothing opens; the app rests with the tray only.
//! - `popover`: the popover is shown, as a tray click would.
//! - `dashboard:<route>`: the dashboard opens at `<route>` (`/dashboard/overview`).
//!
//! Onboarding is skipped for every scenario, without marking it completed (so the login
//! item is never reconciled either).
//!
//! Two more variables shape a run without touching the bench identity's settings file
//! (D-088; D-073 recorded a run spoiled by a setting left in it):
//!
//! - `STATGLASS_BENCH_PERFORMANCE=1|0`: Performance mode on or off for this launch, in memory.
//! - `STATGLASS_BENCH_BATTERY=1`: the engine sees the Mac on battery, with the battery
//!   slowdown on, so the backed-off case measures on AC.
//! - `STATGLASS_BENCH_NO_MOTION=1`: zero popover motion tokens without changing cadence.
//! - `STATGLASS_BENCH_ACTIONS=window=30d,zoom,wait=6,back`: steps to run once the window
//!   is open (Timeline zooms, range changes, closing the dashboard; [`actions`]).
//! - `STATGLASS_BENCH_WK_FEATURES=AcceleratedDrawingEnabled=1`: WebKit features to
//!   override on every webview, which then reloads (`bench::webkit`).
//! - `STATGLASS_BENCH_WK_DEFAULTS=0`: leave WebKit's own feature defaults in place of
//!   `platform::webkit::DEFAULTS`, for a before/after in the same build.
//! - `STATGLASS_BENCH_EVAL=<js>`: evaluated once in every webview before the actions, to
//!   isolate what a window's memory comes from (strip a layer, swap a style).

use std::time::Duration;

use tauri::AppHandle;

// Without the feature nothing reads the actions; the parser stays compiled and tested.
#[cfg_attr(not(feature = "bench"), allow(dead_code))]
mod actions;
#[cfg(all(feature = "bench", target_os = "macos"))]
mod webkit;

/// How long after setup the scenario's window opens: the popover's webview has to
/// load first.
const OPEN_AFTER: Duration = Duration::from_secs(3);
/// How long after the window opens `STATGLASS_BENCH_ACTIONS` starts: the route loads
/// and draws first.
#[cfg_attr(not(feature = "bench"), allow(dead_code))]
const SETTLE: Duration = Duration::from_secs(5);

// Without the feature nothing constructs a scenario; the type and parser stay compiled
// so the parser is tested in every build.
#[cfg_attr(not(feature = "bench"), allow(dead_code))]
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Scenario {
    Tray,
    Popover,
    Dashboard(String),
}

#[cfg_attr(not(feature = "bench"), allow(dead_code))]
impl Scenario {
    fn parse(s: &str) -> Option<Self> {
        match s {
            "tray" => Some(Self::Tray),
            "popover" => Some(Self::Popover),
            _ => s
                .strip_prefix("dashboard:")
                .map(|route| Self::Dashboard(route.to_owned())),
        }
    }
}

/// The scenario this launch was asked for.
#[cfg(feature = "bench")]
pub fn scenario() -> Option<Scenario> {
    let s = std::env::var("STATGLASS_BENCH_SCENARIO").ok()?;
    let parsed = Scenario::parse(&s);
    if parsed.is_none() {
        tracing::warn!(scenario = %s, "unknown STATGLASS_BENCH_SCENARIO");
    }
    parsed
}

#[cfg(not(feature = "bench"))]
pub fn scenario() -> Option<Scenario> {
    None
}

/// `STATGLASS_BENCH_PERFORMANCE`: Performance mode for this launch, never saved.
#[cfg(feature = "bench")]
pub fn performance_override() -> Option<bool> {
    match std::env::var("STATGLASS_BENCH_PERFORMANCE").ok()?.as_str() {
        "1" => Some(true),
        "0" => Some(false),
        other => {
            tracing::warn!(value = %other, "STATGLASS_BENCH_PERFORMANCE is 1 or 0");
            None
        }
    }
}

#[cfg(not(feature = "bench"))]
pub fn performance_override() -> Option<bool> {
    None
}

/// `STATGLASS_BENCH_BATTERY=1`: report the Mac on battery to the engine.
#[cfg(feature = "bench")]
pub fn force_battery() -> bool {
    std::env::var("STATGLASS_BENCH_BATTERY").is_ok_and(|v| v == "1")
}

#[cfg(not(feature = "bench"))]
pub fn force_battery() -> bool {
    false
}

/// `STATGLASS_BENCH_DEFAULTS=1`: this launch starts from shipped default settings, kept in
/// memory and never saved, so a setting left in the bench identity's file cannot spoil a
/// run (D-073, and again on 2026-10-07). `STATGLASS_BENCH_MENU_BAR=items.cpu=graph,bars.gpu=false`
/// sets menu bar choices (D-102) on top of the defaults. Without the variable, `file` is used.
#[cfg(feature = "bench")]
pub fn settings_file(
    file: Box<dyn crate::settings::SettingsFile>,
) -> Box<dyn crate::settings::SettingsFile> {
    if !std::env::var("STATGLASS_BENCH_DEFAULTS").is_ok_and(|v| v == "1") {
        return file;
    }
    let menu_bar = std::env::var("STATGLASS_BENCH_MENU_BAR").unwrap_or_default();
    let docker_socket = std::env::var("STATGLASS_BENCH_DOCKER_SOCKET").unwrap_or_default();
    let mut defaults = defaults_with(&menu_bar, &docker_socket);
    if let Ok(density) = std::env::var("STATGLASS_BENCH_POPOVER") {
        popover_density(&mut defaults, &density);
    }
    Box::new(MemorySettings(std::sync::Mutex::new(Some(defaults))))
}

#[cfg_attr(not(feature = "bench"), allow(dead_code))]
fn popover_density(value: &mut serde_json::Value, density: &str) {
    if !matches!(density, "expanded" | "compact" | "mixed") {
        return;
    }
    if let Some(cards) = value.get_mut("popover").and_then(|v| v.as_object_mut()) {
        for (module, card) in cards {
            *card = serde_json::Value::String(
                if density == "expanded" || (density == "mixed" && module == "cpu") {
                    "expanded"
                } else {
                    "compact"
                }
                .to_owned(),
            );
        }
    }
}

#[cfg(not(feature = "bench"))]
pub fn settings_file(
    file: Box<dyn crate::settings::SettingsFile>,
) -> Box<dyn crate::settings::SettingsFile> {
    file
}

/// Default settings as stored JSON, with `group.field=value` menu bar pairs applied
/// (`items.cpu=graph`, `readouts.power=true`; serde names, comma separated). A pair that
/// does not parse is skipped with a warning; a mode a module does not offer fails the
/// owner's validation, which falls back to defaults.
#[cfg_attr(not(feature = "bench"), allow(dead_code))]
fn defaults_with(menu_bar: &str, docker_socket: &str) -> serde_json::Value {
    let mut value = serde_json::to_value(statglass_schema::settings::Settings::default())
        .unwrap_or(serde_json::Value::Null);
    if !docker_socket.is_empty() {
        value["docker"]["enabled"] = serde_json::Value::Bool(true);
        value["docker"]["selected_engine"] = serde_json::Value::String(docker_socket.to_owned());
    }
    for pair in menu_bar.split(',').filter(|p| !p.is_empty()) {
        let Some((path, v)) = pair.split_once('=') else {
            tracing::warn!(pair, "STATGLASS_BENCH_MENU_BAR pairs are group.field=value");
            continue;
        };
        let v = match v {
            "true" => serde_json::Value::Bool(true),
            "false" => serde_json::Value::Bool(false),
            mode => serde_json::Value::String(mode.to_owned()),
        };
        let pointer = format!("/menu_bar/{}", path.replace('.', "/"));
        match value.pointer_mut(&pointer) {
            Some(slot) => *slot = v,
            None => tracing::warn!(path, "STATGLASS_BENCH_MENU_BAR: no such field"),
        }
    }
    value
}

/// Settings held in memory for one launch.
#[cfg_attr(not(feature = "bench"), allow(dead_code))]
struct MemorySettings(std::sync::Mutex<Option<serde_json::Value>>);

impl crate::settings::SettingsFile for MemorySettings {
    fn load(&self) -> Option<serde_json::Value> {
        self.0.lock().ok()?.clone()
    }

    fn save(&self, value: serde_json::Value) -> Result<(), String> {
        *self.0.lock().map_err(|e| e.to_string())? = Some(value);
        Ok(())
    }
}

/// `STATGLASS_BENCH_TRAY_COUNTERS_MS`: how often the tray logs its pacing counters (debug
/// level, "tray frames"), so the bench can count drawn frames inside its measured window.
#[cfg(feature = "bench")]
pub fn tray_counters_every() -> Option<std::time::Duration> {
    let ms: u64 = std::env::var("STATGLASS_BENCH_TRAY_COUNTERS_MS")
        .ok()?
        .parse()
        .ok()?;
    Some(std::time::Duration::from_millis(ms.max(1000)))
}

#[cfg(not(feature = "bench"))]
pub fn tray_counters_every() -> Option<std::time::Duration> {
    None
}

/// Power signals that report the Mac on battery and pass everything else through.
#[cfg_attr(not(feature = "bench"), allow(dead_code))]
pub struct ForceBattery(pub Box<dyn statglass_engine::PowerSignals>);

impl statglass_engine::PowerSignals for ForceBattery {
    fn start(&mut self, inbox: statglass_engine::Inbox) {
        self.0.start(inbox);
    }

    fn poll(&mut self) -> statglass_engine::PowerState {
        statglass_engine::PowerState {
            on_battery: true,
            ..self.0.poll()
        }
    }
}

/// Opens what `scenario` needs, after [`OPEN_AFTER`], on the main thread.
pub fn start(app: &AppHandle, scenario: Scenario) {
    tracing::info!(?scenario, "bench scenario");
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(OPEN_AFTER);
        let handle = app.clone();
        let r = app.run_on_main_thread(move || open(&handle, &scenario));
        if let Err(e) = r {
            tracing::warn!("bench scenario: {e}");
        }
        run_actions(&app);
    });
}

/// `STATGLASS_BENCH_ACTIONS` (see [`actions`]), after [`SETTLE`].
#[cfg(feature = "bench")]
fn run_actions(app: &AppHandle) {
    let steps = actions::from_env();
    let script = std::env::var("STATGLASS_BENCH_EVAL").unwrap_or_default();
    let features = std::env::var_os("STATGLASS_BENCH_WK_FEATURES").is_some();
    if steps.is_empty() && script.is_empty() && !features {
        return;
    }
    std::thread::sleep(SETTLE);
    #[cfg(target_os = "macos")]
    if features {
        webkit::apply_from_env(app);
        std::thread::sleep(SETTLE);
    }
    if !script.is_empty() {
        use tauri::Manager;
        for (label, w) in app.webview_windows() {
            match w.eval(&script) {
                Ok(()) => tracing::info!(%label, "bench eval"),
                Err(e) => tracing::warn!(%label, "bench eval: {e}"),
            }
        }
    }
    actions::run(app, &steps);
}

#[cfg(not(feature = "bench"))]
fn run_actions(_app: &AppHandle) {}

/// Whether webviews get `platform::webkit::DEFAULTS`: always, except a bench launch
/// with `STATGLASS_BENCH_WK_DEFAULTS=0`, which measures WebKit's own defaults.
#[cfg_attr(feature = "appstore", allow(dead_code))] // App Store builds set no WebKit features.
pub fn webkit_defaults() -> bool {
    !(cfg!(feature = "bench")
        && std::env::var("STATGLASS_BENCH_WK_DEFAULTS").is_ok_and(|v| v == "0"))
}

fn open(app: &AppHandle, scenario: &Scenario) {
    match scenario {
        Scenario::Tray => {}
        #[cfg(target_os = "macos")]
        Scenario::Popover => {
            crate::popover::toggle(
                app,
                crate::popover::Click {
                    at: std::time::Instant::now(),
                    pointer: None,
                },
                crate::tray::TRAY_ID,
            );
            disable_motion(app);
        }
        #[cfg(not(target_os = "macos"))]
        Scenario::Popover => {}
        Scenario::Dashboard(route) => {
            if let Err(e) = crate::windows::open_dashboard(app, Some(route)) {
                tracing::warn!("bench scenario: opening {route}: {e:?}");
            }
        }
    }
}

/// Diagnostic motion isolation: leave sampling and collector periods unchanged.
#[cfg(all(feature = "bench", target_os = "macos"))]
fn disable_motion(app: &AppHandle) {
    use tauri::Manager;

    if !std::env::var("STATGLASS_BENCH_NO_MOTION").is_ok_and(|v| no_motion(&v)) {
        return;
    }
    let Some(window) = app.get_webview_window("popover") else {
        return;
    };
    match window.eval(
        "for (const token of ['tick','count','fast','entry','enter','stagger','crossfade']) \
         document.documentElement.style.setProperty('--motion-'+token,'0ms')",
    ) {
        Ok(()) => tracing::info!("bench popover motion disabled; cadence unchanged"),
        Err(error) => tracing::warn!(%error, "bench motion override"),
    }
}

#[cfg(all(not(feature = "bench"), target_os = "macos"))]
fn disable_motion(_app: &AppHandle) {}

#[cfg_attr(not(all(feature = "bench", target_os = "macos")), allow(dead_code))]
fn no_motion(value: &str) -> bool {
    cfg!(feature = "bench") && value == "1"
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn motion_diagnostic_requires_bench_feature_and_explicit_opt_in() {
        assert_eq!(no_motion("1"), cfg!(feature = "bench"));
        for value in ["", "0", "true", "false"] {
            assert!(!no_motion(value));
        }
    }

    #[test]
    fn popover_density_changes_only_card_presentation() {
        for density in ["expanded", "compact", "mixed", "invalid", ""] {
            let mut value = defaults_with("", "");
            let original = value.clone();
            popover_density(&mut value, density);
            for (module, card) in value["popover"].as_object().expect("cards") {
                let expanded = density != "compact" && (density != "mixed" || module == "cpu");
                assert_eq!(card, if expanded { "expanded" } else { "compact" });
            }
            value["popover"] = original["popover"].clone();
            assert_eq!(value, original);
        }
    }

    #[test]
    fn parses_the_scenarios_the_script_passes() {
        assert_eq!(Scenario::parse("tray"), Some(Scenario::Tray));
        assert_eq!(Scenario::parse("popover"), Some(Scenario::Popover));
        assert_eq!(
            Scenario::parse("dashboard:/dashboard/processes"),
            Some(Scenario::Dashboard("/dashboard/processes".into()))
        );
        assert_eq!(Scenario::parse("window"), None);
    }

    #[test]
    fn menu_bar_pairs_apply_on_top_of_the_defaults() {
        use statglass_schema::Module;
        use statglass_schema::settings::{ItemMode, Settings};

        let value = defaults_with(
            "items.cpu=graph,items.gpu=graph,bars.gpu=false,readouts.power=true,bogus,items.nope=graph",
            "",
        );
        let s: Settings = serde_json::from_value(value).expect("decodes");
        let d = Settings::default();
        assert_eq!(s.menu_bar.items.get(Module::Cpu), ItemMode::Graph);
        assert_eq!(s.menu_bar.items.get(Module::Gpu), ItemMode::Graph);
        assert_eq!(s.menu_bar.items.memory, d.menu_bar.items.memory);
        assert!(!s.menu_bar.bars.gpu && s.menu_bar.bars.cpu);
        assert!(s.menu_bar.readouts.power && s.menu_bar.readouts.temperature);
        assert_eq!(s.sampling.interval_ms, d.sampling.interval_ms);
    }

    #[test]
    fn docker_bench_override_only_enables_the_selected_engine() {
        use statglass_schema::settings::Settings;
        let mut settings: Settings =
            serde_json::from_value(defaults_with("", "/tmp/benchmark-docker.sock"))
                .expect("decodes");
        assert!(settings.docker.enabled);
        assert_eq!(
            settings.docker.selected_engine.as_deref(),
            Some("/tmp/benchmark-docker.sock")
        );
        settings.docker = Default::default();
        assert_eq!(settings, Settings::default());
    }

    #[cfg(not(feature = "bench"))]
    #[test]
    fn shipped_builds_ignore_the_variable() {
        const CHILD: &str = "STATGLASS_BENCH_TEST_CHILD";
        if std::env::var_os(CHILD).is_some() {
            assert_eq!(
                std::env::var("STATGLASS_BENCH_SCENARIO").as_deref(),
                Ok("tray")
            );
            assert_eq!(scenario(), None);
            return;
        }
        let thread = std::thread::current();
        let output = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", thread.name().unwrap()])
            .env(CHILD, "1")
            .env("STATGLASS_BENCH_SCENARIO", "tray")
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stdout)
        );
        assert!(String::from_utf8_lossy(&output.stdout).contains("1 passed"));
    }
}
