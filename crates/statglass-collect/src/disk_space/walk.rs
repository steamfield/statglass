//! The parallel walk: a shared stack of folders that any worker takes from, so one
//! dominant folder (a home folder) spreads across every worker. Metadata only: no file is
//! opened, symlinks are not followed, and the walk stays on the root's device.
use std::collections::{BinaryHeap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Condvar, Mutex};

use statglass_schema::lock::LockExt;

use super::Identity;
use super::developer::{Context, Index};
use super::hidden::Denied;
use super::tree::{FileEntry, NodeId, Tree};

/// Largest files a report lists.
pub const LARGEST_FILES: usize = 50;
/// Unreadable folders a report names.
pub const UNREADABLE_PATHS: usize = 50;

/// One folder's entries. Reused across listings to keep allocations down.
#[derive(Default)]
pub struct Listing {
    pub dirs: Vec<(Box<str>, u64)>,
    pub incomplete: bool,
    has_links: bool,
    pub(crate) identity: Option<Identity>,
    pub files: Vec<ListedFile>,
}

pub struct ListedFile {
    pub name: Box<str>,
    pub regular: bool,
    /// Allocated bytes.
    pub bytes: u64,
    /// The inode, for a file with more than one hard link (counted once).
    pub linked: Option<u64>,
}

#[derive(Debug, PartialEq, Eq)]
pub enum ListError {
    /// The account has no permission to read it.
    Denied,
    /// It vanished, or reading it failed for another reason. On a Mac, a refusal too.
    Unreadable,
    /// A mount point: another volume, not walked.
    OtherDevice,
}

/// Reads one folder. Implementations are per platform; `dev` is the root's device.
pub trait Lister: Send {
    fn list(&mut self, dir: &Path, dev: u64, out: &mut Listing) -> Result<(), ListError>;
}

type Child = (Box<str>, (PathBuf, Option<Context>));

struct Job {
    id: NodeId,
    context: Option<Context>,
    path: PathBuf,
}

/// The file whose presence marks a folder as a cache its app can rebuild.
const CACHE_TAG: &str = "CACHEDIR.TAG";

/// Whether the listing has a regular file named [`CACHE_TAG`]. Matches by name; opens nothing.
fn has_cache_tag(listing: &Listing) -> bool {
    listing
        .files
        .iter()
        .any(|file| file.regular && &*file.name == CACHE_TAG)
}

#[derive(PartialEq, Eq, PartialOrd, Ord)]
pub(crate) struct Largest {
    pub bytes: u64,
    pub path: PathBuf,
}

pub(crate) struct Walk {
    pub root: PathBuf,
    pub dev: u64,
    /// Root-relative paths not entered (privacy-protected locations).
    pub skip: HashSet<PathBuf>,
    pub tree: Mutex<Tree>,
    pub index: Option<Mutex<Index>>,
    queue: Mutex<(Vec<Job>, usize)>,
    wake: Condvar,
    pub cancelled: AtomicBool,
    pub items: AtomicU64,
    pub measured: AtomicU64,
    pub current: Mutex<PathBuf>,
    links: Mutex<HashSet<u64>>,
    /// Min-heap of the largest files, by `Reverse`.
    largest: Mutex<BinaryHeap<std::cmp::Reverse<Largest>>>,
    largest_floor: AtomicU64,
    pub unreadable: Mutex<(u32, Vec<PathBuf>)>,
    /// Set when the report says what the scan's account couldn't read.
    pub denied: Option<Mutex<Denied>>,
}

impl Walk {
    pub fn new(
        root: PathBuf,
        dev: u64,
        skip: HashSet<PathBuf>,
        name: &str,
        min_bytes: u64,
        local: Option<Identity>,
    ) -> Self {
        let (mut tree, root_id) = Tree::with_root(name);
        tree.min_bytes = min_bytes;
        Self {
            queue: Mutex::new((
                vec![Job {
                    id: root_id,
                    context: local.map(Context::root),
                    path: root.clone(),
                }],
                0,
            )),
            root,
            dev,
            skip,
            tree: Mutex::new(tree),
            index: local.map(|_| Mutex::default()),
            wake: Condvar::new(),
            cancelled: AtomicBool::new(false),
            items: AtomicU64::new(0),
            measured: AtomicU64::new(0),
            current: Mutex::new(PathBuf::new()),
            links: Mutex::new(HashSet::new()),
            largest: Mutex::new(BinaryHeap::new()),
            largest_floor: AtomicU64::new(0),
            unreadable: Mutex::new((0, Vec::new())),
            denied: None,
        }
    }

    /// Runs one worker until the stack is empty and no worker holds a job, or until
    /// cancelled.
    pub fn work(&self, lister: &mut dyn Lister) {
        let mut listing = Listing::default();
        while let Some(job) = self.take() {
            if !self.cancelled.load(Ordering::Relaxed) {
                self.visit(lister, &job, &mut listing);
            }
            self.release();
        }
    }

    fn take(&self) -> Option<Job> {
        let mut q = self.queue.lock_ok();
        loop {
            if self.cancelled.load(Ordering::Relaxed) {
                q.0.clear();
            }
            if let Some(job) = q.0.pop() {
                q.1 += 1;
                return Some(job);
            }
            if q.1 == 0 {
                self.wake.notify_all();
                return None;
            }
            q = self
                .wake
                .wait(q)
                .unwrap_or_else(std::sync::PoisonError::into_inner);
        }
    }

    fn release(&self) {
        let mut q = self.queue.lock_ok();
        q.1 = q.1.saturating_sub(1);
        self.wake.notify_all();
    }

    fn rel<'a>(&self, path: &'a Path) -> &'a Path {
        path.strip_prefix(&self.root).unwrap_or(path)
    }

    fn visit(&self, lister: &mut dyn Lister, job: &Job, listing: &mut Listing) {
        listing.dirs.clear();
        listing.identity = None;
        listing.incomplete = false;
        listing.files.clear();
        self.current.lock_ok().clone_from(&job.path);
        match lister.list(&job.path, self.dev, listing) {
            Ok(()) => {}
            Err(e) => {
                if matches!(e, ListError::Denied | ListError::Unreadable) {
                    let mut u = self.unreadable.lock_ok();
                    u.0 += 1;
                    if u.1.len() < UNREADABLE_PATHS {
                        u.1.push(self.rel(&job.path).to_path_buf());
                    }
                }
                if e == ListError::Denied
                    && let Some(denied) = &self.denied
                {
                    denied.lock_ok().add(self.rel(&job.path));
                }
                if let (Some(index), Some(context)) = (&self.index, &job.context) {
                    index.lock_ok().missing(context);
                    self.tree.lock_ok().observe(job.id, None, true);
                }
                self.tree.lock_ok().finish_empty(job.id);
                return;
            }
        }
        // Before `count_files` drains the listing's files.
        let is_cache = has_cache_tag(listing);
        let children = self.children(job, listing);
        let files = self.count_files(&job.path, listing);
        let (dirs, jobs): (Vec<_>, Vec<_>) = children.into_iter().unzip();
        let mut tree = self.tree.lock_ok();
        if is_cache {
            tree.mark_cache(job.id);
        }
        if self.index.is_some() {
            let verified = job
                .context
                .as_ref()
                .is_some_and(|context| context.verifies(listing));
            tree.observe(
                job.id,
                listing.identity,
                listing.has_links || listing.incomplete || !verified,
            );
        }
        let ids = tree.record_listing(job.id, dirs, files);
        drop(tree);
        if !ids.is_empty() {
            let mut q = self.queue.lock_ok();
            q.0.extend(ids.into_iter().zip(jobs).map(|(id, (path, context))| Job {
                id,
                path,
                context,
            }));
            self.wake.notify_all();
        }
    }

    fn children(&self, job: &Job, listing: &mut Listing) -> Vec<Child> {
        let rel = self.rel(&job.path);
        let mut dirs = std::mem::take(&mut listing.dirs);
        let before = dirs.len();
        dirs.retain(|(name, _)| !self.skip.contains(&rel.join(&**name)));
        listing.incomplete |= before != dirs.len();
        let contexts = job
            .context
            .as_ref()
            .zip(self.index.as_ref())
            .map(|(context, index)| {
                listing.has_links = listing.files.iter().any(|file| file.linked.is_some());
                context.classify(index, rel, listing, &dirs)
            });
        dirs.into_iter()
            .enumerate()
            .map(|(i, (name, _))| {
                let path = job.path.join(&*name);
                let context = contexts
                    .as_ref()
                    .and_then(|entries| entries.get(i))
                    .cloned();
                (name, (path, context))
            })
            .collect()
    }

    /// Hard links count once; tracks the largest files; returns entries for the tree.
    fn count_files(&self, dir: &Path, listing: &mut Listing) -> Vec<FileEntry> {
        let mut out = Vec::with_capacity(listing.files.len());
        for f in listing.files.drain(..) {
            if let Some(inode) = f.linked
                && !self.links.lock_ok().insert(inode)
            {
                continue;
            }
            self.items.fetch_add(1, Ordering::Relaxed);
            self.measured.fetch_add(f.bytes, Ordering::Relaxed);
            if f.bytes > self.largest_floor.load(Ordering::Relaxed) {
                self.offer_largest(f.bytes, dir.join(&*f.name));
            }
            out.push(FileEntry {
                name: f.name,
                bytes: f.bytes,
            });
        }
        out
    }

    fn offer_largest(&self, bytes: u64, path: PathBuf) {
        let mut heap = self.largest.lock_ok();
        heap.push(std::cmp::Reverse(Largest { bytes, path }));
        if heap.len() > LARGEST_FILES {
            heap.pop();
        }
        if heap.len() == LARGEST_FILES
            && let Some(min) = heap.peek()
        {
            self.largest_floor.store(min.0.bytes, Ordering::Relaxed);
        }
    }

    /// The largest files, largest first.
    pub fn largest(&self) -> Vec<(u64, PathBuf)> {
        let mut out: Vec<_> = self
            .largest
            .lock_ok()
            .iter()
            .map(|r| (r.0.bytes, r.0.path.clone()))
            .collect();
        out.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
        out
    }
}
