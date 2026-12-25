use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::mpsc;
use std::time::Duration;

use statglass_schema::disk_space::{SpaceKind, SpacePhase, SpaceTarget, SpaceVolume};

use super::*;

fn volume() -> SpaceVolume {
    SpaceVolume {
        mount: "/".into(),
        name: "Test HD".into(),
        is_boot: true,
        used_bytes: 0.0,
        total_bytes: 0.0,
        protected: Vec::new(),
    }
}

fn plan(root: &Path, used: u64) -> ScanPlan {
    ScanPlan {
        volume: volume(),
        root: root.to_path_buf(),
        skip: HashSet::new(),
        devices: Vec::new(),
        skipped: Vec::new(),
        siblings: vec![Sibling {
            label: "macOS system".into(),
            bytes: 1_000,
        }],
        accounts: None,
        used_bytes: used,
        firmlinked: Vec::new(),
        threads: 3,
    }
}

fn run(plan: ScanPlan) -> Arc<Scan> {
    let (tx, rx) = mpsc::channel();
    let scan = Scan::start(plan, StdLister::default, move || {
        let _ = tx.send(());
    })
    .unwrap();
    rx.recv_timeout(Duration::from_secs(30)).unwrap();
    scan
}

fn write(path: &Path, bytes: usize) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, vec![7u8; bytes]).unwrap();
}

fn alloc(path: &Path) -> u64 {
    use std::os::unix::fs::MetadataExt;
    fs::symlink_metadata(path).unwrap().blocks() * 512
}

/// A tree with a dominant folder, a hard link, a symlink loop and nested folders.
fn fixture() -> (tempfile::TempDir, PathBuf) {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("vol");
    write(&root.join("Users/me/big.bin"), 4 << 20);
    write(&root.join("Users/me/code/a.rs"), 64 << 10);
    write(&root.join("Library/cache.db"), 1 << 20);
    fs::hard_link(root.join("Library/cache.db"), root.join("Users/me/link.db")).unwrap();
    std::os::unix::fs::symlink(&root, root.join("Users/loop")).unwrap();
    (dir, root)
}

#[test]
fn walks_the_tree_and_matches_allocated_sizes() {
    let (_dir, root) = fixture();
    let expect = alloc(&root.join("Users/me/big.bin"))
        + alloc(&root.join("Users/me/code/a.rs"))
        + alloc(&root.join("Library/cache.db"))
        + alloc(&root.join("Users/loop"));
    let scan = run(plan(&root, 100 << 20));
    assert_eq!(scan.phase(), SpacePhase::Done);
    let p = scan.progress();
    assert_eq!(
        p.items, 4,
        "the hard link counts once; the symlink is one entry"
    );
    assert_eq!(p.measured, expect);
    let top = scan.subtree(None).unwrap();
    assert_eq!(top.unmeasured_bytes, None);
    assert_eq!(top.total_bytes, (100 << 20) as f64);
    let names: Vec<_> = top
        .children
        .iter()
        .map(|c| (c.name.as_str(), c.kind))
        .collect();
    assert_eq!(names[0], (super::OTHER_NAME, SpaceKind::Other));
    assert!(names.contains(&("Users", SpaceKind::Folder)));
    assert!(names.contains(&("macOS system", SpaceKind::Volume)));
    let sum: f64 = top.children.iter().map(|c| c.bytes).sum();
    assert_eq!(
        sum, top.total_bytes,
        "files, volumes and other add up to used"
    );
}

#[test]
fn drills_into_a_folder() {
    let (_dir, root) = fixture();
    let scan = run(plan(&root, 100 << 20));
    let users = scan.subtree(None).unwrap();
    let id = users
        .children
        .iter()
        .find(|c| c.name == "Users")
        .unwrap()
        .id;
    let users = scan.subtree(id).unwrap();
    let me = users.children.iter().find(|c| c.name == "me").unwrap();
    assert!(me.openable && me.done);
    let me = scan.subtree(me.id).unwrap();
    assert_eq!(
        me.path.iter().map(|c| c.name.as_str()).collect::<Vec<_>>(),
        ["Test HD", "Users", "me"]
    );
    assert_eq!(me.children[0].name, "big.bin");
    assert_eq!(me.children[0].kind, SpaceKind::File);
    assert_eq!(me.total_bytes, me.folder.bytes);
}

#[test]
fn files_exceeding_used_space_leave_no_negative_remainder() {
    let (_dir, root) = fixture();
    let scan = run(plan(&root, 10));
    let report = scan.report(1, 0.0).unwrap();
    assert_eq!(report.other_bytes, None);
    assert!(
        scan.subtree(None)
            .unwrap()
            .children
            .iter()
            .all(|c| c.kind != SpaceKind::Other)
    );
}

#[test]
fn skipped_and_unreadable_folders_are_reported() {
    let (_dir, root) = fixture();
    write(&root.join("Users/me/Desktop/photo.raw"), 2 << 20);
    let locked = root.join("Locked");
    write(&locked.join("secret"), 1 << 20);
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(&locked, fs::Permissions::from_mode(0o000)).unwrap();
    let mut p = plan(&root, 100 << 20);
    p.skip.insert(PathBuf::from("Users/me/Desktop"));
    p.skipped.push("Desktop".into());
    let scan = run(p);
    fs::set_permissions(&locked, fs::Permissions::from_mode(0o755)).unwrap();
    let report = scan.report(1, 0.0).unwrap();
    assert_eq!(report.skipped, ["Desktop"]);
    let root_user = unsafe_is_root();
    if !root_user {
        assert_eq!(report.unreadable, 1);
        assert_eq!(report.unreadable_paths, ["Locked"]);
    }
    let files: Vec<_> = scan.largest_files().into_iter().map(|f| f.name).collect();
    assert!(
        !files.contains(&"photo.raw".to_string()),
        "skipped folders are not entered"
    );
}

fn unsafe_is_root() -> bool {
    std::env::var("USER").is_ok_and(|u| u == "root")
}

#[test]
fn largest_files_and_reveal_paths() {
    let (_dir, root) = fixture();
    // Library's own file: its fixture file is hard-linked from Users/me, and whichever
    // copy a worker counts first wins, which can leave Library empty.
    write(&root.join("Library/prefs.bin"), 64 << 10);
    let mut p = plan(&root, 100 << 20);
    p.firmlinked.push("Users".into());
    let scan = run(p);
    let files = scan.largest_files();
    assert_eq!(files[0].name, "big.bin");
    assert_eq!(files[0].parent, "Users/me");
    assert_eq!(
        scan.reveal_path(SpaceTarget::LargestFile { index: 0 }),
        Some(PathBuf::from("/Users/me/big.bin")),
        "firmlinked top-level folders reveal from /"
    );
    let lib = scan
        .subtree(None)
        .unwrap()
        .children
        .into_iter()
        .find(|c| c.name == "Library")
        .unwrap();
    assert_eq!(
        scan.reveal_path(SpaceTarget::Node {
            id: lib.id.unwrap()
        }),
        Some(root.join("Library"))
    );
}

#[test]
fn cancel_stops_the_walk() {
    let dir = tempfile::tempdir().unwrap();
    write(&dir.path().join("nested/file"), 10);
    let (scan, release, done) = start_blocked(plan(dir.path(), 1 << 30));
    scan.cancel();
    release.send(()).unwrap();
    done.recv_timeout(Duration::from_secs(30)).unwrap();
    assert_eq!(scan.phase(), SpacePhase::Cancelled);
    assert_eq!(scan.progress().items, 0);
    assert!(scan.report(1, 0.0).is_none());
}

#[test]
fn a_running_root_is_drawn_against_used_space() {
    let (_dir, root) = fixture();
    let scan = run(plan(&root, 100 << 20));
    // A finished scan has no unmeasured region; a fresh tree does.
    let (fresh, release, done) = start_blocked(plan(&root, 100 << 20));
    let top = fresh.subtree(None).unwrap();
    fresh.cancel();
    release.send(()).unwrap();
    done.recv_timeout(Duration::from_secs(30)).unwrap();
    assert_eq!(top.unmeasured_bytes, Some((100 << 20) as f64 - 1_000.0));
    assert!(scan.subtree(None).unwrap().unmeasured_bytes.is_none());
}

fn start_blocked(mut plan: ScanPlan) -> (Arc<Scan>, mpsc::Sender<()>, mpsc::Receiver<()>) {
    let (entered, entry) = mpsc::channel();
    let (release, gate) = mpsc::channel();
    let (finished, done) = mpsc::channel();
    plan.threads = 1;
    let first = std::sync::Mutex::new(Some((entered, gate)));
    let scan = Scan::start(
        plan,
        move || Blocked(first.lock_ok().take()),
        move || {
            let _ = finished.send(());
        },
    )
    .unwrap();
    entry.recv_timeout(Duration::from_secs(30)).unwrap();
    (scan, release, done)
}

/// Holds the root listing before the walk can reach any file entries.
struct Blocked(Option<(mpsc::Sender<()>, mpsc::Receiver<()>)>);

impl Lister for Blocked {
    fn list(&mut self, path: &Path, dev: u64, listing: &mut Listing) -> Result<(), ListError> {
        if let Some((entered, gate)) = self.0.take() {
            let _ = entered.send(());
            let _ = gate.recv();
        }
        StdLister::default().list(path, dev, listing)
    }
}

#[test]
fn highlights_show_firmlinked_folders_from_root_and_the_rest_under_the_scan_root() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().to_path_buf();
    write(&root.join("Users/me/Movies/a.mov"), 200 << 10);
    write(&root.join("Applications/Big.app/bin"), 150 << 10);
    let mut p = plan(&root, 1 << 30);
    p.firmlinked.push("Users".into());
    let scan = run(p);
    let paths: Vec<String> = scan
        .highlights_over(100 << 10, 8)
        .into_iter()
        .map(|h| h.path)
        .collect();
    assert_eq!(
        paths,
        [
            "/Users/me/Movies".to_owned(),
            root.join("Applications/Big.app").display().to_string(),
        ]
    );
}

#[test]
fn the_highlight_floor_is_a_gibibyte_or_half_a_percent_of_used_space() {
    let dir = tempfile::tempdir().unwrap();
    let small = run(plan(dir.path(), 100 << 30));
    assert_eq!(small.highlight_floor(), 1 << 30);
    let big = run(plan(dir.path(), 1000 << 30));
    assert_eq!(big.highlight_floor(), (1000 << 30) / 200);
}

struct OrderedLister(bool);

impl Lister for OrderedLister {
    fn list(&mut self, dir: &Path, dev: u64, out: &mut Listing) -> Result<(), ListError> {
        if dir.ends_with("denied") {
            return Err(ListError::Unreadable);
        }
        StdLister::default().list(dir, dev, out)?;
        out.dirs.sort();
        if self.0 {
            out.dirs.reverse();
        }
        for f in &mut out.files {
            if &*f.name == "huge" {
                f.bytes = 1 << 32;
            }
        }
        Ok(())
    }
}

fn dashboard(plan: ScanPlan, reverse: bool) -> Arc<Scan> {
    let (tx, rx) = mpsc::channel();
    let scan = Scan::start_with_projection(
        plan,
        move || OrderedLister(reverse),
        move || tx.send(()).unwrap(),
        true,
    )
    .unwrap();
    rx.recv_timeout(Duration::from_secs(30)).unwrap();
    scan
}

#[test]
fn folded_outputs_belong_to_nearest_checkout_independent_of_link_order() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    for file in [
        "repo/.git",
        "repo/Cargo.toml",
        "repo/nested/.git",
        "repo/nested/pkg/package.json",
        "repo/nested/pkg/node_modules/.git",
        "repo/nested/pkg/node_modules/package.json",
        "plain/package.json",
        "loose/node_modules/pkg/.git",
        "loose/node_modules/pkg/package.json",
    ] {
        write(&root.join(file), 0);
    }
    write(&root.join("repo/target/build"), 2 << 20);
    write(
        &root.join("repo/nested/pkg/node_modules/.next/bundle"),
        8192,
    );
    write(&root.join("repo/target/shared"), 4096);
    fs::hard_link(
        root.join("repo/target/shared"),
        root.join("repo/nested/pkg/node_modules/shared"),
    )
    .unwrap();
    write(&root.join("plain/.next/output"), 8192);
    write(&root.join("plain/target/junk"), 4096);
    write(&root.join("loose/node_modules/pkg/.next/junk"), 4096);
    write(&root.join("huge"), 1);
    let expected =
        run(plan(root, 1 << 33)).progress().measured - alloc(&root.join("huge")) + (1 << 32);
    for (threads, reverse) in [(1, false), (1, true), (4, true)] {
        let mut plan = plan(root, 1 << 33);
        plan.threads = threads;
        let scan = dashboard(plan, reverse);
        let index = scan.snapshot().unwrap();
        assert_eq!(scan.progress().measured, expected);
        assert!(index.shared && !index.partial);
        let measured: Vec<_> = index
            .outputs
            .iter()
            .map(|o| {
                (
                    o.location(),
                    o.checkout(),
                    o.path.as_path(),
                    o.dependencies,
                    o.bytes,
                )
            })
            .collect();
        assert_eq!(
            measured,
            [
                (
                    Path::new("plain"),
                    false,
                    Path::new("plain/.next"),
                    false,
                    alloc(&root.join("plain/.next/output"))
                ),
                (
                    Path::new("repo"),
                    true,
                    Path::new("repo/target"),
                    false,
                    alloc(&root.join("repo/target/build"))
                ),
                (
                    Path::new("repo/nested"),
                    true,
                    Path::new("repo/nested/pkg/node_modules"),
                    true,
                    alloc(&root.join("repo/nested/pkg/node_modules/.next/bundle"))
                ),
            ]
        );
        assert_eq!(scan.output_path(1), Some(root.join("repo/target")));
        let location = scan.resolve(&["repo".into()], None, None).unwrap();
        assert_eq!((location.node, location.exact), (None, false));
    }
}

#[test]
fn largest_uses_native_parent_and_hints_stop_at_the_last_unique_directory() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    write(&root.join("folder/huge"), 1);
    write(&root.join("folder/folded"), 8192);
    write(&root.join("folder/tiny/hidden"), 4096);
    let scan = dashboard(plan(root, 1 << 33), false);
    let folder = scan
        .resolve(&["folder".into()], None, None)
        .unwrap()
        .node
        .unwrap();
    for (name, exact) in [("folded", true), ("hidden", false)] {
        let file = scan
            .largest_files()
            .into_iter()
            .find(|f| f.name == name)
            .unwrap();
        let found = scan
            .resolve(&["..".into()], Some(file.index), None)
            .unwrap();
        assert_eq!((found.node, found.exact), (Some(folder), exact));
    }
    for invalid in [
        vec!["folder".into(), "..".into()],
        vec!["bad/name".into()],
        vec!["".into()],
        vec!["x".repeat(16385)],
        vec!["folder".into(); 65],
    ] {
        let found = scan.resolve(&invalid, None, None).unwrap();
        assert_eq!((found.node, found.exact), (None, false));
    }
    assert!(scan.resolve(&[], Some(999), None).is_none());
}

#[test]
fn denied_subtrees_leave_measured_bytes_and_invalidate_the_checkout() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    write(&root.join(".git"), 0);
    write(&root.join("package.json"), 0);
    write(&root.join(".next/output"), 8192);
    write(&root.join(".next/denied/unseen"), 4096);
    let scan = dashboard(plan(root, 1 << 20), true);
    let index = scan.snapshot().unwrap();
    assert!(index.partial && !index.truncated);
    assert_eq!(
        (index.outputs[0].complete(), index.outputs[0].bytes),
        (false, alloc(&root.join(".next/output")))
    );
}

struct ManyProjects;

impl Lister for ManyProjects {
    fn list(&mut self, dir: &Path, _dev: u64, out: &mut Listing) -> Result<(), ListError> {
        let root = dir.ancestors().find(|p| p.exists()).unwrap();
        let meta = fs::metadata(root).unwrap();
        use std::os::unix::fs::MetadataExt;
        out.identity = Some((&meta).into());
        if dir == root {
            out.dirs
                .extend((0..4097).map(|i| (format!("p{i}").into(), meta.ino())));
        } else if dir.ends_with("target") {
            out.files.push(ListedFile {
                name: "blob".into(),
                regular: true,
                bytes: 1024,
                linked: None,
            });
        } else {
            out.dirs.push(("target".into(), meta.ino()));
            out.files.push(ListedFile {
                name: "Cargo.toml".into(),
                regular: true,
                bytes: 0,
                linked: None,
            });
        }
        Ok(())
    }
}

#[test]
fn cap_stops_indexing_but_finishes_the_volume() {
    let dir = tempfile::tempdir().unwrap();
    let (tx, rx) = mpsc::channel();
    let scan = Scan::start_with_projection(
        plan(dir.path(), 1 << 23),
        || ManyProjects,
        move || tx.send(()).unwrap(),
        true,
    )
    .unwrap();
    rx.recv_timeout(Duration::from_secs(30)).unwrap();
    let index = scan.snapshot().unwrap();
    assert!(index.truncated && index.partial);
    assert_eq!(
        index.outputs.iter().map(|o| o.bytes).sum::<u64>(),
        4096 * 1024
    );
    assert_eq!(scan.report(1, 42.).unwrap().files_bytes, 4097. * 1024.);
}

fn list_one(dir: &Path) -> Result<Listing, ListError> {
    use std::os::unix::fs::MetadataExt;
    let dev = fs::metadata(dir.parent().unwrap()).unwrap().dev();
    let mut listing = Listing::default();
    StdLister::default().list(dir, dev, &mut listing)?;
    Ok(listing)
}

#[test]
fn the_portable_lister_tells_a_refusal_from_a_folder_that_cannot_be_read() {
    use std::os::unix::fs::PermissionsExt;
    let dir = tempfile::tempdir().unwrap();
    let locked = dir.path().join("locked");
    fs::create_dir(&locked).unwrap();
    fs::set_permissions(&locked, fs::Permissions::from_mode(0o000)).unwrap();
    let refused = list_one(&locked).err();
    fs::set_permissions(&locked, fs::Permissions::from_mode(0o755)).unwrap();
    if fs::read_dir(&locked).is_ok() && refused.is_none() {
        return; // Running as root, who may read everything.
    }
    assert_eq!(refused, Some(ListError::Denied));

    // The parent is locked: even the metadata call is refused.
    let inner = locked.join("inner");
    fs::create_dir(&inner).unwrap();
    fs::set_permissions(&locked, fs::Permissions::from_mode(0o000)).unwrap();
    let through_locked = list_one(&inner).err();
    fs::set_permissions(&locked, fs::Permissions::from_mode(0o755)).unwrap();
    assert_eq!(through_locked, Some(ListError::Denied));

    write(&dir.path().join("plain.txt"), 10);
    assert_eq!(
        list_one(&dir.path().join("plain.txt")).err(),
        Some(ListError::Unreadable)
    );
    assert_eq!(
        list_one(&dir.path().join("gone")).err(),
        Some(ListError::Unreadable)
    );
}

#[test]
fn a_cache_mark_survives_pruning_and_a_pruned_folder_takes_its_mark_with_it() {
    use super::tree::{FileEntry, Tree};
    let file = |name: &str, bytes| FileEntry {
        name: name.into(),
        bytes,
    };
    let (mut tree, root) = Tree::with_root("root");
    let subs = tree.record_listing(
        root,
        vec!["cache".into(), "plain".into(), "tiny".into()],
        vec![],
    );
    for id in [subs[0], subs[2]] {
        tree.mark_cache(id);
    }
    tree.record_listing(subs[0], vec![], vec![file("blob", 1_000_000)]);
    tree.record_listing(subs[1], vec![], vec![file("blob", 1_000_000)]);
    tree.record_listing(subs[2], vec![], vec![file("blob", 1)]);

    let marks: Vec<_> = tree
        .breakdown(root)
        .iter()
        .map(|n| (n.name.clone(), n.cache))
        .collect();
    assert_eq!(
        marks,
        [
            ("cache".to_owned(), Some(true)),
            ("plain".to_owned(), Some(false)),
            ("1 smaller item".to_owned(), None),
        ],
        "tiny is folded away, and the files and merged entries carry no flag"
    );
    assert!(tree.get(subs[2]).is_none());
}

#[test]
fn a_symlink_named_like_the_cache_tag_does_not_mark_its_folder() {
    let dir = tempfile::tempdir().unwrap();
    write(&dir.path().join("real/CACHEDIR.TAG"), 10);
    write(&dir.path().join("linked/data.bin"), 1 << 20);
    write(&dir.path().join("linked/target.txt"), 10);
    std::os::unix::fs::symlink("target.txt", dir.path().join("linked/CACHEDIR.TAG")).unwrap();
    write(&dir.path().join("real/data.bin"), 1 << 20);

    let root = run(plan(dir.path(), 100 << 20)).subtree(None).unwrap();
    let marks: Vec<_> = root
        .children
        .iter()
        .filter(|n| n.kind == SpaceKind::Folder)
        .map(|n| (n.name.as_str(), n.cache))
        .collect();
    assert_eq!(marks, [("linked", Some(false)), ("real", Some(true))]);
}
