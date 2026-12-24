//! The tray loop driven event by event at chosen times, against a menu bar that records
//! what it was asked to show.

use std::cell::Cell;
use std::collections::BTreeSet;
use std::sync::Arc;

use statglass_engine::FrameLayout;
use statglass_schema::docker::{DockerAggregate, DockerStatus};
use statglass_schema::settings::ItemMode;
use statglass_schema::{Module, SeriesKey};

use super::super::model::{Graph, ItemKey, REDRAW_PERIOD, RETRY_AFTER, SPARK_SAMPLES, TrayContent};
use super::*;

const SECOND: Duration = Duration::from_secs(1);

/// A menu bar in memory.
#[derive(Default)]
struct FakeShell {
    settings: Arc<Settings>,
    settings_reads: Cell<u32>,
    /// macOS refuses to create any status item.
    refuse: bool,
    /// AppKit takes no image, so an item keeps the one it had.
    refuse_draws: bool,
    on_screen: BTreeSet<ItemKey>,
    /// Everything drawn, oldest first.
    drawn: Vec<(ItemKey, TrayContent)>,
    pause_checked: Cell<bool>,
}

impl Shell for FakeShell {
    fn settings(&self) -> Arc<Settings> {
        self.settings_reads.set(self.settings_reads.get() + 1);
        Arc::clone(&self.settings)
    }
    fn containers(&self) -> Option<(DockerStatus, DockerAggregate)> {
        let aggregate = DockerAggregate {
            running: 2,
            total: 5,
            ..DockerAggregate::default()
        };
        Some((DockerStatus::Connected, aggregate))
    }
    fn show_paused(&self, paused: bool) {
        self.pause_checked.set(paused);
    }
    fn create(&mut self, key: ItemKey) -> anyhow::Result<()> {
        anyhow::ensure!(!self.refuse, "refused");
        self.on_screen.insert(key);
        Ok(())
    }
    fn remove(&mut self, key: ItemKey) {
        self.on_screen.remove(&key);
    }
    fn draw(&mut self, key: ItemKey, content: TrayContent) -> bool {
        if !self.refuse_draws {
            self.drawn.push((key, content));
        }
        !self.refuse_draws
    }
}

/// A started loop under settings changed by `edit`, with the first draws forgotten.
fn started(edit: impl FnOnce(&mut Settings), now: Instant) -> TrayLoop<FakeShell> {
    let mut settings = Settings::default();
    edit(&mut settings);
    let shell = FakeShell {
        settings: Arc::new(settings),
        ..FakeShell::default()
    };
    let mut tray = TrayLoop::new(shell, None, 1, EngineStatus::default(), now);
    tray.start(now).unwrap();
    tray.shell.drawn.clear();
    tray
}

fn change_settings(tray: &mut TrayLoop<FakeShell>, edit: impl FnOnce(&mut Settings)) {
    edit(Arc::make_mut(&mut tray.shell.settings));
}

/// CPU as a sparkline of its own, and nothing in the combined item, so it goes away.
fn only_cpu_graph(s: &mut Settings) {
    s.menu_bar.bars.cpu = false;
    s.menu_bar.bars.gpu = false;
    s.menu_bar.bars.memory = false;
    s.menu_bar.readouts.temperature = false;
    s.menu_bar.items.cpu = ItemMode::Graph;
}

fn cpu_frame(cpu: f32) -> BusMsg {
    let layout = FrameLayout {
        layout_no: 1,
        series: Arc::from([SeriesKey::parse("cpu.total").unwrap()]),
    };
    BusMsg::Frame(Arc::new(LiveFrame {
        ts_ms: 0,
        interval_ms: 1000,
        layout: Arc::new(layout),
        timeline: 0,
        values: Arc::from([cpu]),
        held: Arc::from([cpu]),
        holds: Arc::from([2500]),
    }))
}

fn status(edit: impl FnOnce(&mut EngineStatus)) -> BusMsg {
    let mut status = EngineStatus::default();
    edit(&mut status);
    BusMsg::Status(status)
}

fn display_idle() -> BusMsg {
    status(|s| s.display_idle = true)
}

/// The words of everything drawn since the last call.
fn take_drawn(tray: &mut TrayLoop<FakeShell>) -> Vec<String> {
    let drawn = std::mem::take(&mut tray.shell.drawn);
    drawn.into_iter().map(|(_, c)| c.accessibility).collect()
}

/// How many samples the newest drawn sparkline shows.
fn samples_drawn(tray: &TrayLoop<FakeShell>) -> usize {
    let (key, content) = tray.shell.drawn.last().expect("a drawn item");
    assert_eq!(*key, ItemKey::Own(Module::Cpu));
    match content.frame.graphs.as_slice() {
        [Graph::Spark { points, .. }] => {
            assert_eq!(points.len(), SPARK_SAMPLES);
            points.iter().flatten().count()
        }
        other => panic!("not one sparkline: {other:?}"),
    }
}

#[test]
fn the_graph_starts_again_after_the_display_was_idle() {
    let t0 = Instant::now();
    let mut tray = started(only_cpu_graph, t0);
    for i in 1..=3 {
        tray.on_message(cpu_frame(10.0 * i as f32), t0 + REDRAW_PERIOD * i);
    }
    assert_eq!(samples_drawn(&tray), 3);

    let idle_at = t0 + REDRAW_PERIOD * 4;
    tray.on_message(display_idle(), idle_at);
    tray.on_message(cpu_frame(50.0), idle_at + SECOND);
    tray.on_message(status(|_| {}), idle_at + SECOND * 2);
    tray.on_message(cpu_frame(60.0), idle_at + SECOND * 4);
    assert_eq!(
        samples_drawn(&tray),
        1,
        "only the sample taken since the wake"
    );
}

#[test]
fn a_held_frame_is_not_drawn_while_the_display_is_idle() {
    let t0 = Instant::now();
    let mut tray = started(only_cpu_graph, t0);
    let drawn_at = t0 + REDRAW_PERIOD;
    tray.on_message(cpu_frame(10.0), drawn_at);
    assert_eq!(take_drawn(&mut tray), ["CPU 10 percent"]);
    tray.on_message(cpu_frame(20.0), drawn_at + SECOND);
    assert!(take_drawn(&mut tray).is_empty(), "inside the redraw period");
    assert!(
        tray.deadline().is_some(),
        "a held frame waits for the timer"
    );

    tray.on_message(display_idle(), drawn_at + SECOND);
    assert_eq!(tray.deadline(), None);
    tray.on_timer(drawn_at + REDRAW_PERIOD * 2);
    tray.on_message(cpu_frame(30.0), drawn_at + REDRAW_PERIOD * 3);
    assert!(take_drawn(&mut tray).is_empty());
}

#[test]
fn a_held_frame_draws_when_its_timer_fires() {
    let t0 = Instant::now();
    let mut tray = started(only_cpu_graph, t0);
    let drawn_at = t0 + REDRAW_PERIOD;
    tray.on_message(cpu_frame(10.0), drawn_at);
    tray.on_message(cpu_frame(20.0), drawn_at + SECOND);
    take_drawn(&mut tray);

    let deadline = tray.deadline().expect("a held frame");
    tray.on_timer(deadline);
    assert_eq!(take_drawn(&mut tray), ["CPU 20 percent"]);
    assert_eq!(tray.deadline(), None);
}

/// An equal frame is normally skipped as already on screen.
#[test]
fn a_frame_that_could_not_be_drawn_is_drawn_again_when_it_comes_back() {
    let t0 = Instant::now();
    let mut tray = started(|_| {}, t0);
    tray.shell.refuse_draws = true;
    tray.on_message(cpu_frame(10.0), t0 + REDRAW_PERIOD);
    tray.shell.refuse_draws = false;
    tray.on_message(cpu_frame(10.0), t0 + REDRAW_PERIOD * 2);
    assert_eq!(take_drawn(&mut tray).len(), 1);
    tray.on_message(cpu_frame(10.0), t0 + REDRAW_PERIOD * 3);
    assert!(take_drawn(&mut tray).is_empty(), "now it is on screen");
}

#[test]
fn pausing_draws_at_once_and_clears_the_graph() {
    let t0 = Instant::now();
    let mut tray = started(only_cpu_graph, t0);
    let drawn_at = t0 + REDRAW_PERIOD;
    tray.on_message(cpu_frame(10.0), drawn_at);
    take_drawn(&mut tray);

    let paused_at = drawn_at + Duration::from_millis(100);
    tray.on_message(status(|s| s.paused = true), paused_at);
    assert!(tray.shell.pause_checked.get(), "the menu item is checked");
    assert_eq!(samples_drawn(&tray), 0);
    assert_eq!(take_drawn(&mut tray), ["StatGlass CPU, sampling paused"]);

    tray.on_message(status(|_| {}), paused_at + SECOND);
    assert!(!tray.shell.pause_checked.get());
    tray.on_message(cpu_frame(40.0), paused_at + SECOND + REDRAW_PERIOD);
    assert_eq!(samples_drawn(&tray), 1, "nothing from before the pause");
}

#[test]
fn a_settings_change_applies_at_once_even_while_paused() {
    let t0 = Instant::now();
    let mut tray = started(only_cpu_graph, t0);
    tray.on_message(cpu_frame(10.0), t0 + REDRAW_PERIOD);
    tray.on_message(status(|s| s.paused = true), t0 + REDRAW_PERIOD);
    assert_eq!(
        tray.shell.on_screen,
        BTreeSet::from([ItemKey::Own(Module::Cpu)])
    );

    let changed_at = t0 + REDRAW_PERIOD + Duration::from_millis(100);
    change_settings(&mut tray, |s| {
        s.docker.enabled = true;
        s.docker.show_tray_count = true;
    });
    take_drawn(&mut tray);
    tray.on_settings_changed(changed_at);
    assert_eq!(
        tray.shell.on_screen,
        BTreeSet::from([ItemKey::Docker, ItemKey::Own(Module::Cpu)])
    );
    assert_eq!(take_drawn(&mut tray), ["Containers, 2 running of 5 total"]);

    change_settings(&mut tray, |s| {
        s.docker.show_tray_count = false;
        s.general.show_menu_bar = false;
    });
    tray.on_settings_changed(changed_at + SECOND);
    assert!(tray.shell.on_screen.is_empty());
}

#[test]
fn a_frame_with_the_menu_bar_off_leaves_no_sample_behind() {
    let t0 = Instant::now();
    let mut tray = started(
        |s| {
            only_cpu_graph(s);
            s.general.show_menu_bar = false;
        },
        t0,
    );
    tray.on_message(cpu_frame(10.0), t0 + REDRAW_PERIOD);
    assert!(tray.shell.on_screen.is_empty());

    change_settings(&mut tray, |s| s.general.show_menu_bar = true);
    tray.on_settings_changed(t0 + REDRAW_PERIOD * 2);
    tray.on_message(cpu_frame(20.0), t0 + REDRAW_PERIOD * 3);
    assert_eq!(samples_drawn(&tray), 1);
}

#[test]
fn an_item_that_could_not_be_created_is_tried_again_unless_the_display_is_idle() {
    let t0 = Instant::now();
    let mut tray = started(only_cpu_graph, t0);
    tray.on_message(cpu_frame(10.0), t0 + REDRAW_PERIOD);
    tray.shell.refuse = true;
    change_settings(&mut tray, |s| s.menu_bar.items.cpu = ItemMode::Off);
    let failed_at = t0 + REDRAW_PERIOD * 2;
    tray.on_settings_changed(failed_at);
    assert!(tray.shell.on_screen.is_empty());
    assert_eq!(tray.deadline(), Some(failed_at + RETRY_AFTER));

    tray.shell.refuse = false;
    tray.on_message(display_idle(), failed_at + SECOND);
    assert_eq!(tray.deadline(), None);
    tray.on_timer(failed_at + RETRY_AFTER);
    assert!(tray.shell.on_screen.is_empty(), "nothing while idle");

    let woke_at = failed_at + RETRY_AFTER + SECOND;
    tray.on_message(status(|_| {}), woke_at);
    assert_eq!(tray.deadline(), Some(woke_at), "due as soon as it wakes");
    tray.on_timer(woke_at);
    assert_eq!(tray.shell.on_screen, BTreeSet::from([ItemKey::Combined]));
}

#[test]
fn starting_fails_only_when_the_menu_bar_is_on_and_no_item_can_be_created() {
    let now = Instant::now();
    let start = |show_menu_bar: bool| {
        let mut settings = Settings::default();
        settings.general.show_menu_bar = show_menu_bar;
        let shell = FakeShell {
            settings: Arc::new(settings),
            refuse: true,
            ..FakeShell::default()
        };
        TrayLoop::new(shell, None, 1, EngineStatus::default(), now).start(now)
    };
    assert!(start(true).is_err());
    assert!(start(false).is_ok());
}

/// A frame arrives every second or two for as long as the app runs, so one that draws
/// reads the settings once, and one that cannot draw does not read them at all.
#[test]
fn an_event_reads_the_settings_at_most_once() {
    let t0 = Instant::now();
    let mut tray = started(only_cpu_graph, t0);
    let reads = |tray: &TrayLoop<FakeShell>| tray.shell.settings_reads.replace(0);
    reads(&tray);

    tray.on_message(cpu_frame(10.0), t0 + REDRAW_PERIOD);
    assert_eq!(reads(&tray), 1, "a frame");
    tray.on_settings_changed(t0 + REDRAW_PERIOD);
    assert_eq!(reads(&tray), 1, "a settings change");
    tray.on_message(status(|s| s.paused = true), t0 + REDRAW_PERIOD);
    assert_eq!(reads(&tray), 1, "a pause");
    tray.on_message(display_idle(), t0 + REDRAW_PERIOD);
    reads(&tray);
    tray.on_message(cpu_frame(20.0), t0 + REDRAW_PERIOD * 2);
    assert_eq!(reads(&tray), 0, "a frame while the display is idle");
}

/// The loop itself: what the bus carries reaches the menu bar, and the loop ends when the
/// bus closes.
#[tokio::test(start_paused = true)]
async fn messages_on_the_bus_reach_the_menu_bar_until_it_closes() {
    let mut tray = started(only_cpu_graph, Instant::now());
    let bus = statglass_engine::Bus::default();
    let subscriber = bus.subscribe();
    bus.publish(cpu_frame(10.0));
    bus.publish(status(|s| s.paused = true));
    drop(bus);

    follow(&mut tray, subscriber, &Notify::new()).await;
    let last = take_drawn(&mut tray).pop();
    assert_eq!(last.as_deref(), Some("StatGlass CPU, sampling paused"));
}
