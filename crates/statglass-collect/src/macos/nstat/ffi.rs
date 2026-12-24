//! The NetworkStatistics FFI: symbol loading and the live [`Session`]. Together with
//! [`dict`](super::dict), which reads the dictionaries, this is all of the module's `unsafe`.

use std::collections::HashMap;
use std::ffi::{CStr, c_int, c_void};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};

use block2::{Block, RcBlock};
use core_foundation_sys::dictionary::CFDictionaryRef;
use core_foundation_sys::string::CFStringRef;
use statglass_schema::lock::LockExt;

use super::dict::{Key, Keys, parse_counts, parse_owner, recorded_identity};
use super::ledger::{Ledger, Owner};
use super::{FRAMEWORK, QUERY_TIMEOUT, libproc, network};
use crate::CollectError;
use crate::calls::{self, Api as Calls};
use crate::macos::dispatch::{dispatch_queue_create, dispatch_release, dispatch_sync_f};

type Manager = *mut c_void;
type Source = *mut c_void;
type Queue = *mut c_void;

type AddedBlock = Block<dyn Fn(Source, *mut c_void)>;
/// Counts blocks receive the dictionary as a raw `CFDictionaryRef`, valid for the call.
type DictBlock = Block<dyn Fn(*const c_void)>;
type VoidBlock = Block<dyn Fn()>;
type QueryAll = unsafe extern "C" fn(Manager, &VoidBlock);

/// `NSTAT_FILTER_*` from XNU's `bsd/net/ntstat.h`. The kernel announces no flow on its own;
/// the first update about a flow does, and every update carries its owner.
const SUPPRESS_SRC_ADDED: u64 = 0x10_0000;
/// Every `NSTAT_FILTER_ACCEPT_*` interface property but loopback (`0x2`), local (`0x800`)
/// and non-local (`0x1000`). The kernel reports a flow that has any property listed, so
/// this leaves out only flows over loopback, which the ledger never counts.
const ACCEPT_BUT_LOOPBACK: u64 = 0x1_ffff & !(0x2 | 0x800 | 0x1000);

const TCP_UPDATES: u64 = SUPPRESS_SRC_ADDED | ACCEPT_BUT_LOOPBACK;
/// UDP over loopback is reported: a UDP flow's counts are cumulative over every interface
/// its socket used, so one that moved from loopback to Wi-Fi would first show up with its
/// loopback bytes as new. A TCP connection cannot move off loopback.
const UDP_UPDATES: u64 = SUPPRESS_SRC_ADDED;

/// The entry points for [`Mode::Updates`].
struct Updates {
    add_tcp: unsafe extern "C" fn(Manager, u64) -> c_int,
    add_udp: unsafe extern "C" fn(Manager, u64) -> c_int,
    query_all: QueryAll,
}

/// How a manager learns about flows.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Mode {
    /// The kernel reports counts and owner together, for flows not on loopback.
    Updates,
    /// The kernel announces every flow as it opens and reports counts alone; owners come
    /// from descriptions. Works on every release the module does, at several times the cost.
    Announced,
}

impl Mode {
    /// Checks the framework's answers to adding TCP and UDP flows (1 for success).
    /// `Updates` needs both, because `Announced` can still measure what it could not;
    /// `Announced` is the last resort and measures the half it gets.
    pub(super) fn check_added(self, tcp: c_int, udp: c_int) -> Result<(), CollectError> {
        let ok = match self {
            Mode::Updates => tcp == 1 && udp == 1,
            Mode::Announced => tcp == 1 || udp == 1,
        };
        if ok {
            return Ok(());
        }
        let (call, code) = if tcp == 1 {
            ("NStatManagerAddAllUDP", udp)
        } else {
            ("NStatManagerAddAllTCP", tcp)
        };
        Err(CollectError::Os {
            call,
            code: i64::from(code),
        })
    }
}

/// The framework's entry points, resolved once.
pub(super) struct Api {
    create: unsafe extern "C" fn(*const c_void, Queue, &AddedBlock) -> Manager,
    destroy: unsafe extern "C" fn(Manager),
    add_all_tcp: unsafe extern "C" fn(Manager) -> c_int,
    add_all_udp: unsafe extern "C" fn(Manager) -> c_int,
    query_all: QueryAll,
    query_all_descriptions: QueryAll,
    set_counts: unsafe extern "C" fn(Source, &DictBlock),
    set_description: unsafe extern "C" fn(Source, &DictBlock),
    set_removed: unsafe extern "C" fn(Source, &VoidBlock),
    /// `None` on a release without them.
    updates: Option<Updates>,
    keys: Keys,
}

impl Api {
    /// The cheapest mode this release has the entry points for.
    pub(super) fn best_mode(&self) -> Mode {
        if self.updates.is_some() {
            Mode::Updates
        } else {
            Mode::Announced
        }
    }

    /// Adds every TCP and UDP flow to `manager` as `mode` asks; returns the framework's
    /// answers, 1 for success.
    ///
    /// # Safety
    ///
    /// `manager` is a live manager.
    unsafe fn add_all(&self, manager: Manager, mode: Mode) -> (c_int, c_int) {
        calls::count(Calls::NetStat);
        calls::count(Calls::NetStat);
        // SAFETY: per the caller.
        unsafe {
            match (&self.updates, mode) {
                (Some(u), Mode::Updates) => (
                    (u.add_tcp)(manager, TCP_UPDATES),
                    (u.add_udp)(manager, UDP_UPDATES),
                ),
                _ => ((self.add_all_tcp)(manager), (self.add_all_udp)(manager)),
            }
        }
    }

    /// The call that asks for every flow's counts, and its name.
    fn query_counts(&self, mode: Mode) -> (QueryAll, &'static str) {
        match (&self.updates, mode) {
            (Some(u), Mode::Updates) => (u.query_all, "NStatManagerQueryAllSourcesUpdate"),
            _ => (self.query_all, "NStatManagerQueryAllSources"),
        }
    }
}

/// # Safety
///
/// `T` must be a function pointer type matching the symbol's C signature, or a pointer.
unsafe fn sym<T: Copy>(handle: *mut c_void, name: &CStr) -> Option<T> {
    // SAFETY: `handle` came from dlopen; `name` is NUL-terminated.
    let p = unsafe { libc::dlsym(handle, name.as_ptr()) };
    if p.is_null() {
        return None;
    }
    debug_assert_eq!(size_of::<T>(), size_of::<*mut c_void>());
    // SAFETY: the caller names the type the symbol has; both are pointer-sized.
    Some(unsafe { std::mem::transmute_copy::<*mut c_void, T>(&p) })
}

/// # Safety
///
/// `name` must be an exported `CFStringRef` variable.
unsafe fn key(handle: *mut c_void, name: &CStr) -> Option<Key> {
    // SAFETY: per the caller, the symbol is a `CFStringRef` variable.
    let p: *const CFStringRef = unsafe { sym(handle, name)? };
    // SAFETY: a non-null symbol address points at the variable, which the framework
    // initialised at load.
    let s = unsafe { *p };
    (!s.is_null()).then_some(Key(s))
}

fn load() -> Option<Api> {
    // SAFETY: a NUL-terminated path. The handle is never closed, so every pointer read
    // from it stays valid for the life of the process.
    let h = unsafe { libc::dlopen(FRAMEWORK.as_ptr(), libc::RTLD_LAZY | libc::RTLD_LOCAL) };
    if h.is_null() {
        return None;
    }
    // SAFETY: each type matches the signature verified in the D-081 spike: the functions
    // take the manager or source as an opaque pointer and Objective-C blocks by
    // reference; the keys are `CFStringRef` variables.
    unsafe {
        Some(Api {
            create: sym(h, c"NStatManagerCreate")?,
            destroy: sym(h, c"NStatManagerDestroy")?,
            add_all_tcp: sym(h, c"NStatManagerAddAllTCP")?,
            add_all_udp: sym(h, c"NStatManagerAddAllUDP")?,
            query_all: sym(h, c"NStatManagerQueryAllSources")?,
            query_all_descriptions: sym(h, c"NStatManagerQueryAllSourcesDescriptions")?,
            set_counts: sym(h, c"NStatSourceSetCountsBlock")?,
            set_description: sym(h, c"NStatSourceSetDescriptionBlock")?,
            set_removed: sym(h, c"NStatSourceSetRemovedBlock")?,
            updates: load_updates(h),
            keys: Keys {
                pid: key(h, c"kNStatSrcKeyPID")?,
                rx: key(h, c"kNStatSrcKeyRxBytes")?,
                tx: key(h, c"kNStatSrcKeyTxBytes")?,
                loopback: key(h, c"kNStatSrcKeyInterfaceTypeLoopback")?,
                interface: key(h, c"kNStatSrcKeyInterface")?,
                upid: key(h, c"kNStatSrcKeyUPID"),
                name: key(h, c"kNStatSrcKeyProcessName"),
            },
        })
    }
}

/// # Safety
///
/// `handle` came from `dlopen` of the framework.
unsafe fn load_updates(handle: *mut c_void) -> Option<Updates> {
    // SAFETY: signatures read from the framework's code on macOS 27.2: the filtered calls
    // pass their second argument on as the 64-bit filter; the query matches `query_all`.
    unsafe {
        Some(Updates {
            add_tcp: sym(handle, c"NStatManagerAddAllTCPWithFilter")?,
            add_udp: sym(handle, c"NStatManagerAddAllUDPWithFilter")?,
            query_all: sym(handle, c"NStatManagerQueryAllSourcesUpdate")?,
        })
    }
}

/// The framework, loaded on first use; `None` if anything is missing.
pub(super) fn api() -> Option<&'static Api> {
    static API: OnceLock<Option<Api>> = OnceLock::new();
    API.get_or_init(load).as_ref()
}

/// Resolves a new owner's identity and records it: from the live process when it is
/// still the one that owned the flow, else from what the dictionary recorded. Runs in
/// a framework callback, which arrives about 1.5 to 3 s after a flow opens (and once
/// more as it closes), so the process is usually still alive. Allocates, once per
/// process: the settle path only clones the interned name.
///
/// # Safety
///
/// `dict` is null or a valid CFDictionary for the duration of the call.
unsafe fn identify(
    ledger: &Mutex<Ledger>,
    src: usize,
    owner: Owner,
    dict: CFDictionaryRef,
    keys: &Keys,
) {
    let name = libproc::app_identity(owner.pid, owner.upid)
        // SAFETY: per the caller.
        .or_else(|| unsafe { recorded_identity(dict, keys) });
    ledger
        .lock_ok()
        .identify(src, owner, name.as_deref(), Instant::now());
}

/// The block that learns a flow's owner from its description.
fn on_description(
    ledger: &Arc<Mutex<Ledger>>,
    id: usize,
    keys: Keys,
) -> RcBlock<dyn Fn(*const c_void)> {
    let ledger = Arc::clone(ledger);
    RcBlock::new(move |dict: *const c_void| {
        let dict: CFDictionaryRef = dict.cast();
        // SAFETY: the framework passes a CFDictionary valid for the call.
        let Some(o) = (unsafe { parse_owner(dict, &keys) }) else {
            return;
        };
        let need = ledger.lock_ok().described(id, o.pid, o.upid);
        if let Some(owner) = need {
            // SAFETY: as above.
            unsafe { identify(&ledger, id, owner, dict, &keys) };
        }
    })
}

/// Which interface indexes are reported ([`network::reported_interfaces`]), read before
/// the manager opens so that no query waits for it. One that appears later is looked up
/// once. The kernel hands out indexes in increasing order, so one never comes to mean
/// another interface.
struct Reported(HashMap<u32, bool>);

impl Reported {
    fn get(&mut self, index: u32) -> bool {
        *self
            .0
            .entry(index)
            .or_insert_with(|| network::is_reported_interface(index))
    }
}

/// Completions of the query block, counted. A wait takes the count when its query is
/// issued and returns at the next completion after it, so a completion that never came
/// (or two the framework coalesced) cannot leave every later wait short of a target.
#[derive(Default)]
pub(super) struct Done {
    n: Mutex<u64>,
    cv: Condvar,
}

impl Done {
    /// Called by the completion block.
    pub(super) fn complete(&self) {
        *self.n.lock_ok() += 1;
        self.cv.notify_all();
    }

    /// The count to wait past; take it before issuing the query.
    pub(super) fn mark(&self) -> u64 {
        *self.n.lock_ok()
    }

    /// Waits up to `timeout` for a completion after `mark`. `false` on timeout.
    pub(super) fn wait_past(&self, mark: u64, timeout: Duration) -> bool {
        let deadline = Instant::now() + timeout;
        let mut n = self.n.lock_ok();
        while *n <= mark {
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return false;
            }
            n = self
                .cv
                .wait_timeout(n, left)
                .map_or_else(|e| e.into_inner().0, |(g, _)| g);
        }
        true
    }
}

/// What [`destroy_on_queue`] needs, on the dropping thread's stack.
struct Doomed {
    destroy: unsafe extern "C" fn(Manager),
    manager: Manager,
}

extern "C" fn destroy_on_queue(ctx: *mut c_void) {
    // SAFETY: `ctx` is the `Doomed` that `Session::drop` passes to `dispatch_sync_f`,
    // which returns only after this function has, so the borrow is live throughout.
    let d = unsafe { &*ctx.cast::<Doomed>() };
    // SAFETY: a live manager, destroyed once (see `Session::drop`).
    unsafe { (d.destroy)(d.manager) };
}

/// A live manager: created on the first sample after the interest begins, destroyed on
/// release.
pub(super) struct Session {
    api: &'static Api,
    mode: Mode,
    manager: Manager,
    queue: Queue,
    pub(super) ledger: Arc<Mutex<Ledger>>,
    done: Arc<Done>,
    /// The query completion block, built once and reused for every query.
    on_done: RcBlock<dyn Fn()>,
    /// Kept for the manager's lifetime.
    _on_added: RcBlock<dyn Fn(Source, *mut c_void)>,
}

// SAFETY: the manager and queue are only used from the engine thread that owns the
// collector (the framework calls back on `queue`, touching only the Arc'd state, which is
// Mutex-protected). The blocks are reference counted with atomic Block_copy/Block_release,
// and their captures (Arc, Key, &'static Api) are Send + Sync.
unsafe impl Send for Session {}

impl Session {
    pub(super) fn start(api: &'static Api, mode: Mode) -> Result<Session, CollectError> {
        let ledger = Arc::new(Mutex::new(Ledger::with_room()));
        let done = Arc::new(Done::default());
        let on_done = {
            let done = Arc::clone(&done);
            RcBlock::new(move || done.complete())
        };
        let reported = Arc::new(Mutex::new(Reported(network::reported_interfaces())));
        let on_added = {
            let ledger = Arc::clone(&ledger);
            let keys = api.keys;
            RcBlock::new(move |src: Source, _ctx: *mut c_void| {
                let id = src as usize;
                ledger.lock_ok().added(id);
                let counts = {
                    let ledger = Arc::clone(&ledger);
                    let reported = Arc::clone(&reported);
                    RcBlock::new(move |dict: *const c_void| {
                        let dict: CFDictionaryRef = dict.cast();
                        let is_reported = |i| reported.lock_ok().get(i);
                        // SAFETY: the framework passes a CFDictionary valid for the call.
                        let Some(c) = (unsafe { parse_counts(dict, &keys, is_reported) }) else {
                            return;
                        };
                        let need = ledger.lock_ok().counts(id, c);
                        if let Some(owner) = need {
                            // SAFETY: as above.
                            unsafe { identify(&ledger, id, owner, dict, &keys) };
                        }
                    })
                };
                let removed = {
                    let ledger = Arc::clone(&ledger);
                    RcBlock::new(move || ledger.lock_ok().removed(id))
                };
                // SAFETY: `src` is the live source this callback announces; the framework
                // copies the blocks it keeps.
                unsafe {
                    (api.set_counts)(src, &counts);
                    // The framework builds a dictionary for every description it has a
                    // block for; updates name the owner in the counts already.
                    if mode == Mode::Announced {
                        (api.set_description)(src, &on_description(&ledger, id, keys));
                    }
                    (api.set_removed)(src, &removed);
                }
            })
        };
        // SAFETY: a static NUL-terminated label; a null attribute is a serial queue.
        let queue =
            unsafe { dispatch_queue_create(c"statglass.nstat".as_ptr(), std::ptr::null_mut()) };
        if queue.is_null() {
            return Err(CollectError::Os {
                call: "dispatch_queue_create",
                code: 0,
            });
        }
        calls::count(Calls::NetStat);
        // SAFETY: default allocator (null), a valid queue and a heap block.
        let manager = unsafe { (api.create)(std::ptr::null(), queue, &on_added) };
        if manager.is_null() {
            // SAFETY: we own the one reference from dispatch_queue_create.
            unsafe { dispatch_release(queue) };
            return Err(CollectError::Os {
                call: "NStatManagerCreate",
                code: 0,
            });
        }
        let session = Session {
            api,
            mode,
            manager,
            queue,
            ledger,
            done,
            on_done,
            _on_added: on_added,
        };
        // SAFETY: a live manager.
        let (tcp, udp) = unsafe { api.add_all(manager, mode) };
        // On an error, dropping the session destroys the manager.
        mode.check_added(tcp, udp)?;
        Ok(session)
    }

    pub(super) fn mode(&self) -> Mode {
        self.mode
    }

    /// Queries every source's counts (or, with `describe`, its description) and waits
    /// for the completion.
    pub(super) fn query(&self, describe: bool) -> Result<(), CollectError> {
        calls::count(Calls::NetStat);
        let (f, call) = if describe {
            (
                self.api.query_all_descriptions,
                "NStatManagerQueryAllSourcesDescriptions",
            )
        } else {
            self.api.query_counts(self.mode)
        };
        let mark = self.done.mark();
        // SAFETY: a live manager and a heap block the framework copies.
        unsafe { f(self.manager, &self.on_done) };
        if self.done.wait_past(mark, QUERY_TIMEOUT) {
            Ok(())
        } else {
            Err(CollectError::Timeout { call })
        }
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        calls::count(Calls::NetStat);
        let doomed = Doomed {
            destroy: self.api.destroy,
            manager: self.manager,
        };
        // SAFETY: ordering. The framework runs every callback (added, counts,
        // description, removed, query completion) on `queue`, which is serial. Running
        // the destroy as a block on that queue means the callbacks already queued run
        // first, and none runs while it does, so an added block never calls
        // `NStatSourceSet*Block` on a source of a destroyed manager. `dispatch_sync_f`
        // returns after the destroy, so `doomed` outlives its use. This thread is never
        // on `queue` (only framework callbacks are), so the sync cannot deadlock on
        // itself, and the callbacks take only the ledger and completion mutexes, which
        // nothing holds while dropping. The manager is live and destroyed once.
        unsafe {
            dispatch_sync_f(
                self.queue,
                (&raw const doomed).cast_mut().cast(),
                destroy_on_queue,
            );
        }
        // SAFETY: after the destroy; we own the one reference from
        // dispatch_queue_create, and libdispatch keeps the queue until anything still
        // pending on it has run.
        unsafe { dispatch_release(self.queue) };
    }
}
