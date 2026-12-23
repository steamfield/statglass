//! Linger: a user-layout install, update and restart turn it on, and say so when the
//! host will not let them. Runs the real scripts under this machine's `/bin/sh` against
//! the recording `loginctl` stub; the system layout is covered by the Docker lifecycle.
use super::{AgentLayout, LinuxProbe, Shell, fake_agent, install_with, q, sha, update_with};
use crate::agent_install::flows::restart_with;
use crate::agent_install::probe::AgentStatus;
use crate::agent_install::{linger, unit};
use crate::transport::shell_quote;

const ENABLE: &str = "loginctl enable-linger";
const START_UNIT: &str = "enable --now statglass-agent.service";

/// Checks what the Docker lifecycle and the local tests share: the user layout enabled
/// linger before starting the unit and reported nothing; the system layout never asked.
pub(super) fn assert_linger_handled(shell: &Shell, layout: AgentLayout, status: &AgentStatus) {
    let log = shell.log();
    match layout {
        AgentLayout::System => assert!(!log.contains(ENABLE), "{log}"),
        AgentLayout::User => {
            let enabled = log.find(ENABLE).unwrap_or_else(|| panic!("{log}"));
            let started = log.find(START_UNIT).unwrap_or_else(|| panic!("{log}"));
            assert!(
                enabled < started,
                "linger comes before the unit starts: {log}"
            );
            assert!(shell.exists(&shell.base.join("state/linger")));
        }
    }
    assert!(status.warnings.is_empty(), "{:?}", status.warnings);
}

fn state(shell: &Shell, name: &str) -> std::path::PathBuf {
    shell.base.join("state").join(name)
}

fn set_state(shell: &Shell, name: &str, present: bool) {
    let path = q(&state(shell, name));
    let script = if present {
        format!(": > {path}; chmod a+rw {path}")
    } else {
        format!("rm -f {path}")
    };
    shell.setup(&script);
}

/// A user-layout host with agent v1 installed and linger off again.
async fn installed_without_linger() -> (Shell, LinuxProbe) {
    let shell = Shell::local();
    let v1 = fake_agent("v1", true);
    install_with(&shell, &shell.probe().await, &v1, &sha(&v1), 150)
        .await
        .unwrap();
    set_state(&shell, "linger", false);
    let probe = shell.probe().await;
    (shell, probe)
}

#[tokio::test]
async fn install_turns_linger_on() {
    let shell = Shell::local();
    let v1 = fake_agent("v1", true);
    let status = install_with(&shell, &shell.probe().await, &v1, &sha(&v1), 150)
        .await
        .unwrap();
    assert!(status.running);
    assert_linger_handled(&shell, AgentLayout::User, &status);
}

#[tokio::test]
async fn update_turns_linger_on() {
    let (shell, probe) = installed_without_linger().await;
    let v2 = fake_agent("v2", true);
    let status = update_with(&shell, &probe, &v2, &sha(&v2)).await.unwrap();
    assert_eq!(status.version, "v2");
    assert!(shell.exists(&state(&shell, "linger")));
    assert!(status.warnings.is_empty(), "{:?}", status.warnings);
}

#[tokio::test]
async fn self_updating_agent_update_turns_linger_on() {
    let (shell, _) = installed_without_linger().await;
    let paths = shell.paths.clone();
    let self_updating = "#!/bin/sh\ncase $1 in\nversion) echo '{\"automatic_updates\":true,\"version\":\"v1\"}';;\nstatus) echo '{\"running\":true,\"version\":\"v1\"}';;\nesac\n";
    shell.setup(&format!(
        "printf '%s' {} > {bin}; chmod 755 {bin}",
        shell_quote(self_updating),
        bin = q(&paths.binary)
    ));
    let probe = shell.probe().await;
    let v2 = fake_agent("v2", true);
    let status = update_with(&shell, &probe, &v2, &sha(&v2)).await.unwrap();
    assert!(status.warnings.is_empty(), "{:?}", status.warnings);
    assert!(shell.exists(&state(&shell, "linger")));
}

#[tokio::test]
async fn restart_turns_linger_on() {
    let (shell, probe) = installed_without_linger().await;
    let status = restart_with(&shell, &probe.target().unwrap())
        .await
        .unwrap();
    assert!(status.running);
    assert!(shell.exists(&state(&shell, "linger")));
    assert!(status.warnings.is_empty(), "{:?}", status.warnings);
}

#[tokio::test]
async fn linger_that_is_already_on_gives_no_warning() {
    let shell = Shell::local();
    set_state(&shell, "linger", true);
    let v1 = fake_agent("v1", true);
    let status = install_with(&shell, &shell.probe().await, &v1, &sha(&v1), 150)
        .await
        .unwrap();
    assert!(status.warnings.is_empty(), "{:?}", status.warnings);
    assert!(shell.exists(&state(&shell, "linger")));
}

#[tokio::test]
async fn refused_linger_still_installs_and_says_how_to_fix_it() {
    let shell = Shell::local();
    set_state(&shell, "refuse-linger", true);
    let probe = shell.probe().await;
    let v1 = fake_agent("v1", true);
    let status = install_with(&shell, &probe, &v1, &sha(&v1), 150)
        .await
        .unwrap();
    assert!(status.running, "a refusal must not fail the install");
    assert!(!shell.exists(&state(&shell, "linger")));
    assert_eq!(status.warnings, [linger::not_lingering(&probe.user)]);
    assert!(status.warnings[0].contains(&format!("sudo loginctl enable-linger {}", probe.user)));
}

#[tokio::test]
async fn missing_loginctl_still_installs_and_warns() {
    let shell = Shell::local();
    shell.setup(&format!(
        "printf '%s' {} > {l}; chmod 755 {l}",
        shell_quote("#!/bin/sh\necho 'loginctl: not found' >&2\nexit 127\n"),
        l = q(&shell.base.join("stubs/loginctl"))
    ));
    let probe = shell.probe().await;
    let v1 = fake_agent("v1", true);
    let status = install_with(&shell, &probe, &v1, &sha(&v1), 150)
        .await
        .unwrap();
    assert!(status.running);
    assert_eq!(status.warnings, [linger::not_lingering(&probe.user)]);
}

#[tokio::test]
async fn a_refused_update_still_reports_the_warning() {
    let (shell, probe) = installed_without_linger().await;
    set_state(&shell, "refuse-linger", true);
    let v2 = fake_agent("v2", true);
    let status = update_with(&shell, &probe, &v2, &sha(&v2)).await.unwrap();
    assert_eq!(status.version, "v2");
    assert_eq!(status.warnings.len(), 1, "{:?}", status.warnings);
}

/// The system layout's unit does not depend on a login, and a rollback leaves linger as
/// the failed attempt found it. The system layout cannot run under a local shell (it
/// writes to `/usr/local`), so its scripts are read here and run in the Docker lifecycle.
#[test]
fn only_a_user_start_touches_linger() {
    let user = LinuxProbe::parse("uid=1000\nuser=ann\nhome=/home/ann\nsha256=shasum\n").unwrap();
    let system = LinuxProbe::parse("uid=0\nuser=root\nhome=/root\nsha256=shasum\n").unwrap();
    let user = user.target().unwrap().words().unwrap();
    let system = system.target().unwrap().words().unwrap();
    for script in [
        unit::activate(&user, "{}"),
        unit::restart(&user),
        unit::restart_service(&user),
    ] {
        assert!(script.contains(ENABLE), "{script}");
    }
    for script in [
        unit::activate(&system, "{}"),
        unit::restart(&system),
        unit::restart_service(&system),
        unit::request_update(&system),
        unit::roll_back(&user),
        unit::roll_back(&system),
    ] {
        assert!(!script.contains("loginctl"), "{script}");
    }
}

#[test]
fn setup_says_linger_will_be_turned_on_only_when_it_is_off() {
    let host = |linger: &str| {
        LinuxProbe::parse(&format!(
            "uid=1000\nuser=ann\nhome=/home/ann\nsha256=shasum\n{linger}"
        ))
        .unwrap()
    };
    assert!(host("linger=yes\n").warnings().is_empty());
    for off in ["linger=no\n", ""] {
        let warnings = host(off).warnings();
        assert_eq!(warnings.len(), 1, "{off:?}");
        assert!(warnings[0].contains("turns linger on"), "{}", warnings[0]);
        assert!(warnings[0].contains("sudo loginctl enable-linger ann"));
    }
}
