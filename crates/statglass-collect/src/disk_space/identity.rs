//! Native object identity for local comparisons and reveal validation.
use std::{fs::Metadata, os::unix::fs::MetadataExt, time::SystemTime};
/// Object evidence from the directory descriptor or a no-follow metadata lookup.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Identity {
    device: u64,
    pub(super) inode: u64,
    created: Option<SystemTime>,
}

impl Identity {
    pub(super) fn same_device(self, other: Self) -> bool {
        self.device == other.device
    }
}

impl From<&Metadata> for Identity {
    fn from(meta: &Metadata) -> Self {
        Self {
            device: meta.dev(),
            inode: meta.ino(),
            created: meta.created().ok(),
        }
    }
}
