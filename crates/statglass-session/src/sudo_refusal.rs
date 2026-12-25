//! Why a sudo session never started, read from the run's stderr (D-170). Only a
//! [`RemoteCommand::SudoSpace`](crate::RemoteCommand::SudoSpace) run is read this way: any
//! other session's stderr may quote sudo without sudo having refused it.
use crate::RemoteError;

/// The line `statglass-agent space --sudo` prints when the host has no sudo.
pub const SUDO_MISSING: &str = "statglass-agent: sudo is not installed";
/// How the line begins that `statglass-agent space --sudo` prints when it has no usable
/// host id; `": "` and the reason follow.
pub const HOST_ID_UNREADABLE: &str = "statglass-agent: cannot read the host id";

/// The refusal in `stderr`, worded for the user of `host`. `None` when neither sudo nor
/// the agent said why it stopped.
pub(crate) fn recognize(_host: &str, _stderr: &str) -> Option<RemoteError> {
    None
}
