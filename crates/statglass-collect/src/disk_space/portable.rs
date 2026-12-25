//! A `Lister` on `std::fs`: Linux, and tests on any Unix. macOS uses `getattrlistbulk`
//! (`macos::space`), several times faster on large trees.
use std::os::unix::fs::MetadataExt;
use std::path::Path;

use super::walk::{ListError, ListedFile, Lister, Listing};

/// A permission refusal is `Denied`; anything else (gone, not a folder, I/O) is `Unreadable`.
fn list_error(error: std::io::Error) -> ListError {
    if error.kind() == std::io::ErrorKind::PermissionDenied {
        ListError::Denied
    } else {
        ListError::Unreadable
    }
}

#[derive(Default)]
pub struct StdLister {
    /// Devices entered besides the root's ([`super::ScanPlan::devices`]).
    pub devices: Vec<u64>,
}

impl Lister for StdLister {
    fn list(&mut self, dir: &Path, dev: u64, out: &mut Listing) -> Result<(), ListError> {
        let meta = std::fs::symlink_metadata(dir).map_err(list_error)?;
        if meta.dev() != dev && !self.devices.contains(&meta.dev()) {
            return Err(ListError::OtherDevice);
        }
        if !meta.is_dir() {
            return Err(ListError::Unreadable);
        }
        out.identity = Some(super::Identity::from(&meta));
        let entries = std::fs::read_dir(dir).map_err(list_error)?;
        for entry in entries {
            let Ok(entry) = entry else {
                out.incomplete = true;
                continue;
            };
            let Ok(meta) = entry.metadata() else {
                out.incomplete = true;
                continue; // Removed since the listing.
            };
            let Ok(name) = entry.file_name().into_string() else {
                out.incomplete = true;
                continue;
            };
            let name = name.into_boxed_str();
            if meta.is_dir() {
                out.dirs.push((name, meta.ino()));
            } else {
                out.files.push(ListedFile {
                    name,
                    regular: meta.is_file(),
                    bytes: meta.blocks().saturating_mul(512),
                    // Inode numbers repeat across devices (btrfs subvolumes); fold the
                    // device in so links are matched within one.
                    linked: (meta.nlink() > 1).then(|| meta.ino() ^ meta.dev().rotate_left(32)),
                });
            }
        }
        Ok(())
    }
}
