//! What a report says about folders the scan had no permission to read, and which folders
//! it marks as caches.
use std::collections::HashSet;
use std::fs;
use std::os::unix::fs::{MetadataExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, mpsc};
use std::time::Duration;

use statglass_schema::disk_space::{SpaceNode, SpaceSudo, SpaceVisibility, SpaceVolume};

use super::hidden::{Accounts, Denied};
use super::*;

const RILEY: u32 = 1000;
const PASSWD: &str = "root:x:0:0:root:/root:/bin/bash\n\
    daemon:x:1:1:daemon:/:/usr/sbin/nologin\n\
    nobody:x:65534:65534:nobody:/nonexistent:/usr/sbin/nologin\n\
    postgres:x:115:120::/var/lib/postgresql:/bin/bash\n\
    riley:x:1000:1000::/home/riley:/bin/bash\n\
    ci:x:1001:1001::/home/ci:/bin/bash\n";

fn denied(root: &str, passwd: &str, paths: &[&str]) -> SpaceVisibility {
    let mut denied = Denied::new(root.into(), Accounts::parse(passwd, RILEY));
    for path in paths {
        denied.add(Path::new(path));
    }
    denied.visibility()
}

fn paths(v: &SpaceVisibility) -> Vec<&str> {
    v.hidden.iter().map(|h| h.path.as_str()).collect()
}

#[test]
fn account_homes_come_first_then_folders_nearest_the_root() {
    let v = denied(
        "/",
        PASSWD,
        &[
            "etc/ssl/private",
            "nonexistent",
            "root",
            "lost+found",
            "var/lib/postgresql",
            "etc/sudoers.d",
            "home/ci",
        ],
    );
    assert_eq!(
        paths(&v),
        [
            "/home/ci",
            "/var/lib/postgresql",
            "/root",
            "/lost+found",
            "/nonexistent",
            "/etc/sudoers.d",
            "/etc/ssl/private",
        ]
    );
    assert_eq!(v.denied, 7);
}

#[test]
fn a_home_found_after_thousands_of_other_folders_is_still_named_first() {
    let small: Vec<String> = (0..5_000).map(|i| format!("a/{i:04}")).collect();
    let mut found: Vec<&str> = small.iter().map(String::as_str).collect();
    found.push("home/ci");
    let v = denied("/", PASSWD, &found);
    assert_eq!(v.denied, 5_001);
    assert_eq!(v.hidden.len(), 50);
    assert_eq!(paths(&v)[..2], ["/home/ci", "/a/0000"]);
}

#[test]
fn a_volume_mounted_elsewhere_names_absolute_paths_and_still_finds_homes() {
    let passwd = "db:x:1002:1002::/data/db:/bin/sh\n";
    let v = denied("/data", passwd, &["a", "db"]);
    assert_eq!(paths(&v), ["/data/db", "/data/a"]);
    // The volume's own top folder.
    assert_eq!(paths(&denied("/data", passwd, &[""])), ["/data"]);
}

#[test]
fn the_account_is_named_or_numbered_and_only_root_needs_no_sudo() {
    let of = |passwd, uid| {
        let v = Denied::new("/".into(), Accounts::parse(passwd, uid)).visibility();
        (v.account, v.sudo)
    };
    assert_eq!(of(PASSWD, 1000), ("riley".into(), SpaceSudo::Available));
    assert_eq!(of(PASSWD, 4242), ("4242".into(), SpaceSudo::Available));
    assert_eq!(of("", 1000), ("1000".into(), SpaceSudo::Available));
    assert_eq!(of(PASSWD, 0), ("root".into(), SpaceSudo::Unneeded));
}

#[test]
fn passwd_lines_that_do_not_parse_are_skipped() {
    let passwd = "\n\
        # comment\n\
        short:x:5\n\
        word:x:abc:5::/home/word:/bin/sh\n\
        relative:x:6:6::home/relative:/bin/sh\n\
        homeless:x:7:7:::/bin/sh\n\
        ci:x:1001:1001::/home/ci\n";
    let v = denied("/", passwd, &["a", "home/relative", "home/word", "home/ci"]);
    assert_eq!(
        paths(&v),
        ["/home/ci", "/a", "/home/relative", "/home/word"]
    );
}

#[test]
fn owners_are_names_or_numbers_and_absent_for_a_folder_that_is_gone() {
    let dir = tempfile::tempdir().unwrap();
    fs::create_dir(dir.path().join("here")).unwrap();
    let uid = fs::metadata(dir.path()).unwrap().uid();
    let owner = |passwd: &str, rel: &str| {
        let mut denied = Denied::new(dir.path().into(), Accounts::parse(passwd, RILEY));
        denied.add(Path::new(rel));
        denied.visibility().hidden[0].owner.clone()
    };
    let named = format!("me:x:{uid}:1::/home/me:/bin/sh\n");
    assert_eq!(owner(&named, "here"), Some("me".into()));
    assert_eq!(owner("", "here"), Some(uid.to_string()));
    assert_eq!(owner(&named, "gone"), None);
}

/// Restores the folder's mode so the temp dir can be removed, even if the test fails.
struct Locked(PathBuf);

impl Locked {
    fn new(path: PathBuf) -> Self {
        fs::create_dir_all(&path).unwrap();
        Self::with_mode(path, 0o000)
    }

    fn with_mode(path: PathBuf, mode: u32) -> Self {
        fs::set_permissions(&path, fs::Permissions::from_mode(mode)).unwrap();
        Self(path)
    }
}

impl Drop for Locked {
    fn drop(&mut self) {
        let _ = fs::set_permissions(&self.0, fs::Permissions::from_mode(0o755));
    }
}

fn plan(root: &Path, accounts: Option<Accounts>) -> ScanPlan {
    ScanPlan {
        volume: SpaceVolume {
            mount: "/".into(),
            name: "/".into(),
            is_boot: true,
            used_bytes: 0.0,
            total_bytes: 0.0,
            protected: Vec::new(),
        },
        root: root.to_path_buf(),
        skip: HashSet::new(),
        devices: Vec::new(),
        skipped: Vec::new(),
        siblings: Vec::new(),
        accounts,
        used_bytes: 0,
        firmlinked: Vec::new(),
        threads: 2,
    }
}

fn run<L: Lister + 'static>(
    plan: ScanPlan,
    lister: impl Fn() -> L + Send + Sync + 'static,
) -> Arc<Scan> {
    let (tx, rx) = mpsc::channel();
    let scan = Scan::start(plan, lister, move || {
        let _ = tx.send(());
    })
    .unwrap();
    rx.recv_timeout(Duration::from_secs(30)).unwrap();
    scan
}

#[test]
fn a_report_names_the_folders_the_account_may_not_read() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path().join("home/ci");
    let _locked = [Locked::new(dir.path().join("a")), Locked::new(home.clone())];
    if fs::read_dir(&home).is_ok() {
        return; // Running as root, who may read everything.
    }
    let passwd = format!("ci:x:1001:1001::{}:/bin/sh\n", home.display());
    let accounts = Accounts::parse(&passwd, RILEY);
    let report = run(plan(dir.path(), Some(accounts)), StdLister::default)
        .report(1, 0.0)
        .unwrap();
    let v = report.visibility.expect("the plan has accounts");
    let expect = [home, dir.path().join("a")].map(|p| p.to_string_lossy().into_owned());
    assert_eq!(paths(&v), expect);
    assert_eq!((v.denied, report.unreadable), (2, 2));

    let without = run(plan(dir.path(), None), StdLister::default);
    let report = without.report(1, 0.0).unwrap();
    assert_eq!((report.visibility, report.unreadable), (None, 2));
}

#[test]
fn a_folder_that_can_be_listed_but_not_entered_is_denied() {
    let dir = tempfile::tempdir().unwrap();
    let shut = dir.path().join("shut");
    fs::create_dir(&shut).unwrap();
    fs::write(shut.join("big"), [7u8; 4096]).unwrap();
    let _locked = Locked::with_mode(shut.clone(), 0o444);
    if fs::symlink_metadata(shut.join("big")).is_ok() {
        return; // Running as root, who may enter everything.
    }
    let accounts = Accounts::parse(PASSWD, RILEY);
    let report = run(plan(dir.path(), Some(accounts)), StdLister::default)
        .report(1, 0.0)
        .unwrap();
    let v = report.visibility.expect("the plan has accounts");
    assert_eq!(paths(&v), [shut.to_string_lossy()]);
    assert_eq!((v.denied, report.unreadable), (1, 1));
}

/// A root with 60 folders, each denied; notes the order they were visited in.
struct Closed(Arc<Mutex<Vec<String>>>);

impl Lister for Closed {
    fn list(&mut self, dir: &Path, _: u64, out: &mut Listing) -> Result<(), ListError> {
        let name = dir.file_name().unwrap().to_string_lossy();
        if name.starts_with("closed-") {
            self.0.lock().unwrap().push(name.into_owned());
            return Err(ListError::Denied);
        }
        out.dirs
            .extend((0..60).map(|i| (format!("closed-{i:02}").into(), i)));
        Ok(())
    }
}

#[test]
fn every_unreadable_folder_counts_and_the_first_fifty_visited_are_listed() {
    let dir = tempfile::tempdir().unwrap();
    let visited = Arc::new(Mutex::new(Vec::new()));
    let seen = visited.clone();
    let mut plan = plan(dir.path(), Some(Accounts::parse(PASSWD, RILEY)));
    plan.threads = 1;
    let report = run(plan, move || Closed(seen.clone()))
        .report(1, 0.0)
        .unwrap();
    let v = report.visibility.expect("the plan has accounts");
    assert_eq!((report.unreadable, v.denied, v.hidden.len()), (60, 60, 50));
    assert_eq!(report.unreadable_paths, visited.lock().unwrap()[..50]);
}

/// Lists one folder that is gone by the time it is read.
#[derive(Default)]
struct Vanishing(StdLister);

impl Lister for Vanishing {
    fn list(&mut self, dir: &Path, dev: u64, out: &mut Listing) -> Result<(), ListError> {
        self.0.list(dir, dev, out)?;
        if !dir.ends_with("sub") {
            out.dirs.push(("vanished".into(), 1));
        }
        Ok(())
    }
}

#[test]
fn a_folder_that_vanished_is_unreadable_but_not_hidden() {
    let dir = tempfile::tempdir().unwrap();
    fs::create_dir(dir.path().join("sub")).unwrap();
    let accounts = Accounts::parse(PASSWD, RILEY);
    let report = run(plan(dir.path(), Some(accounts)), Vanishing::default)
        .report(1, 0.0)
        .unwrap();
    let v = report.visibility.expect("the plan has accounts");
    assert_eq!((report.unreadable, v.denied, v.hidden.len()), (1, 0, 0));
}

fn child<'a>(nodes: &'a [SpaceNode], name: &str) -> &'a SpaceNode {
    nodes.iter().find(|n| n.name == name).expect(name)
}

#[test]
fn a_folder_with_a_cache_tag_file_is_marked_and_nothing_around_it_is() {
    let dir = tempfile::tempdir().unwrap();
    let file = |rel: &str| {
        let path = dir.path().join(rel);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, vec![7u8; 64 << 10]).unwrap();
    };
    file("code/target/CACHEDIR.TAG");
    file("code/target/debug/app");
    file("code/src/main.rs");
    // A folder of that name isn't a tag.
    file("odd/CACHEDIR.TAG/notes.txt");
    file("top.bin");

    let scan = run(plan(dir.path(), None), StdLister::default);
    let root = scan.subtree(None).unwrap();
    let code = child(&root.children, "code");
    assert_eq!(code.cache, Some(false));
    assert_eq!(child(&root.children, "odd").cache, Some(false));
    assert_eq!(child(&root.children, "top.bin").cache, None);
    assert_eq!(
        child(&code.children, "target").cache,
        Some(true),
        "a preview"
    );

    let code = scan.subtree(code.id).unwrap();
    let target = child(&code.children, "target");
    assert_eq!(target.cache, Some(true));
    assert_eq!(child(&code.children, "src").cache, Some(false));
    let target = scan.subtree(target.id).unwrap();
    assert_eq!(target.folder.cache, Some(true));
    assert_eq!(child(&target.children, "debug").cache, Some(false));
}
