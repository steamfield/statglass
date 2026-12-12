//! Optional directory evidence from the kernel. Reject nonlocal volumes before
//! opening any path and compare the opened directory to the original vnode.
use std::ffi::CStr;
use std::fs::OpenOptions;
use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
use std::path::Path;

use super::super::disk::with_mounts;

mod checkout;

#[derive(Debug, PartialEq)]
pub(super) struct Location {
    pub directory: String,
    pub checkout: Option<String>,
    pub branch: Option<String>,
}

fn volume_id(id: libc::fsid_t) -> [i32; 2] {
    // SAFETY: Darwin fsid_t contains exactly two int32 fields, private in libc.
    unsafe { std::mem::transmute(id) }
}

/// Snapshot cached mount information once, without refreshing network mounts.
pub(super) fn local_volumes() -> Vec<[i32; 2]> {
    with_mounts(|mounts| {
        mounts
            .iter()
            .filter(|m| m.f_flags & libc::MNT_LOCAL as u32 != 0)
            .map(|m| volume_id(m.f_fsid))
            .collect()
    })
}

fn cwd(pid: i32) -> Option<libc::vnode_info_path> {
    let mut paths = std::mem::MaybeUninit::<libc::proc_vnodepathinfo>::zeroed();
    let size = size_of::<libc::proc_vnodepathinfo>() as i32;
    crate::calls::count(crate::calls::Api::Libproc);
    // SAFETY: paths is writable for size bytes, the SDK's PROC_PIDVNODEPATHINFO layout.
    let n = unsafe {
        libc::proc_pidinfo(
            pid,
            libc::PROC_PIDVNODEPATHINFO,
            0,
            paths.as_mut_ptr().cast(),
            size,
        )
    };
    // SAFETY: the kernel wrote the entire integer and character record.
    (n == size).then(|| unsafe { paths.assume_init().pvi_cdir })
}

/// A denied or stale path removes location evidence only. No argv or environment fallback.
pub(super) fn read(pid: i32, volumes: &[[i32; 2]]) -> Option<Location> {
    let vnode = cwd(pid)?;
    if !volumes.contains(&volume_id(vnode.vip_vi.vi_fsid)) {
        return None;
    }
    let bytes = vnode.vip_path.map(|chunk| chunk.map(|byte| byte as u8));
    let directory = CStr::from_bytes_until_nul(bytes.as_flattened())
        .ok()?
        .to_str()
        .ok()?;
    let path = Path::new(directory);
    if !path.is_absolute() || directory.chars().any(char::is_control) {
        return None;
    }
    let dir = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW_ANY)
        .open(path)
        .ok()?;
    let meta = dir.metadata().ok()?;
    let stat = vnode.vip_vi.vi_stat;
    if meta.dev() != u64::from(stat.vst_dev) || meta.ino() != stat.vst_ino {
        return None;
    }
    let evidence = checkout::find(path, dir, meta.dev());
    let current = cwd(pid)?;
    if current.vip_path != vnode.vip_path
        || current.vip_vi.vi_stat.vst_ino != stat.vst_ino
        || current.vip_vi.vi_stat.vst_dev != stat.vst_dev
    {
        return None;
    }
    Some(Location {
        directory: directory.to_owned(),
        checkout: evidence.as_ref().map(|(name, _)| name.clone()),
        branch: evidence.and_then(|(_, branch)| branch),
    })
}
