//! Freeze bounded comparison evidence and resolve display hints against retained nodes.
use super::{Identity, Output, Scan, SpacePhase, developer::BUDGET};
use statglass_schema::lock::LockExt;
use std::{
    collections::{BTreeMap, HashSet},
    path::{Path, PathBuf},
    sync::Arc,
};

/// A single scan's immutable local measurements, independent of the display tree.
pub struct Snapshot {
    root: Identity,
    path: PathBuf,
    mount: String,
    skip: HashSet<PathBuf>,
    devices: Vec<u64>,
    directories: BTreeMap<PathBuf, (Identity, u64)>,
    pub outputs: Vec<Output>,
    pub partial: bool,
    pub comparable: bool,
    pub truncated: bool,
    pub shared: bool,
}

/// Current retained folder, with no path supplied by the client.
pub struct Resolved {
    pub node: Option<u32>,
    pub exact: bool,
    pub bytes: u64,
    pub previous: Option<u64>,
}

impl Snapshot {
    /// Scope includes actual exclusions, irrespective of their order in the request.
    pub fn matches(&self, scan: &Scan) -> bool {
        scan.local == Some(self.root)
            && self.path == scan.plan.root
            && self.mount == scan.plan.volume.mount
            && self.skip == scan.plan.skip
            && self.devices == scan.plan.devices
    }

    /// Ordered members of one candidate, including outputs folded out of the tree.
    pub fn members(&self, path: &Path) -> &[Output] {
        let start = self.outputs.partition_point(|o| o.location() < path);
        let end = self.outputs.partition_point(|o| o.location() <= path);
        &self.outputs[start..end]
    }
}

impl Scan {
    pub(super) fn freeze(&self) {
        let (Some(index), Some(root)) = (&self.walk.index, self.local) else {
            return;
        };
        let mut index = std::mem::take(&mut *index.lock_ok());
        index.outputs.sort_unstable_by(|a, b| {
            a.location()
                .cmp(b.location())
                .then_with(|| a.path.cmp(&b.path))
        });
        let mut tree = self.walk.tree.lock_ok();
        let mut directories = BTreeMap::new();
        let evidence = std::mem::take(&mut tree.evidence);
        index.truncated |= tree.evidence_overflow;
        let invalid = evidence.get(&0).map(|p| p.0) != Some(root) || tree.truncated;
        index.partial |= invalid;
        let comparable = !invalid && !index.truncated && index.outputs.iter().all(Output::complete);
        let mut live_bytes = evidence.len() * 128;
        for (id, (identity, linked)) in evidence {
            live_bytes -= 128;
            if linked || !comparable {
                continue;
            }
            if let (Some(parts), Some(node)) = (tree.rel_path(id), tree.get(id)) {
                let path: PathBuf = parts.iter().collect();
                index.cost += 256 + path.capacity();
                if index.cost + live_bytes > BUDGET {
                    index.truncated = true;
                    index.partial = true;
                    directories.clear();
                    break;
                }
                directories.insert(path, (identity, node.bytes));
            }
        }
        drop(tree);
        self.snapshot.get_or_init(|| {
            Arc::new(Snapshot {
                root,
                path: self.plan.root.clone(),
                mount: self.plan.volume.mount.clone(),
                skip: self.plan.skip.clone(),
                devices: self.plan.devices.clone(),
                directories,
                outputs: index.outputs,
                partial: index.partial,
                comparable: comparable && !index.truncated,
                truncated: index.truncated,
                shared: index.shared,
            })
        });
    }

    /// A local scan must still refer to the same volume when published.
    pub fn root_available(&self) -> bool {
        match self.local {
            Some(id) => directory(&self.plan.root) == Some(id),
            None => self.plan.root.exists(),
        }
    }

    /// Available only after all workers for a local scan finish.
    pub fn snapshot(&self) -> Option<&Arc<Snapshot>> {
        self.snapshot
            .get()
            .filter(|_| self.phase() == SpacePhase::Done)
    }

    /// Validate native components before handing a measured output to Finder.
    pub fn output_path(&self, handle: u32) -> Option<PathBuf> {
        let snapshot = self.snapshot()?;
        let output = snapshot.outputs.get(handle as usize)?;
        let mut path = self.plan.root.clone();
        if directory(&path)? != snapshot.root {
            return None;
        }
        for component in output.path.components() {
            let std::path::Component::Normal(name) = component else {
                return None;
            };
            path.push(name);
            let identity = directory(&path)?;
            if !identity.same_device(snapshot.root) {
                return None;
            }
            if path == self.plan.root.join(output.location()) && !output.owns(identity) {
                return None;
            }
        }
        if directory(&path)? != output.identity {
            return None;
        }
        let reveal = self.absolute(output.path.clone());
        (directory(&reveal)? == output.identity).then_some(reveal)
    }

    /// Resolve names only within this tree. A largest-file index supplies its native parent.
    pub fn resolve(
        &self,
        parts: &[String],
        largest: Option<u32>,
        previous: Option<&Snapshot>,
    ) -> Option<Resolved> {
        let current = self.snapshot()?;
        let parent;
        let hints: Vec<&str> = if let Some(index) = largest {
            parent = self.walk.largest().into_iter().nth(index as usize)?.1;
            parent
                .strip_prefix(&self.plan.root)
                .ok()?
                .parent()?
                .iter()
                .map(|s| s.to_str())
                .collect::<Option<_>>()?
        } else {
            parts.iter().take(65).map(String::as_str).collect()
        };
        let valid = hints.len() <= 64
            && hints.iter().map(|s| s.len()).sum::<usize>() <= 16 * 1024
            && hints
                .iter()
                .all(|s| !matches!(*s, "" | "." | "..") && !s.contains(['/', '\0']));
        let tree = self.walk.tree.lock_ok();
        let mut id = 0;
        let mut exact = valid;
        if valid {
            for name in hints {
                let mut matches =
                    tree.get(id)?.children.iter().filter(|child| {
                        tree.get(**child).is_some_and(|n| n.dir && &*n.name == name)
                    });
                let Some(child) = matches.next().filter(|_| matches.next().is_none()) else {
                    exact = false;
                    break;
                };
                id = *child;
            }
        }
        let bytes = tree.get(id)?.bytes;
        let previous = previous
            .filter(|old| exact && old.matches(self) && current.comparable && old.comparable)
            .and_then(|old| {
                let path: PathBuf = tree.rel_path(id)?.iter().collect();
                let (identity, _) = current.directories.get(&path)?;
                let (prior, bytes) = old.directories.get(&path)?;
                (identity == prior).then_some(*bytes)
            });
        Some(Resolved {
            node: (id != 0).then_some(id),
            exact,
            bytes,
            previous,
        })
    }
}

fn directory(path: &Path) -> Option<Identity> {
    let meta = std::fs::symlink_metadata(path).ok()?;
    meta.is_dir().then(|| Identity::from(&meta))
}
