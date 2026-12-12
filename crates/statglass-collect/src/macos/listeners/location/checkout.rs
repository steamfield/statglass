//! Walk pinned ancestors. A marker file (including a linked worktree pointer)
//! stops attribution. No path supplied by repository contents is ever opened.
use std::ffi::CStr;
use std::fs::File;
use std::io::{self, Read};
use std::os::fd::{AsRawFd, FromRawFd};
use std::os::unix::fs::MetadataExt;
use std::path::Path;

const MAX_HEAD: u64 = 512;

fn open(parent: &File, name: &CStr, device: u64, directory: bool) -> io::Result<File> {
    let mut flags = libc::O_CLOEXEC | libc::O_NOFOLLOW | libc::O_NONBLOCK;
    if directory {
        flags |= libc::O_DIRECTORY;
    }
    // SAFETY: name is a single fixed, terminated component and parent stays open.
    let fd = unsafe { libc::openat(parent.as_raw_fd(), name.as_ptr(), flags) };
    if fd < 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: openat returned a new descriptor whose ownership transfers to File.
    let file = unsafe { File::from_raw_fd(fd) };
    let meta = file.metadata()?;
    if meta.dev() != device
        || (!directory && (!meta.is_file() || meta.nlink() != 1 || meta.len() > MAX_HEAD))
    {
        return Err(io::ErrorKind::InvalidData.into());
    }
    Ok(file)
}

/// Only ordinary repositories with local objects and refs can provide a label.
pub(super) fn find(path: &Path, mut dir: File, device: u64) -> Option<(String, Option<String>)> {
    if path.iter().any(|part| {
        ["node_modules", "vendor", ".git", ".venv", "Pods"]
            .iter()
            .any(|name| part.eq_ignore_ascii_case(name))
    }) {
        return None;
    }
    for ancestor in path.ancestors().take(32) {
        let label = ancestor.file_name()?.to_str()?;
        match open(&dir, c".git", device, true) {
            Ok(git) => {
                open(&git, c"objects", device, true).ok()?;
                open(&git, c"refs", device, true).ok()?;
                let head = open(&git, c"HEAD", device, false).ok()?;
                let branch = revision(&head)?;
                if !same_entry(&git, &open(&dir, c".git", device, true).ok()?)
                    || !same_entry(&head, &open(&git, c"HEAD", device, false).ok()?)
                {
                    return None;
                }
                return Some((label.to_owned(), Some(branch)));
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                dir = open(&dir, c"..", device, true).ok()?;
            }
            Err(_) => return None,
        }
    }
    None
}

fn same_entry(first: &File, second: &File) -> bool {
    match (first.metadata(), second.metadata()) {
        (Ok(a), Ok(b)) => a.dev() == b.dev() && a.ino() == b.ino(),
        _ => false,
    }
}

fn revision(head: &File) -> Option<String> {
    let mut text = String::new();
    head.take(MAX_HEAD + 1).read_to_string(&mut text).ok()?;
    if text.len() > MAX_HEAD as usize {
        return None;
    }
    let line = text.strip_suffix('\n').unwrap_or(&text);
    if matches!(line.len(), 40 | 64) && line.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Some(line[..12].to_owned());
    }
    let name = line.strip_prefix("ref: refs/heads/")?;
    if name.starts_with('-')
        || name.ends_with('.')
        || name.contains("..")
        || name.contains("@{")
        || name
            .split('/')
            .any(|part| part.is_empty() || part.starts_with('.') || part.ends_with(".lock"))
        || !name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_./".contains(&b))
    {
        return None;
    }
    Some(name.to_owned())
}

#[cfg(test)]
mod ports_tests {
    use super::*;
    use std::fs;
    use std::os::unix::fs::symlink;

    fn resolve(path: &Path) -> Option<(String, Option<String>)> {
        let file = File::open(path).unwrap();
        let device = file.metadata().unwrap().dev();
        find(path, file, device)
    }

    fn repository(path: &Path) {
        fs::create_dir_all(path.join(".git/objects")).unwrap();
        fs::create_dir_all(path.join(".git/refs")).unwrap();
        fs::write(path.join(".git/HEAD"), "ref: refs/heads/feature/ports\n").unwrap();
    }

    #[test]
    fn nearest_checkout_has_bounded_head_and_ancestor_reads() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("project");
        repository(temp.path());
        repository(&root);
        let nested = root.join("src");
        fs::create_dir(&nested).unwrap();
        assert_eq!(
            resolve(&nested),
            Some(("project".into(), Some("feature/ports".into())))
        );
        let head = root.join(".git/HEAD");
        fs::write(&head, "0123456789abcdef0123456789abcdef01234567\n").unwrap();
        assert_eq!(
            resolve(&nested),
            Some(("project".into(), Some("0123456789ab".into())))
        );
        let deep = root.join("d/".repeat(32));
        fs::create_dir_all(&deep).unwrap();
        assert_eq!(resolve(&deep), None);
        for invalid in [
            "ref: refs/heads/../secret",
            "ref: refs/heads/a\nb",
            &format!("ref: refs/heads/{}", "a".repeat(512)),
        ] {
            fs::write(&head, invalid).unwrap();
            assert_eq!(resolve(&nested), None);
        }
    }

    #[test]
    fn pointers_symlinks_and_replacements_never_claim_an_outer_checkout() {
        let temp = tempfile::tempdir().unwrap();
        repository(temp.path());
        let nested = temp.path().join("child");
        fs::create_dir(&nested).unwrap();
        let marker = nested.join(".git");
        for pointer in ["gitdir: ../.git", "gitdir: /private/secret"] {
            fs::write(&marker, pointer).unwrap();
            assert_eq!(resolve(&nested), None);
        }
        fs::remove_file(&marker).unwrap();
        symlink("../.git", &marker).unwrap();
        assert_eq!(resolve(&nested), None);
        fs::remove_file(&marker).unwrap();
        repository(&nested);
        let head = marker.join("HEAD");
        let original = File::open(&head).unwrap();
        fs::rename(&head, marker.join("previous")).unwrap();
        symlink("../../.git/HEAD", &head).unwrap();
        assert_eq!(resolve(&nested), None);
        assert!(!same_entry(&original, &File::open(&head).unwrap()));
        let dependency = temp.path().join("node_modules/pkg");
        repository(&dependency);
        assert_eq!(resolve(&dependency), None);
    }
}
