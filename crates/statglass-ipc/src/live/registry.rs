//! Window demand, subscription ownership and source replacement.
use super::*;
use std::collections::VecDeque;
use std::sync::MutexGuard;
use tokio::task::JoinHandle;

mod effects;

type VisibilityEmitter = Arc<dyn Fn(&str, bool) + Send + Sync>;

/// Summary-only demand, independent of a host's live/detail channels.
pub trait RecentFeed: Send + Sync + 'static {
    fn set_recent_interest(&self, on: bool);
}
struct StreamSlot {
    id: u32,
    task: JoinHandle<()>,
    procs: Arc<Mutex<Option<ProcessView>>>,
}

struct ProcInterest {
    view: ProcessView,
    /// The stream (page load) it belongs to; `None` from a caller that does not say,
    /// which then counts whatever stream the window has.
    token: Option<u32>,
}

/// One window's state for one host.
struct HostSlot {
    feed: Arc<dyn LiveFeed>,
    stream: Option<StreamSlot>,
    /// The sequence number of the newest `subscribe` for this slot. Only that one
    /// installs its stream; an older one still setting up when a newer one started
    /// aborts its own.
    latest: u64,
    procs: Option<ProcInterest>,
    /// Counted in the engine's detail interest.
    detail_applied: bool,
}

impl HostSlot {
    fn new(feed: Arc<dyn LiveFeed>) -> Self {
        Self {
            feed,
            stream: None,
            latest: 0,
            procs: None,
            detail_applied: false,
        }
    }

    /// The process view in effect: interest whose token matches the current stream.
    fn active_procs(&self) -> Option<&ProcessView> {
        let p = self.procs.as_ref()?;
        match (p.token, &self.stream) {
            (None, _) => Some(&p.view),
            (Some(t), Some(s)) if s.id == t => Some(&p.view),
            _ => None,
        }
    }

    /// Hands the stream its process view and applies detail interest for `visible`.
    fn sync(&mut self, visible: bool) {
        if let Some(s) = &self.stream {
            *s.procs.lock_ok() = self.active_procs().cloned();
        }
        let detail = visible && self.stream.is_some();
        if detail != self.detail_applied {
            self.detail_applied = detail;
        }
    }

    fn release(self) {
        if let Some(s) = self.stream {
            s.task.abort();
        }
    }
}

struct WindowEntry {
    visible: watch::Sender<bool>,
    hosts: HashMap<HostId, HostSlot>,
    visible_now: bool,
    recent: bool,
}

impl WindowEntry {
    fn new() -> Self {
        // Hidden until the window code says otherwise (D-066): a window it forgot to
        // report must not stream unseen.
        Self {
            visible: watch::Sender::new(false),
            hosts: HashMap::new(),
            visible_now: false,
            recent: false,
        }
    }

    fn is_visible(&self) -> bool {
        self.visible_now
    }
}

/// The interest last given to one host's feed: what its visible windows want between them.
#[derive(Default)]
struct AppliedInterest {
    /// The shortest process period, `None` when no window shows processes.
    process_period_ms: Option<u32>,
    network: bool,
    gpu: bool,
    ports: bool,
    detail: bool,
}

#[derive(Default)]
struct Inner {
    windows: HashMap<String, WindowEntry>,
    applied: HashMap<HostId, AppliedInterest>,
    /// Registration owns source identity; None rejects calls racing host removal.
    registered: HashMap<HostId, Option<Arc<dyn LiveFeed>>>,
    /// Numbers `subscribe` calls, registry-wide, so a slot recreated after its window
    /// closed never matches a call that started before.
    next_seq: u64,
    recent_sources: HashMap<HostId, Arc<dyn RecentFeed>>,
    recent_observer: Option<Arc<dyn Fn(bool) + Send + Sync>>,
    effects: VecDeque<Box<dyn FnOnce() + Send>>,
    applying_effects: bool,
}

impl Inner {
    fn window(&mut self, label: &str) -> &mut WindowEntry {
        self.windows
            .entry(label.to_owned())
            .or_insert_with(WindowEntry::new)
    }

    /// Tells `feed`'s host the shortest process period any visible window wants, and
    /// whether any of those windows shows network rates or GPU time.
    fn apply_process_interest(&mut self, feed: &Arc<dyn LiveFeed>) {
        let host = feed.host();
        let mut period = None;
        let mut network = false;
        let mut gpu = false;
        let mut ports = false;
        for v in self
            .windows
            .values()
            .filter(|w| w.is_visible())
            .filter_map(|w| w.hosts.get(&host)?.active_procs())
        {
            let p = v.period_ms.unwrap_or(0);
            period = Some(period.map_or(p, |q: u32| q.min(p)));
            network |= v.network;
            gpu |= v.gpu;
            ports |= v.ports;
        }
        let detail = self
            .windows
            .values()
            .any(|w| w.is_visible() && w.hosts.get(&host).is_some_and(|s| s.detail_applied));
        let applied = self.applied.entry(host).or_default();
        if applied.process_period_ms != period {
            applied.process_period_ms = period;
            feed.set_process_interest(period);
        }
        if applied.network != network {
            applied.network = network;
            feed.set_network_process_interest(network);
        }
        if applied.gpu != gpu {
            applied.gpu = gpu;
            feed.set_gpu_process_interest(gpu);
        }
        if applied.ports != ports {
            applied.ports = ports;
            feed.set_port_process_interest(ports);
        }
        if applied.detail != detail {
            applied.detail = detail;
            feed.set_detail_interest(detail);
        }
    }
}

/// Every live channel and process interest, by window label.
#[derive(Default)]
pub struct LiveRegistry {
    inner: Mutex<Inner>,
    refusals: Option<Arc<dyn RefusalSource>>,
    visibility_emitter: Mutex<Option<VisibilityEmitter>>,
}

impl LiveRegistry {
    /// A registry with no refusal source: its process rows have `refusal: None`.
    pub fn new() -> Self {
        Self::default()
    }

    /// A registry whose process rows carry the refusals supplied for their batch.
    pub fn with_refusals(refusals: Arc<dyn RefusalSource>) -> Self {
        Self {
            refusals: Some(refusals),
            ..Self::default()
        }
    }

    /// Installs the callback told `(window label, visible)` when visibility changes.
    pub fn set_visibility_emitter(&self, emit: impl Fn(&str, bool) + Send + Sync + 'static) {
        *self.visibility_emitter.lock_ok() = Some(Arc::new(emit));
    }

    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock_ok()
    }

    pub fn register_recent_source(&self, host: HostId, source: Arc<dyn RecentFeed>) {
        let mut inner = self.lock();
        let old = inner.recent_sources.insert(host, source);
        if let Some(old) = old {
            inner
                .effects
                .push_back(Box::new(move || old.set_recent_interest(false)));
        }
        inner.queue_recent_interest();
        drop(inner);
        self.apply_effects();
    }

    /// A controller-side poller shares the exact recent-history demand lifetime.
    pub fn observe_hosts_recent_interest(&self, observer: Arc<dyn Fn(bool) + Send + Sync>) {
        let mut inner = self.lock();
        let old = inner.recent_observer.replace(observer);
        if let Some(old) = old {
            inner.effects.push_back(Box::new(move || old(false)));
        }
        inner.queue_recent_interest();
        drop(inner);
        self.apply_effects();
    }

    /// Demand from the Hosts page, gated by native window visibility.
    pub fn set_hosts_recent_interest(&self, label: &str, on: bool) {
        let mut inner = self.lock();
        inner.window(label).recent = on;
        inner.queue_recent_interest();
        drop(inner);
        self.apply_effects();
    }

    /// Native navigation runs even when the outgoing webview cannot clean up its
    /// effects. A new page must acquire its own Hosts demand.
    pub fn page_loading(&self, label: &str) {
        let mut inner = self.lock();
        if let Some(window) = inner.windows.get_mut(label) {
            window.recent = false;
            inner.queue_recent_interest();
            drop(inner);
            self.apply_effects();
        }
    }

    /// Starts (or restarts, after a page reload) the stream for `label` and the feed's
    /// host. If the window is visible, `Caps`, `Status`, the layouts and the recent
    /// backfill are sent before this returns; frames and older history follow from a
    /// task. Process interest tagged with another stream (the page before a reload) ends
    /// here. Must run inside the tokio runtime.
    pub fn subscribe(
        &self,
        label: &str,
        feed: Arc<dyn LiveFeed>,
        sink: Arc<dyn LiveSink>,
        req: LiveRequest,
    ) -> Option<SubscriptionInfo> {
        let host = feed.host();
        let id = sink.id();
        let mut info = SubscriptionInfo {
            host,
            recent_ms: super::RECENT_MS,
            stream: id,
            backfill_start_ms: None,
            backfill_rows: 0,
            earlier_start_ms: None,
            earlier_rows: 0,
        };
        let procs = Arc::new(Mutex::new(None));
        let (seq, mut visible) = {
            let mut inner = self.lock();
            if inner.registered.get(&host).is_some_and(|current| {
                current
                    .as_ref()
                    .is_none_or(|current| !Arc::ptr_eq(current, &feed))
            }) {
                return None;
            }
            inner.next_seq += 1;
            let seq = inner.next_seq;
            let w = inner.window(label);
            let vis = w.is_visible();
            let slot = w
                .hosts
                .entry(host)
                .or_insert_with(|| HostSlot::new(Arc::clone(&feed)));
            slot.latest = seq;
            // A visible window's first status must carry the visible tick, not the
            // background's (D-094): its detail interest goes in before the catch-up.
            if vis && !slot.detail_applied {
                slot.detail_applied = true;
            }
            if let Some(old) = slot.stream.take() {
                old.task.abort();
            }
            if slot
                .procs
                .as_ref()
                .is_some_and(|p| p.token.is_some_and(|t| t != id))
            {
                slot.procs = None;
            }
            let visible = w.visible.subscribe();
            inner.apply_process_interest(&feed);
            (seq, visible)
        };
        let mut stream = Stream::new(
            Arc::clone(&feed),
            sink.clone(),
            req.clone(),
            Arc::clone(&procs),
            self.refusals.clone(),
        );
        let mut sub = None;
        if *visible.borrow_and_update() {
            // Subscribe before reading the ring, so nothing published in between is lost;
            // frames the backfill already covered are skipped by timestamp.
            let s = feed.hub().subscribe();
            match stream.catch_up() {
                Ok(c) => {
                    info.backfill_start_ms = c.first;
                    info.backfill_rows = c.rows;
                    info.earlier_start_ms = c.earlier_start;
                    info.earlier_rows = c.earlier_rows;
                }
                Err(Closed) => {
                    self.cancel_setup(label, host, seq, &feed);
                    return None;
                }
            }
            sub = Some(s);
        }
        let task = tokio::spawn(stream.run(visible, sub));
        let mut inner = self.lock();
        let current = inner.windows.get_mut(label).and_then(|w| {
            let vis = w.is_visible();
            w.hosts
                .get_mut(&host)
                .filter(|slot| slot.latest == seq)
                .map(|slot| (slot, vis))
        });
        match current {
            Some((slot, vis)) => {
                if let Some(old) = slot.stream.replace(StreamSlot { id, task, procs }) {
                    old.task.abort();
                }
                slot.sync(vis);
            }
            // A newer subscribe for this window and host started while this one was
            // setting up (React StrictMode subscribes twice), or the window closed.
            None => {
                task.abort();
                tracing::debug!(%host, label, stream = id, "live channel superseded");
                return None;
            }
        }
        inner.apply_process_interest(&feed);
        tracing::debug!(%host, label, stream = id, "live channel subscribed");
        Some(info)
    }

    fn cancel_setup(&self, label: &str, host: HostId, seq: u64, feed: &Arc<dyn LiveFeed>) {
        let mut inner = self.lock();
        if let Some(w) = inner.windows.get_mut(label)
            && w.hosts.get(&host).is_some_and(|slot| slot.latest == seq)
        {
            if let Some(slot) = w.hosts.remove(&host) {
                slot.release();
            }
            inner.apply_process_interest(feed);
        }
    }

    /// Sets (`Some`) or withdraws (`None`) the process rows `label` wants for the feed's
    /// host. `token` is the stream id from `subscribe_live`: the interest counts only
    /// while that stream is the window's current one, so a reloaded page's interest ends
    /// with it. Without a token it counts for whatever stream the window has.
    pub fn set_process_interest(
        &self,
        label: &str,
        feed: Arc<dyn LiveFeed>,
        view: Option<ProcessView>,
        token: Option<u32>,
    ) {
        let host = feed.host();
        let mut inner = self.lock();
        if inner.registered.get(&host).is_some_and(|current| {
            current
                .as_ref()
                .is_none_or(|current| !Arc::ptr_eq(current, &feed))
        }) {
            return;
        }
        let w = inner.window(label);
        let vis = w.is_visible();
        let slot = w
            .hosts
            .entry(host)
            .or_insert_with(|| HostSlot::new(Arc::clone(&feed)));
        slot.procs = view.map(|view| ProcInterest { view, token });
        slot.sync(vis);
        inner.apply_process_interest(&feed);
    }

    /// The window was shown (`true`) or hidden, minimized or occluded (`false`). Streams
    /// stop receiving while hidden and resume with a backfill of the missed span; process
    /// and detail interest leave the hosts' counts while hidden and return on show.
    ///
    /// On show, detail interest goes in before the streams resume, and the engine has
    /// published the visible tick by then (D-094), so a resumed stream's status never
    /// carries the background's 2 s. On hide the streams stop first.
    pub fn window_visible(&self, label: &str, visible: bool) {
        let mut inner = self.lock();
        let w = inner.window(label);
        let changed = w.visible_now != visible;
        w.visible_now = visible;
        let send = |w: &WindowEntry| {
            w.visible.send_if_modified(|v| {
                let changed = *v != visible;
                *v = visible;
                changed
            });
        };
        if !visible {
            send(w);
        }
        let mut feeds = Vec::with_capacity(w.hosts.len());
        for slot in w.hosts.values_mut() {
            slot.sync(visible);
            feeds.push(Arc::clone(&slot.feed));
        }
        for f in &feeds {
            inner.apply_process_interest(f);
        }
        if visible && let Some(w) = inner.windows.get(label) {
            send(w);
        }
        inner.queue_recent_interest();
        if changed && let Some(emit) = self.visibility_emitter.lock_ok().clone() {
            let label = label.to_owned();
            inner
                .effects
                .push_back(Box::new(move || emit(&label, visible)));
        }
        drop(inner);
        self.apply_effects();
        tracing::debug!(label, visible, "window visibility");
    }

    /// The window is gone: drop its streams and its interest.
    pub fn window_closed(&self, label: &str) {
        let mut inner = self.lock();
        let Some(w) = inner.windows.remove(label) else {
            return;
        };
        let mut feeds = Vec::with_capacity(w.hosts.len());
        for (_, slot) in w.hosts {
            feeds.push(Arc::clone(&slot.feed));
            slot.release();
        }
        for f in &feeds {
            inner.apply_process_interest(f);
        }
        inner.queue_recent_interest();
        drop(inner);
        self.apply_effects();
        tracing::debug!(label, "window closed; live channels dropped");
    }

    /// Release all channels and demand before removing or replacing a source.
    pub fn remove_host(&self, host: HostId) {
        self.replace_host_slots(host, None);
        let mut inner = self.lock();
        if let Some(source) = inner.recent_sources.remove(&host) {
            inner
                .effects
                .push_back(Box::new(move || source.set_recent_interest(false)));
        }
        drop(inner);
        self.apply_effects();
    }

    /// Register the source instance that subsequent subscriptions must use.
    /// Existing channels reconnect through the frontend's normal retry/backfill path.
    pub fn replace_host(&self, feed: Arc<dyn LiveFeed>) {
        self.replace_host_slots(feed.host(), Some(feed));
    }

    fn replace_host_slots(&self, host: HostId, feed: Option<Arc<dyn LiveFeed>>) {
        let mut inner = self.lock();
        let mut old = inner.registered.insert(host, feed).flatten();
        for window in inner.windows.values_mut() {
            if let Some(slot) = window.hosts.remove(&host) {
                old = Some(slot.feed.clone());
                slot.release();
            }
        }
        if let Some(old) = old {
            inner.apply_process_interest(&old);
        }
        inner.applied.remove(&host);
    }

    /// Whether `label` currently counts as visible. Unknown labels do not.
    pub fn is_visible(&self, label: &str) -> bool {
        self.lock()
            .windows
            .get(label)
            .is_some_and(WindowEntry::is_visible)
    }
}

#[cfg(test)]
mod remote_recent_tests {
    use super::*;
    use std::sync::atomic::{AtomicBool, Ordering};
    #[derive(Default)]
    struct Feed(AtomicBool);
    impl RecentFeed for Feed {
        fn set_recent_interest(&self, on: bool) {
            self.0.store(on, Ordering::SeqCst);
        }
    }
    #[test]
    fn remote_recent_demand_does_not_survive_a_webview_reload() {
        let registry = LiveRegistry::new();
        let feed = Arc::new(Feed::default());
        registry.register_recent_source(HostId(Default::default()), feed.clone());
        registry.window_visible("dashboard", true);
        registry.set_hosts_recent_interest("dashboard", true);
        assert!(feed.0.load(Ordering::SeqCst));
        let recent = Arc::new(AtomicBool::new(true));
        let observed = recent.clone();
        registry.observe_hosts_recent_interest(Arc::new(move |on| {
            observed.store(on, Ordering::SeqCst);
        }));
        registry.page_loading("dashboard");
        assert!(
            !recent.load(Ordering::SeqCst),
            "reload also releases controller-side rr demand"
        );
        assert!(
            !feed.0.load(Ordering::SeqCst),
            "a replacement page did not request recent history"
        );
        assert!(
            registry.is_visible("dashboard"),
            "reloading does not hide the native window"
        );
        registry.set_hosts_recent_interest("dashboard", true);
        assert!(
            feed.0.load(Ordering::SeqCst),
            "the replacement Hosts page can acquire demand"
        );
    }
    #[test]
    fn remote_recent_demand_follows_visibility_replacement_and_window_lifetime() {
        let registry = LiveRegistry::new();
        let host = HostId(Default::default());
        let first = Arc::new(Feed::default());
        registry.register_recent_source(host, first.clone());
        registry.set_hosts_recent_interest("dashboard", true);
        assert!(
            !first.0.load(Ordering::SeqCst),
            "unknown windows are hidden"
        );
        registry.window_visible("dashboard", true);
        assert!(first.0.load(Ordering::SeqCst));
        registry.window_visible("dashboard", false);
        assert!(!first.0.load(Ordering::SeqCst));
        registry.window_visible("dashboard", true);
        let next = Arc::new(Feed::default());
        registry.register_recent_source(host, next.clone());
        assert!(!first.0.load(Ordering::SeqCst));
        assert!(next.0.load(Ordering::SeqCst));
        registry.set_hosts_recent_interest("dashboard", false);
        assert!(!next.0.load(Ordering::SeqCst));
        registry.set_hosts_recent_interest("dashboard", true);
        registry.window_closed("dashboard");
        assert!(!next.0.load(Ordering::SeqCst));
        registry.window_visible("dashboard", true);
        assert!(
            !next.0.load(Ordering::SeqCst),
            "a new window has no page demand"
        );
        registry.set_hosts_recent_interest("dashboard", true);
        registry.remove_host(host);
        assert!(!next.0.load(Ordering::SeqCst));
    }
}

#[cfg(test)]
#[path = "visibility_tests.rs"]
mod visibility_tests;
