//! What a scan's account had no permission to read: who scanned, and which folders to name
//! first. Nothing here claims a size, since the folders weren't read.
use std::path::{Path, PathBuf};

use statglass_schema::disk_space::{SpaceSudo, SpaceVisibility};

/// A host's accounts from its passwd file, and the one the scan runs as.
#[derive(Clone, Debug, Default)]
pub struct Accounts {}

impl Accounts {
    /// Reads passwd text, skipping lines it can't parse. `uid` is the scan's effective user.
    pub fn parse(_passwd: &str, _uid: u32) -> Self {
        Self {}
    }
}

/// The denied folders of one scan: how many, and the ones likeliest to be large.
#[derive(Debug, Default)]
pub(crate) struct Denied {}

impl Denied {
    /// `root` is the absolute path the walk starts at.
    pub fn new(_root: PathBuf, _accounts: Accounts) -> Self {
        Self {}
    }

    /// Records a folder by its path relative to the root.
    pub fn add(&mut self, _rel: &Path) {}

    /// What the report says, reading the owner of each folder it names.
    pub fn visibility(&self) -> SpaceVisibility {
        SpaceVisibility {
            account: String::new(),
            denied: 0,
            hidden: Vec::new(),
            sudo: SpaceSudo::Available,
        }
    }
}
