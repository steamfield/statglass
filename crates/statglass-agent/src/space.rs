//! `space --stdio`: disk space queries on this process's own stdin and stdout, for a scan
//! as root (D-170). `--sudo` starts the same program again through sudo; `--host-id` is
//! that second process, which writes no file, takes no lock and opens no socket.
use std::io::ErrorKind;
use std::os::unix::process::CommandExt;
use std::process::{Command, ExitCode};
use std::sync::Arc;
use std::time::Duration;

use anyhow::Context;
use statglass_engine::disk_space::SpaceService;
use statglass_engine::identity;
use statglass_remote::{
    AgentEnv, AgentLayout, HOST_ID_UNREADABLE, RemoteError, SUDO_MISSING, SUDO_NOT_STARTED,
};
use statglass_schema::HostId;

/// How long the controller may send nothing before it counts as gone. It pings every 15 s;
/// a connection that died without closing would otherwise leave a root process behind.
const SILENCE: Duration = Duration::from_secs(90);

/// Replaces this process with `sudo -n -- <this program> space --stdio --host-id <id>`,
/// where the id is this account's saved one. Returns only when it can't, after one line on
/// stderr that says why, beginning with one of the markers the controller reads:
/// `SUDO_MISSING`, `HOST_ID_UNREADABLE` or `SUDO_NOT_STARTED`.
pub fn through_sudo() -> ExitCode {
    let why = match saved_host_id() {
        Ok(host) => exec_sudo(host),
        Err(error) => format!("{HOST_ID_UNREADABLE}: {error:#}"),
    };
    eprintln!("{why}");
    ExitCode::FAILURE
}

/// The id the agent installed for this account answers with.
fn saved_host_id() -> anyhow::Result<HostId> {
    let paths = AgentLayout::User.paths(&AgentEnv::from_process())?;
    Ok(identity::saved(&paths.data_dir)?)
}

/// Becomes sudo running this program as the process that serves `host`. Returns only when
/// it can't, with the line that says why.
fn exec_sudo(host: HostId) -> String {
    let program = match std::env::current_exe() {
        Ok(program) => program,
        Err(error) => return format!("{SUDO_NOT_STARTED}: finding its own program: {error}"),
    };
    let error = Command::new("sudo")
        // Without a prompt: nobody is there to type a password.
        .args(["-n", "--"])
        .arg(program)
        .args(["space", "--stdio", "--host-id", &host.to_string()])
        // The controller recognizes sudo's own refusals by their English text.
        .env("LC_ALL", "C")
        .exec();
    if error.kind() == ErrorKind::NotFound {
        SUDO_MISSING.to_owned()
    } else {
        format!("{SUDO_NOT_STARTED}: {error}")
    }
}

/// Serves one controller on stdin and stdout as `host`, until it leaves or falls silent.
///
/// # Errors
///
/// When the session ends in any other way than the controller closing it: a broken
/// handshake, an invalid message, or [`SILENCE`] without a byte.
pub async fn serve(host: HostId) -> anyhow::Result<ExitCode> {
    let stream = tokio::io::join(tokio::io::stdin(), tokio::io::stdout());
    let service = Arc::new(SpaceService::with_sudo());
    let record = statglass_engine::host_record(host);
    match statglass_remote::serve_space(stream, record, service, SILENCE).await {
        Err(error) if !hung_up(&error) => Err(error).context("serving disk space queries"),
        _ => Ok(ExitCode::SUCCESS),
    }
}

/// Whether the session ended because the controller closed its side.
fn hung_up(error: &RemoteError) -> bool {
    matches!(
        error,
        RemoteError::Io(io) if matches!(io.kind(), ErrorKind::UnexpectedEof | ErrorKind::BrokenPipe)
    )
}
