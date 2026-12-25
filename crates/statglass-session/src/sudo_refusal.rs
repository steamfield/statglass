//! Why a sudo session never started, read from the run's stderr (D-170). Only a
//! [`RemoteCommand::SudoSpace`](crate::RemoteCommand::SudoSpace) run is read this way: any
//! other session's stderr may quote sudo without sudo having refused it.
use crate::RemoteError;

/// The line `statglass-agent space --sudo` prints when the host has no sudo.
pub const SUDO_MISSING: &str = "statglass-agent: sudo is not installed";
/// How the line begins that `statglass-agent space --sudo` prints when it has no usable
/// host id; `": "` and the reason follow.
pub const HOST_ID_UNREADABLE: &str = "statglass-agent: cannot read the host id";
/// How the line begins that `statglass-agent space --sudo` prints when it can't run a sudo
/// that is there; `": "` and the reason follow.
pub const SUDO_NOT_STARTED: &str = "statglass-agent: cannot start sudo";

/// How `sudo -n` says that it would have to ask for a password.
const PASSWORD_WANTED: [&str; 2] = [
    "a password is required",
    // sudo-rs, Ubuntu's default since 25.10.
    "interactive authentication is required",
];
/// How the warning begins that sudo prints, and then carries on, when the host can't look
/// up its own name.
const UNRESOLVED_HOST: &str = "unable to resolve host";

/// The refusal in `stderr`, worded for the user of `host`. `None` when neither sudo nor
/// the agent said why it stopped.
pub(crate) fn recognize(host: &str, stderr: &str) -> Option<RemoteError> {
    agent_refusal(host, stderr)
        .or_else(|| sudo_refusal(host, stderr))
        .map(RemoteError::Refused)
}

/// Why the agent never reached sudo, from its own marker line.
fn agent_refusal(host: &str, stderr: &str) -> Option<String> {
    stderr.lines().map(str::trim).find_map(|line| {
        if line == SUDO_MISSING {
            return Some(format!("sudo isn't installed on {host}."));
        }
        let after = |marker| line.strip_prefix(marker)?.strip_prefix(": ");
        if let Some(reason) = after(HOST_ID_UNREADABLE) {
            return Some(format!(
                "The agent on {host} couldn't read its host id: {reason}"
            ));
        }
        let reason = after(SUDO_NOT_STARTED)?;
        Some(format!("The agent on {host} couldn't start sudo: {reason}"))
    })
}

/// Why sudo didn't run the agent. A wanted password wins over whatever else sudo printed,
/// since it is the one reason with a known remedy; otherwise sudo's first line is shown.
fn sudo_refusal(host: &str, stderr: &str) -> Option<String> {
    let mut reasons = stderr.lines().map(str::trim).filter_map(sudo_reason);
    let first = reasons.next()?;
    let wants_password = std::iter::once(first)
        .chain(reasons)
        .any(|reason| PASSWORD_WANTED.contains(&reason));
    Some(if wants_password {
        format!(
            "sudo on {host} asks for a password. A sudo scan needs passwordless sudo for this login."
        )
    } else {
        format!("sudo on {host} refused: {first}")
    })
}

/// What sudo gives as its reason in `line`. `None` for a harmless warning and for a line
/// that isn't sudo's, such as a login banner's.
fn sudo_reason(line: &str) -> Option<&str> {
    match line.strip_prefix("sudo: ") {
        Some(reason) => (!reason.starts_with(UNRESOLVED_HOST)).then_some(reason),
        None => is_unprefixed_refusal(line).then_some(line),
    }
}

/// Whether `line` is one of the sudoers policy's refusals, which sudo prints without its
/// name in front.
fn is_unprefixed_refusal(line: &str) -> bool {
    let refuses_user =
        line.contains(" is not allowed to execute ") || line.contains(" may not run sudo on ");
    (line.starts_with("Sorry, user ") && refuses_user)
        || line.contains(" is not in the sudoers file")
        || line.contains(" is not allowed to run sudo on ")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_reason_is_told_apart_from_what_surrounds_it() {
        let password =
            "sudo on prod asks for a password. A sudo scan needs passwordless sudo for this login.";
        let cases = [
            (
                "Sorry, user riley may not run sudo on prod.",
                "sudo on prod refused: Sorry, user riley may not run sudo on prod.",
            ),
            (
                "riley is not allowed to run sudo on prod.  This incident will be reported.",
                "sudo on prod refused: riley is not allowed to run sudo on prod.  This incident will be reported.",
            ),
            (
                "Ask an admin for sudo.\nsudo: unable to resolve host prod\nsudo: no valid sudoers sources found, quitting\nsudo: error initializing audit plugin sudoers_audit",
                "sudo on prod refused: no valid sudoers sources found, quitting",
            ),
            (
                "sudo: unable to send audit message\nsudo: a password is required",
                password,
            ),
        ];
        for (stderr, expected) in cases {
            let refusal = recognize("prod", stderr).map(|error| error.to_string());
            assert_eq!(refusal.as_deref(), Some(expected), "{stderr}");
        }
        for banner in [
            "Sorry, user logins are closed tonight.",
            "You need sudo: a password is required for it",
        ] {
            assert!(recognize("prod", banner).is_none(), "{banner}");
        }
    }
}
