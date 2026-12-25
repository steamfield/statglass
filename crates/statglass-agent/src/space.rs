//! `space --stdio`: disk space queries on this process's own stdin and stdout, for a scan
//! as root (D-170). `--sudo` starts the same program again through sudo; `--host-id` is
//! that second process, which writes no file, takes no lock and opens no socket.
use std::process::ExitCode;

use statglass_schema::HostId;

/// Replaces this process with `sudo -n -- <this program> space --stdio --host-id <id>`,
/// where the id is this account's saved one. Returns only when it can't, after one line on
/// stderr that begins with `SUDO_MISSING` or `HOST_ID_UNREADABLE`.
pub fn through_sudo() -> ExitCode {
    ExitCode::FAILURE
}

/// Serves one controller on stdin and stdout as `host`, until it leaves or falls silent.
///
/// # Errors
///
/// When stdin or stdout can't be opened.
pub async fn serve(_host: HostId) -> anyhow::Result<ExitCode> {
    anyhow::bail!("not built yet")
}
