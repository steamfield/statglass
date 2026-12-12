//! Local metadata collected before tree pruning. Workers merge one subtotal per listing.
use super::{Identity, Listing};
use sha2::{Digest, Sha256};
use statglass_schema::lock::LockExt;
use std::{
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
};

const MAX_OUTPUTS: usize = 4096;
pub(super) const BUDGET: usize = 8 << 20;
/// While workers run, leave half of the budget for retained tree identities.
pub(super) const LIVE_EVIDENCE: usize = BUDGET / 2;

#[derive(Debug)]
struct Project {
    path: PathBuf,
    checkout: bool,
    identity: Identity,
    incomplete: AtomicBool,
}

/// One measured output. Paths are relative to the native walk root.
#[derive(Debug)]
pub struct Output {
    project: Arc<Project>,
    pub path: PathBuf,
    pub dependencies: bool,
    pub bytes: u64,
    pub(super) identity: Identity,
    links: [u8; 32],
}

impl Output {
    pub(super) fn owns(&self, id: Identity) -> bool {
        self.project.identity == id
    }
    /// Nearest checkout, or the containing package for an unmarked output.
    pub fn location(&self) -> &Path {
        &self.project.path
    }
    /// Whether the listing contained a .git file or directory.
    pub fn checkout(&self) -> bool {
        self.project.checkout
    }
    /// Whether this project had any missing listings.
    pub fn complete(&self) -> bool {
        !self.project.incomplete.load(Ordering::Relaxed)
    }
    /// A matching pathname alone cannot establish continuity.
    pub fn comparable(&self, old: &Self) -> bool {
        self.path == old.path
            && self.identity == old.identity
            && self.links == old.links
            && self.location() == old.location()
            && self.checkout() == old.checkout()
            && self.project.identity == old.project.identity
            && self.dependencies == old.dependencies
            && self.complete()
            && old.complete()
    }
}

#[derive(Default)]
pub(super) struct Index {
    pub outputs: Vec<Output>,
    pub partial: bool,
    pub truncated: bool,
    pub shared: bool,
    pub cost: usize,
}

impl Index {
    pub fn missing(&mut self, context: &Context) {
        self.partial = true;
        if let Some(project) = &context.project {
            project.incomplete.store(true, Ordering::Relaxed);
        }
    }

    fn begin(
        &mut self,
        project: Arc<Project>,
        path: &Path,
        identity: Identity,
        dependencies: bool,
    ) -> Option<usize> {
        // Reserve space for vector growth, project storage and grouping as well as paths.
        let cost = 768 + path.as_os_str().len() + project.path.as_os_str().len();
        if self.outputs.len() >= MAX_OUTPUTS || self.cost + cost > BUDGET - LIVE_EVIDENCE {
            self.truncated = true;
            self.partial = true;
            project.incomplete.store(true, Ordering::Relaxed);
            return None;
        }
        self.cost += cost;
        let id = self.outputs.len();
        self.outputs.push(Output {
            project,
            path: path.into(),
            identity,
            dependencies,
            bytes: 0,
            links: [0; 32],
        });
        Some(id)
    }

    fn merge(&mut self, id: usize, total: Option<u64>, links: [u8; 32], shared: bool) {
        self.shared |= shared;
        if let Some(output) = self.outputs.get_mut(id) {
            if let Some(bytes) = total.and_then(|n| output.bytes.checked_add(n)) {
                output.bytes = bytes;
            } else {
                self.partial = true;
                output.project.incomplete.store(true, Ordering::Relaxed);
            }
            combine(&mut output.links, links);
        }
    }
}

// Path-qualified hashes let workers combine disjoint sets in any order.
fn combine(sum: &mut [u8; 32], digest: [u8; 32]) {
    for (byte, value) in sum.iter_mut().zip(digest) {
        *byte ^= value;
    }
}

#[derive(Clone, Default)]
pub(super) struct Context {
    expected: u64,
    project: Option<Arc<Project>>,
    start: Option<bool>,
    active: Option<usize>,
    ignore_outputs: bool,
}

impl Context {
    pub fn root(identity: Identity) -> Self {
        Self {
            expected: identity.inode,
            ..Self::default()
        }
    }

    pub fn verifies(&self, listing: &Listing) -> bool {
        listing
            .identity
            .is_some_and(|id| id.inode == self.expected && id.inode != 0)
    }

    pub fn classify(
        &self,
        index: &Mutex<Index>,
        path: &Path,
        listing: &Listing,
        dirs: &[(Box<str>, u64)],
    ) -> Vec<Self> {
        let Some(identity) = listing.identity.filter(|_| self.verifies(listing)) else {
            index.lock_ok().missing(self);
            return dirs
                .iter()
                .map(|_| Self {
                    ignore_outputs: true,
                    ..Self::default()
                })
                .collect();
        };
        let mut next = self.clone();
        if listing.incomplete {
            index.lock_ok().missing(self);
        }
        if let (Some(dependencies), Some(project)) = (next.start.take(), &self.project) {
            next.active = index
                .lock_ok()
                .begin(Arc::clone(project), path, identity, dependencies);
            next.ignore_outputs = next.active.is_none();
        }
        if let Some(id) = next.active {
            subtotal(index, id, path, listing);
        }
        if next.active.is_some() || next.ignore_outputs {
            return dirs
                .iter()
                .map(|(_, ino)| Self {
                    expected: *ino,
                    ..next.clone()
                })
                .collect();
        }
        next.projects(path, identity, listing, dirs)
    }

    fn projects(
        &self,
        path: &Path,
        identity: Identity,
        listing: &Listing,
        dirs: &[(Box<str>, u64)],
    ) -> Vec<Self> {
        let regular = |name: &str| listing.files.iter().any(|f| f.regular && &*f.name == name);
        let git = regular(".git") || dirs.iter().any(|(n, _)| &**n == ".git");
        let package = regular("package.json");
        let cargo = regular("Cargo.toml");
        let local = || {
            Arc::new(Project {
                path: path.into(),
                identity,
                checkout: git,
                incomplete: AtomicBool::new(listing.incomplete),
            })
        };
        let checkout = if git {
            Some(local())
        } else {
            self.project.clone()
        };
        let mut unmarked = None;
        dirs.iter()
            .map(|(name, ino)| {
                let start = match &**name {
                    "node_modules" if package => Some(true),
                    ".next" if package => Some(false),
                    "target" if cargo => Some(false),
                    _ => None,
                };
                let project = if start.is_some() && checkout.is_none() {
                    Some(Arc::clone(unmarked.get_or_insert_with(local)))
                } else {
                    checkout.clone()
                };
                Self {
                    expected: *ino,
                    project,
                    start,
                    ignore_outputs: &**name == ".git" || (&**name == "node_modules" && !package),
                    ..Self::default()
                }
            })
            .collect()
    }
}

fn subtotal(index: &Mutex<Index>, id: usize, path: &Path, listing: &Listing) {
    let mut total = Some(0u64);
    let mut links = [0; 32];
    let mut shared = false;
    for file in &listing.files {
        if let Some(inode) = file.linked {
            shared = true;
            let digest = Sha256::new()
                .chain_update(path.as_os_str().as_encoded_bytes())
                .chain_update(b"/")
                .chain_update(file.name.as_bytes())
                .chain_update(inode.to_le_bytes())
                .finalize();
            combine(&mut links, digest.into());
        } else {
            total = total.and_then(|n| n.checked_add(file.bytes));
        }
    }
    index.lock_ok().merge(id, total, links, shared);
}
