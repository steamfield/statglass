//! Enumerate by effective UID so denied reads of other accounts never count as gaps.
use super::libproc;
use std::io;

const PROC_UID_ONLY: u32 = 4;

/// Like list_pids, but proc_listpids returns bytes and filters in the kernel.
pub(super) fn pids(uid: u32) -> io::Result<Vec<i32>> {
    crate::calls::count(crate::calls::Api::Libproc);
    // SAFETY: null buffer requests the required size.
    let bytes = unsafe { libc::proc_listpids(PROC_UID_ONLY, uid, std::ptr::null_mut(), 0) };
    if bytes <= 0 {
        return Err(io::Error::last_os_error());
    }
    let mut pids = vec![0i32; bytes as usize / size_of::<i32>() + 64];
    let capacity = i32::try_from(size_of_val(pids.as_slice())).map_err(io::Error::other)?;
    crate::calls::count(crate::calls::Api::Libproc);
    // SAFETY: capacity is the byte length of the writable PID slice.
    let n = unsafe { libc::proc_listpids(PROC_UID_ONLY, uid, pids.as_mut_ptr().cast(), capacity) };
    if n <= 0 {
        return Err(io::Error::last_os_error());
    }
    if n >= capacity || !(n as usize).is_multiple_of(size_of::<i32>()) {
        return Err(io::Error::other("incomplete process list"));
    }
    pids.truncate(n as usize / size_of::<i32>());
    pids.sort_unstable();
    pids.dedup();
    Ok(pids)
}

/// A gone process cannot own a listener. Other failures leave visibility uncertain.
pub(super) fn inspect(pid: i32, uid: u32) -> io::Result<Option<libc::proc_bsdinfo>> {
    match libproc::bsd_info(pid) {
        Some(info) => Ok((info.pbi_uid == uid && info.pbi_pid == pid as u32).then_some(info)),
        None => {
            let error = io::Error::last_os_error();
            if error.raw_os_error() == Some(libc::ESRCH) {
                Ok(None)
            } else {
                Err(error)
            }
        }
    }
}
