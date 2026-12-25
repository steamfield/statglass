//! What a scan's account had no permission to read: who scanned, and which folders to name
//! first. Nothing here claims a size, since the folders weren't read.
use std::collections::{BTreeSet, HashMap};
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};

use statglass_schema::disk_space::{SpaceHiddenFolder, SpaceSudo, SpaceVisibility};

/// Denied folders a report names, and the most one scan holds in memory.
const NAMED_FOLDERS: usize = 50;
/// The home passwd gives an account that has none; no folder of that name is a home.
const NO_HOME: &str = "/nonexistent";
/// The user id that needs no sudo.
const ROOT_UID: u32 = 0;
/// Fields a passwd line needs to reach the home folder (name, password, uid, gid, gecos, home).
const HOME_FIELD: usize = 5;

/// A host's accounts from its passwd file, and the one the scan runs as.
#[derive(Clone, Debug, Default)]
pub struct Accounts {
    /// The scan's effective user id.
    uid: u32,
    /// Account names by user id; the first line for an id wins.
    names: HashMap<u32, String>,
    /// Home folders of the accounts that have a real one; the first line for a folder wins.
    homes: HashMap<PathBuf, Class>,
}

impl Accounts {
    /// Reads passwd text, skipping lines it can't parse. `uid` is the scan's effective user.
    pub fn parse(passwd: &str, uid: u32) -> Self {
        let mut accounts = Self {
            uid,
            ..Self::default()
        };
        for line in passwd.lines() {
            let Some(entry) = PasswdEntry::parse(line) else {
                continue;
            };
            accounts
                .names
                .entry(entry.uid)
                .or_insert_with(|| entry.name.to_owned());
            if is_real_home(entry.home) {
                let class = if entry.uid == ROOT_UID {
                    Class::RootHome
                } else {
                    Class::AccountHome
                };
                accounts
                    .homes
                    .entry(PathBuf::from(entry.home))
                    .or_insert(class);
            }
        }
        accounts
    }

    /// The scan's account: its name, or its number when passwd has no name for it.
    pub fn name(&self) -> String {
        self.name_of(self.uid)
    }

    fn name_of(&self, uid: u32) -> String {
        self.names
            .get(&uid)
            .cloned()
            .unwrap_or_else(|| uid.to_string())
    }
}

/// The fields of one passwd line that a report uses.
struct PasswdEntry<'a> {
    name: &'a str,
    uid: u32,
    home: &'a str,
}

impl<'a> PasswdEntry<'a> {
    /// `None` for a comment, a blank line, too few fields or a uid that isn't a number.
    fn parse(line: &'a str) -> Option<Self> {
        if line.trim_start().starts_with('#') {
            return None;
        }
        let fields: Vec<&str> = line.splitn(HOME_FIELD + 2, ':').collect();
        if fields.len() <= HOME_FIELD {
            return None;
        }
        Some(Self {
            name: fields[0],
            uid: fields[2].parse().ok()?,
            home: fields[HOME_FIELD],
        })
    }
}

fn is_real_home(home: &str) -> bool {
    let path = Path::new(home);
    path.is_absolute() && path != Path::new("/") && home != NO_HOME
}

/// What a denied folder is, likeliest to be large first. Root's home is closed on nearly
/// every host and rarely holds much, so it never displaces another account's.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
enum Class {
    AccountHome,
    RootHome,
    Other,
}

/// Where a denied folder ranks: its class, then fewer path components, then path order.
/// The derived order is that ranking, so the worst folder is the set's last.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
struct Rank {
    class: Class,
    depth: usize,
    path: PathBuf,
}

/// The denied folders of one scan: how many, and the ones likeliest to be large.
#[derive(Debug)]
pub(crate) struct Denied {
    root: PathBuf,
    accounts: Accounts,
    count: u32,
    /// The best [`NAMED_FOLDERS`] seen, so memory stays bounded however many are denied.
    best: BTreeSet<Rank>,
}

impl Denied {
    /// `root` is the absolute path the walk starts at.
    pub fn new(root: PathBuf, accounts: Accounts) -> Self {
        Self {
            root,
            accounts,
            count: 0,
            best: BTreeSet::new(),
        }
    }

    /// Records a folder by its path relative to the root.
    pub fn add(&mut self, rel: &Path) {
        self.count = self.count.saturating_add(1);
        // Joining an empty path would leave a trailing slash on the root's own name.
        let path = if rel.as_os_str().is_empty() {
            self.root.clone()
        } else {
            self.root.join(rel)
        };
        self.best.insert(Rank {
            class: self
                .accounts
                .homes
                .get(&path)
                .copied()
                .unwrap_or(Class::Other),
            depth: path.components().count(),
            path,
        });
        if self.best.len() > NAMED_FOLDERS {
            self.best.pop_last();
        }
    }

    /// What the report says, reading the owner of each folder it names.
    pub fn visibility(&self) -> SpaceVisibility {
        SpaceVisibility {
            account: self.accounts.name(),
            denied: self.count,
            hidden: self
                .best
                .iter()
                .map(|rank| self.hidden(&rank.path))
                .collect(),
            sudo: if self.accounts.uid == ROOT_UID {
                SpaceSudo::Unneeded
            } else {
                SpaceSudo::Available
            },
        }
    }

    fn hidden(&self, path: &Path) -> SpaceHiddenFolder {
        // The folder may be gone since the walk saw it; then it has no owner to name.
        let owner = std::fs::symlink_metadata(path)
            .ok()
            .map(|meta| self.accounts.name_of(meta.uid()));
        SpaceHiddenFolder {
            path: path.to_string_lossy().into_owned(),
            owner,
        }
    }
}
