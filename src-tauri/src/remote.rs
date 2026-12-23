//! Remote monitoring of other Macs (D-104) and Linux agents (D-116): shell adapters,
//! saved hosts and host-specific history. Transport, protocol state machines and agent
//! installation live in statglass-remote.
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use statglass_remote::{
    ControlRequest, ControlResponse, EndpointConfig, HostServer, Mirror, RemoteCommand,
    RemoteSource, SocketPaths,
};
use statglass_schema::lock::LockExt;
use statglass_schema::{HostId, HostRecord, Tier};
use tauri::{AppHandle, Manager, State};
use uuid::Uuid;

use crate::error::CommandError;
use crate::history::History;
use crate::live::LiveFeed;
use crate::state::AppState;

/// A missing per-user config is guidance, not a connection failure: OpenSSH can
/// also use defaults, the system config, and an agent. Never read private keys.
fn ssh_config_status(path: &std::path::Path) -> Result<RemoteSshConfigStatus, CommandError> {
    match std::fs::metadata(path) {
        Ok(metadata) if metadata.is_file() => Ok(RemoteSshConfigStatus::Present),
        Ok(_) => Err(failure("~/.ssh/config must be a file, not a directory")),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            Ok(RemoteSshConfigStatus::Missing)
        }
        Err(error) => Err(failure(format!("Could not check ~/.ssh/config: {error}"))),
    }
}

#[tauri::command]
#[specta::specta]
pub fn remote_ssh_config_status(app: AppHandle) -> Result<RemoteSshConfigStatus, CommandError> {
    ssh_config_status(&app.path().home_dir().map_err(failure)?.join(".ssh/config"))
}

#[derive(Clone, Debug, Serialize, Deserialize)]
struct SavedHost {
    config: RemoteHostConfig,
    record: HostRecord,
    /// What the SSH session runs. Hosts saved before Linux support stored the Mac
    /// helper's path as `helper_path`, which reads as [`RemoteCommand::MacHelper`].
    #[serde(default, alias = "helper_path")]
    command: RemoteCommand,
    /// The version the host last reported, so an offline host still shows one after
    /// this app restarts (D-123).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    last_agent_version: Option<String>,
}
impl SavedHost {
    fn endpoint(&self) -> EndpointConfig {
        EndpointConfig {
            lan: self.config.lan.clone(),
            tailscale: self.config.tailscale.clone(),
            command: self.command.clone(),
        }
    }
    fn is_linux(&self) -> bool {
        matches!(self.command, RemoteCommand::Agent { .. })
    }
}

/// Reads `remote-hosts.json` one host at a time, so a host this build can't read is
/// skipped instead of dropping every saved host. Returns what could not be read.
fn parse_saved(bytes: &[u8]) -> (BTreeMap<HostId, SavedHost>, Vec<String>) {
    let entries: BTreeMap<String, serde_json::Value> = match serde_json::from_slice(bytes) {
        Ok(entries) => entries,
        Err(e) => return (BTreeMap::new(), vec![e.to_string()]),
    };
    let mut saved = BTreeMap::new();
    let mut errors = Vec::new();
    for (key, value) in entries {
        match (
            Uuid::parse_str(&key),
            serde_json::from_value::<SavedHost>(value),
        ) {
            (Ok(id), Ok(host)) => {
                saved.insert(HostId(id), host);
            }
            (Err(e), _) => errors.push(format!("{key}: {e}")),
            (_, Err(e)) => errors.push(format!("{key}: {e}")),
        }
    }
    (saved, errors)
}
/// The shell adapter and transport sink share one store without per-query allocation.
struct RegisteredMirror {
    history: Arc<History>,
    sink: Arc<Mirror>,
}

/// Local history and every mirror have independent lifecycle and write failures.
#[derive(Default)]
pub struct RemoteManager {
    saved: Mutex<BTreeMap<HostId, SavedHost>>,
    setups: Mutex<BTreeMap<String, tokio::sync::watch::Sender<bool>>>,
    trust: Mutex<BTreeMap<String, (std::time::Instant, statglass_remote::trust::TrustCandidate)>>,
    statuses: Mutex<BTreeMap<HostId, RemoteHostStatus>>,
    emitted_clock_offsets: Mutex<BTreeMap<HostId, f64>>,
    updates: Mutex<BTreeMap<HostId, progress::TrackedUpdate>>,
    rr: Mutex<BTreeMap<HostId, statglass_remote::rr::RrJob>>,
    rr_sessions: Mutex<BTreeMap<HostId, Uuid>>,
    rr_task: Mutex<Option<tauri::async_runtime::JoinHandle<()>>>,
    event_pending: std::sync::atomic::AtomicBool,
    mirrors: Mutex<BTreeMap<HostId, RegisteredMirror>>,
    sources: Mutex<BTreeMap<HostId, Arc<RemoteSource>>>,
    monitor: Mutex<Option<crate::remote_network::Monitor>>,
    generations: Mutex<BTreeMap<HostId, Uuid>>,
    watchers: Mutex<BTreeMap<HostId, tauri::async_runtime::JoinHandle<()>>>,
    pub(crate) operation: tokio::sync::Mutex<()>,
    /// Status callbacks save reported versions outside `operation`; this keeps every
    /// write of `remote-hosts.json` whole and in order.
    save: Mutex<()>,
    stop: Mutex<Option<tokio::sync::watch::Sender<bool>>>,
    metrics_stop: Mutex<Option<tokio::sync::watch::Sender<bool>>>,
}
impl RemoteManager {
    pub fn history(&self, host: HostId) -> Result<Arc<History>, CommandError> {
        self.mirrors
            .lock_ok()
            .get(&host)
            .map(|m| m.history.clone())
            .ok_or(CommandError::UnknownHost { host })
    }
    pub fn now_ms(&self, host: HostId) -> i64 {
        self.sources
            .lock_ok()
            .get(&host)
            .and_then(|s| s.clock().now_ms())
            .unwrap_or_else(statglass_engine::wall_ms)
    }
    /// The remote host's source, to ask it queries (D-117).
    pub fn source(&self, host: HostId) -> Result<Arc<RemoteSource>, CommandError> {
        self.sources
            .lock_ok()
            .get(&host)
            .cloned()
            .ok_or(CommandError::UnknownHost { host })
    }
    pub(crate) fn alert_rules_source(
        &self,
        local: HostId,
        host: HostId,
    ) -> Result<Arc<RemoteSource>, CommandError> {
        if host == local {
            return Err(CommandError::InvalidArgument {
                message: "This Mac's alert rules are set in its Alerts page".into(),
            });
        }
        {
            let saved = self.saved.lock_ok();
            let saved_host = saved.get(&host).ok_or(CommandError::UnknownHost { host })?;
            if !saved_host.is_linux() {
                return Err(CommandError::InvalidArgument {
                    message: format!(
                        "Alert rules on {} are set on that Mac",
                        saved_host.config.name
                    ),
                });
            }
        }
        self.source(host)
    }

    pub fn sources(&self) -> Vec<Arc<RemoteSource>> {
        self.sources.lock_ok().values().cloned().collect()
    }
    pub fn controller_battery_changed(&self, on_battery: bool) {
        for source in self.sources.lock_ok().values() {
            source.set_controller_on_battery(on_battery);
        }
    }
    /// A saved host's enabled flag and current status, for the CLI query socket (D-126).
    pub(crate) fn cli_view(&self, host: HostId) -> Option<(bool, RemoteHostStatus)> {
        let enabled = self.saved.lock_ok().get(&host)?.config.enabled;
        let status = self.statuses.lock_ok().get(&host).cloned();
        let mut status = status.unwrap_or_default();
        self.apply_update(host, &mut status);
        self.apply_rr(host, &mut status);
        Some((enabled, status))
    }
    /// Every saved host's id, name and current status (with any agent update in
    /// progress), for the host-offline watch. Takes the two locks one after the other.
    pub(crate) fn saved_statuses(&self) -> Vec<SavedHostStatus> {
        let names: Vec<(HostId, String)> = self
            .saved
            .lock_ok()
            .iter()
            .map(|(id, h)| (*id, h.config.name.clone()))
            .collect();
        let statuses = self.statuses.lock_ok().clone();
        names
            .into_iter()
            .map(|(host, name)| {
                let mut status = statuses.get(&host).cloned().unwrap_or_default();
                self.apply_update(host, &mut status);
                SavedHostStatus { host, name, status }
            })
            .collect()
    }
    /// Every saved host's record, registered or not.
    pub(crate) fn saved_records(&self) -> Vec<HostRecord> {
        self.saved
            .lock_ok()
            .values()
            .map(|h| h.record.clone())
            .collect()
    }
    pub(crate) fn handover_hosts(&self) -> Vec<crate::handover::RemoteHost> {
        let saved: Vec<_> = self.saved.lock_ok().values().cloned().collect();
        let statuses = self.statuses.lock_ok();
        saved
            .into_iter()
            .map(|host| {
                let os = if host.is_linux() { "Linux" } else { "macOS" };
                let status = statuses.get(&host.record.id);
                let alias = status
                    .filter(|status| status.state == RemoteState::Connected)
                    .and_then(|status| match status.route {
                        Some(RemoteRoute::Lan) => host.config.lan.clone(),
                        Some(RemoteRoute::Tailscale) => host.config.tailscale.clone(),
                        None => None,
                    });
                let aliases = if status.is_some_and(|status| status.identity_changed.is_some()) {
                    Err(
                        "This host’s identity changed. Re-pair it before editing device access."
                            .into(),
                    )
                } else {
                    let mut aliases = Vec::new();
                    for alias in alias.into_iter().chain(
                        host.config
                            .lan
                            .iter()
                            .chain(host.config.tailscale.iter())
                            .cloned(),
                    ) {
                        if !aliases.contains(&alias) {
                            aliases.push(alias);
                        }
                    }
                    Ok(aliases)
                };
                crate::handover::RemoteHost {
                    input: statglass_remote::ssh_config::HandoverInput {
                        host_id: host.record.id,
                        name: host.config.name,
                        os: format!("{os} {}", host.record.info.os_version),
                        lan: host.config.lan,
                        tailscale: host.config.tailscale,
                    },
                    enabled: host.config.enabled,
                    aliases,
                    command: host.command,
                }
            })
            .collect()
    }
    /// Where the host's mirror is complete through. Blocking: reads the mirror's store.
    pub(crate) fn sync_watermark(
        &self,
        host: HostId,
    ) -> Result<statglass_remote::SyncWatermark, CommandError> {
        let sink = self
            .mirrors
            .lock_ok()
            .get(&host)
            .map(|m| m.sink.clone())
            .ok_or(CommandError::UnknownHost { host })?;
        sink.sync_watermark().map_err(failure)
    }
    pub fn recent(&self, host: HostId, from: i64, to: i64) -> Vec<statglass_store::BucketRow> {
        self.mirrors
            .lock_ok()
            .get(&host)
            .map_or_else(Vec::new, |m| m.sink.recent_rows(from, to))
    }
    /// What a read of `tier` cannot show yet because it has not been copied from `host`
    /// ([`Mirror::unsynced`]). A mirror that cannot say still answers the read, without
    /// marking anything. Blocking.
    pub fn unsynced(&self, host: HostId, tier: Tier) -> Vec<(i64, i64)> {
        let Some(sink) = self.mirrors.lock_ok().get(&host).map(|m| m.sink.clone()) else {
            return Vec::new();
        };
        let copying = self
            .statuses
            .lock_ok()
            .get(&host)
            .is_some_and(|status| status.sync == RemoteSync::CatchingUp);
        sink.unsynced(tier, self.now_ms(host), copying)
            .unwrap_or_else(|error| {
                tracing::debug!(%host, %error, "could not tell which history is unsynced");
                Vec::new()
            })
    }
}
/// One saved host as [`RemoteManager::saved_statuses`] reports it.
#[derive(Clone, Debug)]
pub struct SavedHostStatus {
    pub host: HostId,
    /// The name the user gave it.
    pub name: String,
    pub status: RemoteHostStatus,
}
/// The command error for an alert-rule query: the host's refusal of a rule's content is
/// a settings error the rule dialog shows; everything else maps as any remote error.
pub(crate) fn alert_rules_error(error: statglass_remote::RemoteError) -> CommandError {
    match error {
        statglass_remote::RemoteError::InvalidArgument(message) => {
            CommandError::InvalidSettings { message }
        }
        error => error.into(),
    }
}

/// The command error for a Linux agent install, update or restart failure. A function,
/// not a `From` impl: `CommandError` lives in `statglass-ipc`, which never depends on
/// `statglass-remote`, so the orphan rule keeps this mapping in the shell.
pub(crate) fn agent_install_error(
    error: statglass_remote::agent_install::AgentInstallError,
) -> CommandError {
    use statglass_remote::agent_install::AgentInstallError as E;
    let message = error.to_string();
    match error {
        E::Remote(e) => e.into(),
        E::UnsupportedArch(_) | E::NoSystemd { .. } | E::NoUserManager { .. } | E::NoDigestTool => {
            CommandError::RemoteIncompatible { message }
        }
        E::LowDisk { .. } => CommandError::RemoteLowDisk { message },
        E::OtherLayout { .. } | E::AlreadyInstalled { .. } | E::NotInstalled { .. } => {
            CommandError::RemoteAgentConflict { message }
        }
        E::NotRunning { .. } => CommandError::RemoteAgentNotRunning { message },
        // Nothing was replaced; the transfer can be retried.
        E::DigestMismatch { .. } => CommandError::RemoteUnreachable { message },
        E::UpdateFailed { restored, .. } => {
            CommandError::RemoteAgentUpdateFailed { message, restored }
        }
    }
}
impl From<agent_bundle::AgentBundleError> for CommandError {
    fn from(error: agent_bundle::AgentBundleError) -> Self {
        let message = error.to_string();
        match error {
            agent_bundle::AgentBundleError::UnsupportedArch { .. } => {
                Self::RemoteIncompatible { message }
            }
            _ => Self::Internal { message },
        }
    }
}

fn failure(e: impl std::fmt::Display) -> CommandError {
    CommandError::Internal {
        message: e.to_string(),
    }
}
fn host_id(id: &str) -> Result<HostId, CommandError> {
    Uuid::parse_str(id).map(HostId).map_err(failure)
}
fn data_dir(app: &AppHandle) -> Result<PathBuf, CommandError> {
    app.path().app_data_dir().map_err(failure)
}
fn saved_path(app: &AppHandle) -> Result<PathBuf, CommandError> {
    Ok(data_dir(app)?.join("remote-hosts.json"))
}
fn save(app: &AppHandle) -> Result<(), CommandError> {
    let state = app.state::<AppState>();
    write_saved(&state.remotes.save, &state.remotes.saved, &saved_path(app)?)
}
/// Serializes, writes and renames under `lock`, so the file on disk is always one whole
/// snapshot and a later snapshot is never replaced by an earlier one.
fn write_saved(
    lock: &Mutex<()>,
    saved: &Mutex<BTreeMap<HostId, SavedHost>>,
    path: &std::path::Path,
) -> Result<(), CommandError> {
    let _writing = lock.lock_ok();
    let bytes = serde_json::to_vec_pretty(&*saved.lock_ok()).map_err(failure)?;
    let tmp = path.with_extension("json.tmp");
    use std::io::Write;
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let mut file = opts.open(&tmp).map_err(failure)?;
    file.write_all(&bytes).map_err(failure)?;
    file.sync_all().map_err(failure)?;
    std::fs::rename(tmp, path).map_err(failure)
}
fn validate(c: &RemoteHostConfig) -> Result<(), CommandError> {
    if c.name.trim().is_empty()
        || c.name.len() > 128
        || !(10..=10_000).contains(&c.mirror_budget_mb)
    {
        return Err(CommandError::InvalidArgument {
            message: "Enter a name and a mirror budget between 10 and 10000 MB".into(),
        });
    }
    if c.lan.as_deref().is_none_or(str::is_empty)
        && c.tailscale.as_deref().is_none_or(str::is_empty)
    {
        return Err(CommandError::InvalidArgument {
            message: "Enter a LAN or Tailscale SSH alias".into(),
        });
    }
    for alias in [&c.lan, &c.tailscale].into_iter().flatten() {
        if alias.starts_with('-')
            || alias.chars().any(|c| c.is_whitespace() || c.is_control())
            || alias.len() > 255
        {
            return Err(CommandError::InvalidArgument {
                message: "Use an SSH alias or user@host, without arguments".into(),
            });
        }
    }
    Ok(())
}

mod agent_bundle;
mod commands;
mod contracts;
mod progress;
mod registration;
mod rr;
mod server;
mod setup;
mod update_controls;
mod vitals;
pub use commands::*;
pub use contracts::*;
use registration::{discard_host_async, register};
pub use server::{refresh_metrics, shutdown, start};
use setup::probe_routes;
pub use setup::*;
#[cfg(test)]
use setup::{most_actionable, setup_step};
pub use update_controls::*;
pub use vitals::{HostVitals, MemoryPressure};
#[cfg(test)]
#[path = "remote_tests.rs"]
mod tests;
#[cfg(test)]
pub(crate) use tests::alert_rules_test_source;

#[cfg(test)]
mod command_regressions {
    use super::*;

    #[test]
    fn ssh_config_check_distinguishes_missing_files_and_invalid_paths() {
        let dir = tempfile::tempdir().unwrap();
        let config = dir.path().join("config");
        assert_eq!(
            ssh_config_status(&config).unwrap(),
            RemoteSshConfigStatus::Missing
        );
        std::fs::write(&config, "Host studio\n HostName studio.local\n").unwrap();
        assert_eq!(
            ssh_config_status(&config).unwrap(),
            RemoteSshConfigStatus::Present
        );
        assert!(ssh_config_status(dir.path()).is_err());
    }

    #[test]
    fn route_failures_report_the_actionable_error_with_every_message() {
        let error = most_actionable(vec![
            CommandError::RemoteUnreachable {
                message: "lan: Connection refused".into(),
            },
            CommandError::HostKeyUnknown {
                message: "tailscale: Host key verification failed.".into(),
            },
        ])
        .unwrap();
        let CommandError::HostKeyUnknown { message } = error else {
            panic!("expected host_key_unknown, got {error:?}");
        };
        assert!(message.contains("Connection refused"));
        assert!(message.contains("Host key verification failed"));
    }

    #[test]
    fn remote_errors_preserve_actionable_kinds() {
        use statglass_remote::RemoteError;
        for (error, kind) in [
            (RemoteError::Authentication("login".into()), "remote_auth"),
            (RemoteError::HostKey("unknown".into()), "host_key_unknown"),
            (
                RemoteError::Incompatible("arm64".into()),
                "remote_incompatible",
            ),
            (
                RemoteError::Identity("different Mac".into()),
                "remote_identity",
            ),
            (
                RemoteError::InvalidArgument("process history changed; restart expansion".into()),
                "invalid_argument",
            ),
            (
                RemoteError::Unsupported("update the host".into()),
                "remote_unsupported",
            ),
            (
                RemoteError::HistoryUnavailable("history unavailable".into()),
                "history_unavailable",
            ),
            (
                RemoteError::Transport("offline".into()),
                "remote_unreachable",
            ),
            (
                RemoteError::Protocol("invalid".into()),
                "remote_unreachable",
            ),
            (
                RemoteError::Io(std::io::Error::other("offline")),
                "remote_unreachable",
            ),
        ] {
            let command = CommandError::from(error);
            assert!(!command.to_string().is_empty());
            let value = serde_json::to_value(command).unwrap();
            assert_eq!(value["kind"], kind);
            let message = if kind == "history_unavailable" {
                &value["reason"]["message"]
            } else {
                &value["message"]
            };
            assert!(!message.as_str().unwrap().is_empty(), "{value}");
        }
    }

    #[tokio::test]
    async fn stopping_sharing_preserves_login_and_removes_even_if_configure_fails() {
        for fail in [false, true] {
            let hosts = Mutex::new(std::collections::HashMap::from([("mac", true)]));
            let remote_settings = &Mutex::new((true, true));
            let result = finish_removal(
                true,
                configure_stop_sharing(|request| async move {
                    let ControlRequest::Configure {
                        allow_remote_monitoring,
                        launch_at_login,
                        show_menu_bar_icon,
                    } = request
                    else {
                        panic!("expected configure")
                    };
                    assert!(launch_at_login.is_none());
                    assert!(show_menu_bar_icon.is_none());
                    if fail {
                        return Err(CommandError::RemoteUnreachable {
                            message: "offline".into(),
                        });
                    }
                    remote_settings.lock_ok().0 = allow_remote_monitoring;
                    let (sharing, login) = *remote_settings.lock_ok();
                    Ok(ControlResponse {
                        ok: true,
                        message: "Sharing stopped".into(),
                        host: None,
                        allow_remote_monitoring: Some(sharing),
                        show_menu_bar_icon: None,
                        launch_at_login: Some(login),
                        updates: None,
                        pairing: None,
                        pairing_expires_ms: None,
                    })
                }),
                async {
                    hosts.lock_ok().remove("mac");
                    Ok(())
                },
            )
            .await
            .unwrap();
            assert!(hosts.lock_ok().is_empty());
            assert_eq!(remote_settings.lock_ok().0, fail);
            assert!(remote_settings.lock_ok().1, "launch at login stays on");
            assert_eq!(result.is_some(), fail);
        }
    }
}
