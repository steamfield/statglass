//! End-to-end dashboard scans using the production lister and temporary volumes.
use super::*;
use std::fs;
use std::os::unix::fs::{MetadataExt, symlink};

fn scan(service: &SpaceService, root: &Path) -> u32 {
    service.start_plan(folder_plan(root)).unwrap();
    let done = tests::wait(service, SpacePhase::Done);
    assert_eq!(done.phase, SpacePhase::Done);
    done.report_id.unwrap()
}

fn fixture() -> (tempfile::TempDir, SpaceService) {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    fs::create_dir_all(root.join("repo/target")).unwrap();
    fs::write(root.join("repo/.git"), "").unwrap();
    fs::write(root.join("repo/Cargo.toml"), "").unwrap();
    fs::write(root.join("repo/target/data"), [7; 8192]).unwrap();
    fs::create_dir(root.join("other")).unwrap();
    fs::write(root.join("other/file"), [9; 16384]).unwrap();
    let service = SpaceService::with_summary(root, None);
    (dir, service)
}

fn bytes(path: &Path) -> f64 {
    (fs::metadata(path).unwrap().blocks() * 512) as f64
}

#[test]
fn completed_reports_compare_retained_folders_and_outputs_then_forget() {
    let (dir, service) = fixture();
    let root = dir.path();
    let first = scan(&service, root);
    let initial = service.developer_files(first).unwrap();
    let before = bytes(&root.join("repo/target/data"));
    let ordinary = bytes(&root.join("other/file"));
    assert_eq!(
        (
            initial.previous_ms,
            initial.rows[0].previous_bytes,
            initial.rows[0].builds
        ),
        (None, None, before)
    );
    let time = service.report().unwrap().finished_ms;
    fs::write(root.join("repo/target/more"), [1; 4096]).unwrap();
    fs::write(root.join("other/file"), [2; 4096]).unwrap();
    let second = scan(&service, root);
    assert!(service.developer_files(first).is_err());
    let summary = service.developer_files(second).unwrap();
    let row = &summary.rows[0];
    assert_eq!(
        (
            row.checkout,
            row.complete,
            row.dependencies,
            row.builds,
            row.previous_bytes,
            summary.previous_ms
        ),
        (
            true,
            true,
            0.,
            before + bytes(&root.join("repo/target/more")),
            Some(before),
            Some(time)
        )
    );
    let other = service.locate(second, &["other".into()], None).unwrap();
    assert_eq!(
        (
            other.exact,
            other.previous_bytes,
            other.current_bytes,
            other.previous_ms
        ),
        (
            true,
            Some(ordinary),
            Some(bytes(&root.join("other/file"))),
            Some(time)
        )
    );
    service.forget_comparison();
    assert_eq!(
        service
            .locate(second, &["other".into()], None)
            .unwrap()
            .previous_bytes,
        None
    );
    service.start_plan(folder_plan(root)).unwrap();
    service.forget_comparison();
    assert_eq!(
        tests::wait(&service, SpacePhase::Done).phase,
        SpacePhase::Done
    );
    assert_eq!(
        service
            .developer_files(scan(&service, root))
            .unwrap()
            .previous_ms,
        None
    );
    service.clear();
    assert_eq!(
        service
            .developer_files(scan(&service, root))
            .unwrap()
            .previous_ms,
        None
    );
}

#[test]
fn reveal_rejects_stale_handles_swaps_and_replacements() {
    let (dir, service) = fixture();
    let root = dir.path();
    let target = root.join("repo/target");
    let first = scan(&service, root);
    let handle = service.developer_files(first).unwrap().rows[0].folders[0].handle;
    assert_eq!(service.developer_folder(first, handle).unwrap(), target);
    assert!(service.developer_folder(first, u32::MAX).is_err());
    fs::rename(&target, root.join("saved")).unwrap();
    symlink(root.join("saved"), &target).unwrap();
    assert!(service.developer_folder(first, handle).is_err());
    fs::remove_file(&target).unwrap();
    fs::create_dir(&target).unwrap();
    fs::write(target.join("new"), [3; 8192]).unwrap();
    assert!(service.developer_folder(first, handle).is_err());
    let second = scan(&service, root);
    assert!(service.developer_folder(first, handle).is_err());
    assert_eq!(
        service.developer_files(second).unwrap().rows[0].previous_bytes,
        None
    );
    assert_eq!(
        service
            .locate(second, &["repo".into(), "target".into()], None)
            .unwrap()
            .previous_bytes,
        None
    );
    let remote = SpaceService::new();
    let id = scan(&remote, root);
    assert!(remote.developer_files(id).is_err());
    assert!(remote.locate(id, &[], None).is_err());
}

#[test]
fn changed_scope_and_link_classes_invalidate_comparisons() {
    let (dir, service) = fixture();
    let root = dir.path();
    scan(&service, root);
    fs::hard_link(root.join("repo/target/data"), root.join("other/copy")).unwrap();
    let second = scan(&service, root);
    let summary = service.developer_files(second).unwrap();
    assert!(summary.shared_excluded);
    assert_eq!(
        (summary.rows[0].builds, summary.rows[0].previous_bytes),
        (0., None)
    );
    assert_eq!(
        service
            .locate(second, &["other".into()], None)
            .unwrap()
            .previous_bytes,
        None
    );
    let mut changed = folder_plan(root);
    changed.skip.insert("unused".into());
    service.start_plan(changed).unwrap();
    let third = tests::wait(&service, SpacePhase::Done).report_id.unwrap();
    assert_eq!(service.developer_files(third).unwrap().previous_ms, None);
    assert_eq!(
        service
            .developer_files(scan(&service, root))
            .unwrap()
            .previous_ms,
        None
    );
}

#[test]
fn incomplete_scan_does_not_replace_last_complete_measurement() {
    let (dir, service) = fixture();
    let root = dir.path();
    let mut scope = folder_plan(root);
    scope.skip.insert("repo/private".into());
    service.start_plan(scope.clone()).unwrap();
    tests::wait(&service, SpacePhase::Done);
    let first = service.report().unwrap();
    let before = bytes(&root.join("repo/target/data"));
    fs::create_dir(root.join("repo/private")).unwrap();
    fs::write(root.join("repo/target/data"), [2; 16384]).unwrap();
    service.start_plan(scope.clone()).unwrap();
    let second = tests::wait(&service, SpacePhase::Done).report_id.unwrap();
    let limited = service.developer_files(second).unwrap();
    assert!(limited.partial && !limited.rows[0].complete);
    assert_eq!(
        (limited.previous_ms, limited.rows[0].previous_bytes),
        (None, None)
    );
    fs::remove_dir(root.join("repo/private")).unwrap();
    service.start_plan(scope).unwrap();
    let third = tests::wait(&service, SpacePhase::Done).report_id.unwrap();
    let recovered = service.developer_files(third).unwrap();
    assert_eq!(
        (recovered.previous_ms, recovered.rows[0].previous_bytes),
        (Some(first.finished_ms), Some(before))
    );
    assert_eq!(
        service.developer_files(third).unwrap().rows[0].previous_bytes,
        Some(before)
    );
}

#[test]
fn cancelled_rescan_preserves_the_prior_report_and_baseline() {
    let (dir, service) = fixture();
    let root = dir.path();
    let first = scan(&service, root);
    let before = bytes(&root.join("repo/target/data"));
    for i in 0..512 {
        fs::create_dir(root.join(format!("pending{i}"))).unwrap();
    }
    let running = service
        .start_plan(folder_plan(root))
        .unwrap()
        .report_id
        .unwrap();
    assert!(service.developer_files(running).is_err());
    service.cancel();
    assert_eq!(
        tests::wait(&service, SpacePhase::Cancelled).phase,
        SpacePhase::Cancelled
    );
    assert_eq!(
        service.developer_files(first).unwrap().rows[0].builds,
        before
    );
    fs::write(root.join("repo/target/data"), [0; 16384]).unwrap();
    let third = scan(&service, root);
    assert_eq!(
        service.developer_files(third).unwrap().rows[0].previous_bytes,
        Some(before)
    );
}

#[test]
fn skipped_sibling_does_not_hide_complete_checkout_or_imply_a_volume_delta() {
    let (dir, service) = fixture();
    let root = dir.path();
    let mut scope = folder_plan(root);
    scope.skip.insert("other".into());
    let before = bytes(&root.join("repo/target/data"));
    service.start_plan(scope.clone()).unwrap();
    tests::wait(&service, SpacePhase::Done);
    fs::write(root.join("repo/target/data"), [1; 32768]).unwrap();
    service.start_plan(scope).unwrap();
    let id = tests::wait(&service, SpacePhase::Done).report_id.unwrap();
    let summary = service.developer_files(id).unwrap();
    assert!(summary.partial && summary.rows[0].complete);
    assert_eq!(summary.rows[0].previous_bytes, Some(before));
    assert_eq!(
        service
            .locate(id, &["repo".into()], None)
            .unwrap()
            .previous_bytes,
        Some(before)
    );
    assert_eq!(service.locate(id, &[], None).unwrap().previous_bytes, None);
}
