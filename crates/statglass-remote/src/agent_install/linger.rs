//! Keeping a user-layout agent running after its login ends: the script step that turns
//! systemd linger on, and the warnings for a host that is still not lingering.
//!
//! The step never fails the script it sits in. Turning linger on needs polkit's consent
//! or root, so a refusal is expected; the verification that follows decides what the
//! caller is told.
use super::Words;
use super::flows::key_values;

/// Turns linger on for the login running the script (by uid when it has no name, as in
/// a bare container), then prints `linger_user=<login>`
/// and `linger=<yes|no|empty>` from `loginctl show-user`. Empty means `loginctl` could
/// not say, which is treated like `no`.
const ENABLE_AND_VERIFY: &str = r#"who=$(id -un 2>/dev/null) || who=$(id -u)
loginctl enable-linger "$who" >/dev/null 2>&1 || true
lingering=$(loginctl show-user "$who" --property=Linger 2>/dev/null) || lingering=
printf "linger_user=%s\nlinger=%s\n" "$who" "${lingering#Linger=}"
"#;

/// The script lines that keep the agent running after logout: the linger step for a user
/// layout, nothing for the system layout, whose unit does not depend on a login.
pub(crate) fn enable_script(w: &Words) -> &'static str {
    if w.user_layout { ENABLE_AND_VERIFY } else { "" }
}

/// The warnings a finished install, update or restart owes the person: one when the
/// script verified that the login is still not lingering, none when linger is on or the
/// script did not run the linger step (system layout).
pub(crate) fn warnings_from_output(output: &str) -> Vec<String> {
    let values = key_values(output);
    let Some(user) = values.get("linger_user").filter(|u| !u.is_empty()) else {
        return Vec::new();
    };
    if values.get("linger") == Some(&"yes") {
        return Vec::new();
    }
    vec![not_lingering(user)]
}

/// The warning for a login that is not lingering, with the command that fixes it.
pub(crate) fn not_lingering(user: &str) -> String {
    format!(
        "{user} is not lingering, so the agent stops when {user} logs out and starts only at their next login. To keep it running, run `sudo loginctl enable-linger {user}`"
    )
}

/// What setup says before an install: linger is off now, and the install will try to
/// turn it on.
pub(crate) fn will_enable(user: &str) -> String {
    format!(
        "{user} is not lingering, so the agent would stop when {user} logs out. The install turns linger on where the host allows it; if it does not, run `sudo loginctl enable-linger {user}`"
    )
}
