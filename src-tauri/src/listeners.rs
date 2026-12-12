//! Window-scoped, on-demand listener snapshots. The UI never supplies an endpoint.
use crate::{commands::spawn_blocking, error::CommandError, state::AppState, windows::DASHBOARD};
use serde::{Deserialize, Serialize};
use statglass_schema::{HostId, JsSafeInt, lock::LockExt};
use std::{net::SocketAddr, sync::Mutex};
use tauri::{State, WebviewWindow};
use tauri_plugin_opener::OpenerExt;

pub const AVAILABLE: bool = cfg!(all(target_os = "macos", not(feature = "appstore")));

#[derive(Clone, Debug, PartialEq, Serialize, specta::Type)]
pub struct ListenerPublication {
    engine: String,
    id: String,
    name: String,
    private_port: u16,
}

#[derive(Clone, Debug, Serialize, specta::Type)]
pub struct ListenerRow {
    pub pid: i32,
    #[specta(type=JsSafeInt)]
    pub start_time_us: i64,
    pub process: String,
    pub port: u16,
    pub binding: Option<String>,
    pub directory: Option<String>,
    pub checkout: Option<String>,
    pub branch: Option<String>,
    pub publication: Option<ListenerPublication>,
    pub actionable: bool,
}

#[derive(Serialize, specta::Type)]
pub struct ListenerSnapshot {
    snapshot: u32,
    observed_ms: f64,
    unreadable: u32,
    truncated: bool,
    rows: Vec<ListenerRow>,
}

#[derive(Deserialize, specta::Type, Clone, Copy)]
#[serde(rename_all = "snake_case")]
pub enum ListenerAction {
    Copy,
    Http,
    Https,
    Container,
}

#[derive(Default)]
pub struct Registry(Mutex<(u32, Vec<ListenerRow>)>);

impl Registry {
    pub fn clear(&self) -> u32 {
        let mut current = self.0.lock_ok();
        current.0 = current.0.wrapping_add(1);
        current.1.clear();
        current.0
    }
    fn release(&self, id: u32) {
        let mut current = self.0.lock_ok();
        if current.0 == id {
            current.1.clear();
        }
    }
    fn install(&self, snap: &ListenerSnapshot) -> Result<(), CommandError> {
        let mut current = self.0.lock_ok();
        if current.0 != snap.snapshot {
            return Err(changed());
        }
        current.1 = snap.rows.clone();
        Ok(())
    }
    fn get(&self, id: u32, index: u32) -> Result<ListenerRow, CommandError> {
        let current = self.0.lock_ok();
        if current.0 != id {
            return Err(changed());
        }
        current.1.get(index as usize).cloned().ok_or_else(changed)
    }
}

fn failure(message: &str) -> CommandError {
    CommandError::Internal {
        message: message.into(),
    }
}
fn changed() -> CommandError {
    failure("This listener changed. Refresh Ports and try again.")
}
fn guard(state: &AppState, window: &WebviewWindow, host: HostId) -> Result<(), CommandError> {
    state.local_host(host)?;
    if !AVAILABLE || window.label() != DASHBOARD || !state.live.is_visible(DASHBOARD) {
        return Err(failure("Ports is unavailable in this window"));
    }
    Ok(())
}

#[cfg(target_os = "macos")]
fn collect(port: Option<u16>, snapshot: u32) -> Result<ListenerSnapshot, CommandError> {
    let data = statglass_engine::listeners::read(port).map_err(|error| {
        tracing::warn!(%error,"reading local listeners");
        failure("Couldn’t read listeners")
    })?;
    let mut rows: Vec<_> = data
        .rows
        .into_iter()
        .map(|r| ListenerRow {
            pid: r.pid,
            start_time_us: r.start_time_us,
            process: r.process,
            port: r.port,
            binding: r.address.map(|a| a.to_string()),
            directory: r.directory,
            checkout: r.checkout,
            branch: r.branch,
            publication: None,
            actionable: false,
        })
        .collect();
    rows.sort_by(|a, b| (a.port, &a.binding, a.pid).cmp(&(b.port, &b.binding, b.pid)));
    let mut result = ListenerSnapshot {
        snapshot,
        observed_ms: std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_err(|_| failure("Invalid system clock"))?
            .as_secs_f64()
            * 1000.,
        unreadable: data.unreadable,
        truncated: data.truncated,
        rows,
    };
    mark_actions(&mut result);
    Ok(result)
}

#[cfg(not(target_os = "macos"))]
fn collect(_: Option<u16>, _: u32) -> Result<ListenerSnapshot, CommandError> {
    Err(failure("Ports requires macOS"))
}

impl ListenerRow {
    fn socket(&self) -> Option<SocketAddr> {
        Some(SocketAddr::new(
            self.binding.as_ref()?.parse().ok()?,
            self.port,
        ))
    }
    fn same_owner(&self, other: &Self) -> bool {
        self.pid == other.pid
            && self.start_time_us == other.start_time_us
            && self.process == other.process
            && self.port == other.port
            && self.binding == other.binding
            && self.publication == other.publication
    }
}

impl ListenerSnapshot {
    fn owners(&self) -> std::collections::HashMap<u16, std::collections::HashSet<(i32, i64)>> {
        let mut owners = std::collections::HashMap::new();
        for r in &self.rows {
            owners
                .entry(r.port)
                .or_insert_with(std::collections::HashSet::new)
                .insert((r.pid, r.start_time_us));
        }
        owners
    }

    async fn publications(&mut self, state: &AppState) {
        if self.truncated
            || self.unreadable != 0
            || !self.rows.iter().any(|r| {
                matches!(
                    r.process.as_str(),
                    "com.docker.backend"
                        | "com.docker.back"
                        | "OrbStack"
                        | "OrbStack Helper"
                        | "orb"
                )
            })
        {
            return;
        }
        let Some(inventory) = state.docker.listener_ports().await else {
            return;
        };
        let owners = self.owners();
        for row in &mut self.rows {
            if owners[&row.port].len() != 1 {
                continue;
            }
            let Some(socket) = row.socket() else { continue };
            if let Some((engine, id, name, private_port)) =
                inventory.resolve(&row.process, socket.ip(), row.port)
            {
                row.publication = Some(ListenerPublication {
                    engine: engine.into(),
                    id: id.into(),
                    name: name.into(),
                    private_port,
                });
            }
        }
    }
}

#[cfg(any(test, target_os = "macos"))]
fn mark_actions(data: &mut ListenerSnapshot) {
    if data.truncated || data.unreadable != 0 {
        return;
    }
    let owners = data.owners();
    for r in &mut data.rows {
        r.actionable =
            owners[&r.port].len() == 1 && r.socket().is_some_and(|s| s.ip().is_loopback());
    }
}

#[tauri::command]
#[specta::specta]
pub async fn read_listeners(
    window: WebviewWindow,
    state: State<'_, AppState>,
    host: HostId,
    port: Option<u16>,
) -> Result<ListenerSnapshot, CommandError> {
    guard(&state, &window, host)?;
    if port == Some(0) {
        return Err(failure("Choose a TCP port from 1 to 65535"));
    }
    let id = state.listeners.clear();
    let mut snap = spawn_blocking(move || collect(port, id)).await??;
    snap.publications(&state).await;
    guard(&state, &window, host)?;
    state.listeners.install(&snap)?;
    Ok(snap)
}

#[tauri::command]
#[specta::specta]
pub fn release_listeners(
    window: WebviewWindow,
    state: State<'_, AppState>,
    host: HostId,
    snapshot: u32,
) -> Result<(), CommandError> {
    state.local_host(host)?;
    if window.label() == DASHBOARD {
        state.listeners.release(snapshot);
    }
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn listener_action(
    window: WebviewWindow,
    state: State<'_, AppState>,
    host: HostId,
    snapshot: u32,
    row: u32,
    action: ListenerAction,
) -> Result<String, CommandError> {
    guard(&state, &window, host)?;
    let original = state.listeners.get(snapshot, row)?;
    let port = original.port;
    let mut latest = spawn_blocking(move || collect(Some(port), snapshot)).await??;
    latest.publications(&state).await;
    guard(&state, &window, host)?;
    state.listeners.get(snapshot, row)?;
    let fresh = latest
        .rows
        .iter()
        .find(|r| r.same_owner(&original))
        .ok_or_else(changed)?;
    if matches!(action, ListenerAction::Container) {
        if original.publication.is_none() {
            return Err(changed());
        }
        return Ok(String::new());
    }
    if !original.actionable || !fresh.actionable {
        return Err(changed());
    }
    let address = fresh.socket().ok_or_else(changed)?.to_string();
    let scheme = match action {
        ListenerAction::Copy => return Ok(address),
        ListenerAction::Http => "http",
        ListenerAction::Https => "https",
        ListenerAction::Container => return Err(changed()),
    };
    window
        .opener()
        .open_url(format!("{scheme}://{address}/"), None::<&str>)
        .map_err(|_| failure("Couldn’t open the browser"))?;
    Ok(address)
}

#[cfg(test)]
mod tests;
