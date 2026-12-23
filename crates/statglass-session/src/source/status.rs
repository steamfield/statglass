//! What the shell is told about a source's connection.
use std::sync::Arc;

use crate::network::{self, LocalNetwork};
use crate::{RemoteError, Route, UnreachableKind};
use serde::{Deserialize, Serialize};
use statglass_proto::Hello;
use statglass_schema::{Capabilities, HostId, HostInfo, lock::LockExt};

use super::RemoteSource;

#[derive(Default)]
pub(super) struct PeerFacts {
    info: Option<Arc<HostInfo>>,
    pub(super) capabilities: Capabilities,
}

impl PeerFacts {
    pub(super) fn from_hello(hello: &Hello) -> Self {
        Self {
            info: Some(Arc::new(hello.host.info.clone())),
            capabilities: hello.capabilities.clone(),
        }
    }
}

impl RemoteSource {
    /// Hardware metadata from the most recent successful handshake.
    pub fn peer_info(&self) -> Option<Arc<HostInfo>> {
        self.peer.lock_ok().info.clone()
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum IncompatibleSide {
    Host,
    App,
}

/// Typed classification of why the last remote connection attempt failed.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ConnectionFailureKind {
    Unreachable,
    Timeout,
    Authentication,
    HostKey,
    AgentNotRunning,
    /// The other Mac answered SSH but its StatGlass app is not running.
    AppNotRunning,
    /// The other Mac's StatGlass has remote monitoring turned off.
    MonitoringOff,
    /// Tailscale SSH, not OpenSSH, answered on the host's Tailscale address.
    TailscaleSsh,
    Incompatible,
    IdentityChanged,
    Protocol,
    /// The alias did not resolve on the network this Mac is on.
    NameNotResolved,
    /// The host answered but refused SSH.
    Refused,
    /// This Mac had no route to the host.
    NoRoute,
    /// This Mac had no usable network when the attempt failed.
    LocalOffline,
    /// The failing route is Tailscale and Tailscale is not up on this Mac.
    TailscaleDown,
    /// The phone's local SSH key is missing or locked.
    PhoneKeyUnavailable,
    /// A local signer defect. It blocks every route and outranks network failures.
    /// Reserve this kind for signer defects when classifying remote errors.
    Internal,
}

/// One configured route's failure from the last connection attempt.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct RouteFailure {
    pub route: Route,
    pub kind: ConnectionFailureKind,
}

impl ConnectionFailureKind {
    /// How actionable this cause is for the client. Lower wins when targets fail
    /// differently. Local signer failures block every route and outrank network
    /// and host failures.
    pub fn priority(self) -> u8 {
        match self {
            Self::PhoneKeyUnavailable => 0,
            Self::Internal => 1,
            Self::LocalOffline => 2,
            Self::TailscaleDown => 3,
            Self::MonitoringOff => 4,
            Self::TailscaleSsh => 5,
            Self::AppNotRunning => 6,
            Self::AgentNotRunning => 7,
            Self::Refused => 8,
            Self::Timeout => 9,
            Self::NoRoute => 10,
            Self::NameNotResolved => 11,
            Self::Unreachable => 12,
            Self::Authentication => 13,
            Self::HostKey => 14,
            Self::Incompatible => 15,
            Self::IdentityChanged => 16,
            Self::Protocol => 17,
        }
    }

    /// Of two causes, the one with the lower [`priority`](Self::priority).
    fn most_actionable(self, other: Self) -> Self {
        if other.priority() < self.priority() {
            other
        } else {
            self
        }
    }

    /// The failure kind a connection error reports. Several failed targets report the
    /// most actionable of their causes.
    pub fn from_error(e: &RemoteError) -> Self {
        match e {
            RemoteError::Unreachable { kind, .. } => Self::from_unreachable(*kind),
            RemoteError::Routes(routes) => routes
                .iter()
                .map(|failure| Self::from_error(&failure.error))
                .reduce(Self::most_actionable)
                .unwrap_or(Self::Unreachable),
            RemoteError::Timeout(_) => Self::Timeout,
            RemoteError::Authentication(_) => Self::Authentication,
            RemoteError::PhoneKeyUnavailable(_) => Self::PhoneKeyUnavailable,
            RemoteError::SignerInternal(_) => Self::Internal,
            RemoteError::Pairing(_) => Self::Refused,
            RemoteError::HostKey(_) => Self::HostKey,
            RemoteError::AgentNotRunning(_) => Self::AgentNotRunning,
            RemoteError::AppNotRunning(_) => Self::AppNotRunning,
            RemoteError::MonitoringOff(_) => Self::MonitoringOff,
            RemoteError::TailscaleSsh(_) => Self::TailscaleSsh,
            RemoteError::Incompatible(_) | RemoteError::IncompatiblePeer { .. } => {
                Self::Incompatible
            }
            RemoteError::Identity(_) | RemoteError::IdentityMismatch { .. } => {
                Self::IdentityChanged
            }
            RemoteError::Protocol(_) | RemoteError::Codec(_) => Self::Protocol,
            RemoteError::Internal(_) => Self::Internal,
            RemoteError::Transport(_)
            | RemoteError::Io(_)
            | RemoteError::Busy(_)
            | RemoteError::Unsupported(_)
            | RemoteError::HistoryUnavailable(_)
            | RemoteError::InvalidArgument(_)
            | RemoteError::Refused(_)
            | RemoteError::Stale(_) => Self::Unreachable,
        }
    }

    fn from_unreachable(kind: UnreachableKind) -> Self {
        match kind {
            UnreachableKind::NameNotResolved => Self::NameNotResolved,
            UnreachableKind::Refused => Self::Refused,
            UnreachableKind::NoRoute => Self::NoRoute,
        }
    }
}

/// Each target's cause in `e`: one per target when `e` combines them, the one route of
/// a single-route host, otherwise none.
fn route_failures_of(e: &RemoteError, single_route: Option<Route>) -> Vec<RouteFailure> {
    if let RemoteError::Routes(routes) = e {
        return routes
            .iter()
            .map(|failure| RouteFailure {
                route: failure.route,
                kind: ConnectionFailureKind::from_error(&failure.error),
            })
            .collect();
    }
    single_route
        .map(|route| RouteFailure {
            route,
            kind: ConnectionFailureKind::from_error(e),
        })
        .into_iter()
        .collect()
}

/// `e` followed by the error of each target it combines, in target order.
fn causes(e: &RemoteError) -> impl Iterator<Item = &RemoteError> {
    let routes = match e {
        RemoteError::Routes(routes) => routes.as_slice(),
        _ => &[],
    };
    std::iter::once(e).chain(routes.iter().map(|failure| &failure.error))
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct ConnectionStatus {
    pub connected: bool,
    pub route: Option<Route>,
    pub retrying: bool,
    pub error: Option<String>,
    pub failure_kind: Option<ConnectionFailureKind>,
    pub history_error: Option<String>,
    pub last_seen_ms: Option<i64>,
    pub catching_up: bool,
    /// How much of a long catch-up has arrived, 0 to 100. `None` when history is current,
    /// only briefly behind, or not syncing.
    pub sync_percent: Option<u8>,
    pub clock_offset_ms: i64,
    /// The connected peer's `Hello.app_version`, kept after it disconnects so the
    /// shell can offer an agent update while the host is offline.
    pub remote_version: Option<String>,
    /// The last attempt found an incompatible peer ([`RemoteError::Incompatible`]) on some
    /// route; only a coordinated upgrade reconnects that route. The source still retries
    /// when another route failed for a reason that may pass.
    pub incompatible: bool,
    pub incompatible_side: Option<IncompatibleSide>,
    /// The id a host answered with when it is not the paired one
    /// ([`RemoteError::IdentityMismatch`]), so the shell can offer re-pairing.
    pub identity_changed: Option<HostId>,
    /// One failure per target when the connection error combines them, or the one
    /// target of a single-target endpoint. Empty if no cause is attributable to a route.
    pub route_failures: Vec<RouteFailure>,
    /// This Mac's wall-clock time of the next automatic attempt; `None` while dialing,
    /// connected, waiting for the network or waiting for a manual retry.
    pub next_attempt_ms: Option<i64>,
    /// Consecutive failed attempts since the last connection; 0 once connected.
    pub attempt: u32,
    /// A connection attempt is in flight.
    pub dialing: bool,
    /// This Mac is offline; the source waits for a network change instead of a timer.
    pub waiting_for_network: bool,
}
impl ConnectionStatus {
    /// Refines `failure_kind` and `route_failures` against this Mac's network at
    /// failure time (offline, Tailscale down).
    pub fn apply_network(&mut self, net: LocalNetwork) {
        for failure in &mut self.route_failures {
            failure.kind = network::refine(failure.kind, failure.route, net);
        }
        let refined_by_route = self
            .route_failures
            .iter()
            .map(|failure| failure.kind)
            .reduce(ConnectionFailureKind::most_actionable);
        if let Some(kind) = refined_by_route {
            self.failure_kind = Some(kind);
            return;
        }
        // Without a route to refine against, only "this Mac is offline" can be said, and
        // not over a refusal, which proves a host answered.
        if !net.online
            && let Some(kind) = self.failure_kind
            && network::is_network_kind(kind)
            && kind != ConnectionFailureKind::Refused
        {
            self.failure_kind = Some(ConnectionFailureKind::LocalOffline);
        }
    }

    /// Marks a connection attempt as in flight, with no automatic attempt scheduled.
    pub(super) fn begin_dial(&mut self) {
        self.connected = false;
        self.retrying = true;
        self.dialing = true;
        self.next_attempt_ms = None;
        self.waiting_for_network = false;
        // A retry, a lost route or a move to a better one ends a session with no failure.
        self.catching_up = false;
        self.sync_percent = None;
    }

    /// Records a connected session on `route` with the peer's reported app version.
    pub(super) fn record_connected(&mut self, route: Route, remote_version: String) {
        self.connected = true;
        self.route = Some(route);
        self.retrying = false;
        self.dialing = false;
        self.attempt = 0;
        self.next_attempt_ms = None;
        self.waiting_for_network = false;
        self.error = None;
        self.failure_kind = None;
        self.route_failures.clear();
        self.identity_changed = None;
        self.incompatible = false;
        self.incompatible_side = None;
        self.remote_version = Some(remote_version);
    }

    /// Whether the recorded failure is retryable and happened while this Mac was
    /// offline, so the next attempt waits for the network instead of a timer.
    pub(super) fn offline_failure(&self) -> bool {
        self.retrying && self.failure_kind == Some(ConnectionFailureKind::LocalOffline)
    }

    /// Publishes the wait after a failed attempt: `attempt` failures so far and the
    /// wall-clock time of the next automatic attempt. `None` after a retryable failure
    /// means the source waits for the network; after any other, for a manual retry.
    pub(super) fn schedule_retry(&mut self, attempt: u32, next_attempt_ms: Option<i64>) {
        self.dialing = false;
        self.attempt = attempt;
        self.next_attempt_ms = next_attempt_ms;
        self.waiting_for_network = self.retrying && next_attempt_ms.is_none();
    }

    /// Records that the source stopped: nothing is in flight or scheduled.
    pub(super) fn record_stopped(&mut self) {
        self.connected = false;
        self.retrying = false;
        self.catching_up = false;
        self.sync_percent = None;
        self.dialing = false;
        self.next_attempt_ms = None;
        self.waiting_for_network = false;
    }

    pub(super) fn record_panic(&mut self) {
        self.record_stopped();
        self.error = Some("The remote session stopped unexpectedly".into());
        self.failure_kind = Some(ConnectionFailureKind::Internal);
        self.route_failures.clear();
        self.identity_changed = None;
        self.incompatible = false;
        self.incompatible_side = None;
    }

    /// Records a failed connection attempt. The identity and compatibility facts come from
    /// the first route that carries them, so a mixed failure still offers re-pairing or an
    /// update while it retries. `single_route` is set for a single-target endpoint.
    pub(super) fn record_failure(&mut self, e: &RemoteError, single_route: Option<Route>) {
        self.connected = false;
        self.route_failures = route_failures_of(e, single_route);
        self.error = Some(e.to_string());
        self.failure_kind = Some(ConnectionFailureKind::from_error(e));
        self.identity_changed = causes(e).find_map(|cause| match cause {
            RemoteError::IdentityMismatch { actual, .. } => Some(*actual),
            _ => None,
        });
        self.incompatible = causes(e).any(|cause| {
            matches!(
                cause,
                RemoteError::Incompatible(_) | RemoteError::IncompatiblePeer { .. }
            )
        });
        let peer = causes(e).find_map(|cause| match cause {
            RemoteError::IncompatiblePeer { version, side, .. } => Some((version, *side)),
            _ => None,
        });
        self.incompatible_side = peer.and_then(|(_, side)| side);
        if let Some((version, _)) = peer {
            self.remote_version = Some(version.clone());
        }
        self.catching_up = false;
        self.sync_percent = None;
        self.retrying = e.retryable();
    }
}

#[cfg(test)]
mod network_tests;

#[cfg(test)]
mod tests {
    use super::ConnectionFailureKind;

    #[test]
    fn an_incompatible_peer_keeps_its_version_until_it_reconnects() {
        let mut status = super::ConnectionStatus {
            remote_version: Some("0.2.0".into()),
            ..Default::default()
        };
        status.record_failure(
            &crate::RemoteError::IncompatiblePeer {
                version: "0.1.0".into(),
                reason: "protocol 1 is below 2".into(),
                side: Some(super::IncompatibleSide::Host),
            },
            None,
        );
        assert!(status.incompatible && !status.retrying);
        assert_eq!(
            status.failure_kind,
            Some(ConnectionFailureKind::Incompatible)
        );
        assert_eq!(status.remote_version.as_deref(), Some("0.1.0"));
        assert_eq!(
            status.incompatible_side,
            Some(super::IncompatibleSide::Host)
        );
        let mut reconnected = status.clone();
        reconnected.record_connected(crate::Route::Lan, "0.2.0".into());
        assert_eq!(reconnected.incompatible_side, None);
        status.record_failure(&crate::RemoteError::Transport("offline".into()), None);
        assert!(!status.incompatible && status.retrying);
        assert_eq!(status.incompatible_side, None);
        assert_eq!(
            status.failure_kind,
            Some(ConnectionFailureKind::Unreachable)
        );
        assert_eq!(status.remote_version.as_deref(), Some("0.1.0"));
    }

    #[test]
    fn record_failure_maps_every_typed_variant() {
        let mut status = super::ConnectionStatus::default();
        let cases = [
            (
                crate::RemoteError::Timeout("timed out".into()),
                ConnectionFailureKind::Timeout,
                true,
            ),
            (
                crate::RemoteError::Authentication("denied".into()),
                ConnectionFailureKind::Authentication,
                false,
            ),
            (
                crate::RemoteError::HostKey("changed".into()),
                ConnectionFailureKind::HostKey,
                false,
            ),
            (
                crate::RemoteError::AgentNotRunning("server".into()),
                ConnectionFailureKind::AgentNotRunning,
                true,
            ),
            (
                crate::RemoteError::Identity("mismatch".into()),
                ConnectionFailureKind::IdentityChanged,
                false,
            ),
            (
                crate::RemoteError::Protocol("bad frame".into()),
                ConnectionFailureKind::Protocol,
                false,
            ),
        ];
        for (error, kind, retryable) in cases {
            status.record_failure(&error, None);
            assert_eq!(status.failure_kind, Some(kind));
            assert_eq!(status.retrying, retryable);
        }
    }

    /// One failed attempt scheduled the way `run()` schedules it, at wall time 1000 ms.
    fn failed_attempt(error: crate::RemoteError, online: bool) -> super::ConnectionStatus {
        let mut backoff = super::super::backoff::Backoff::new();
        let mut status = super::ConnectionStatus::default();
        status.begin_dial();
        assert!(status.dialing && status.retrying);
        status.record_failure(&error, Some(crate::Route::Lan));
        status.apply_network(crate::network::LocalNetwork {
            online,
            tailscale_up: true,
            lan_up: online,
        });
        let wait = if status.retrying {
            backoff.next_wait(status.offline_failure(), 1_000)
        } else {
            None
        };
        status.schedule_retry(backoff.attempt(), wait.map(|(_, at_ms)| at_ms));
        status
    }

    #[test]
    fn a_failure_while_offline_waits_for_the_network_instead_of_a_timer() {
        let status = failed_attempt(crate::RemoteError::Timeout("timed out".into()), false);
        assert!(status.waiting_for_network && !status.dialing);
        assert_eq!((status.next_attempt_ms, status.attempt), (None, 0));
    }

    #[test]
    fn an_online_failure_publishes_its_next_attempt() {
        let status = failed_attempt(crate::RemoteError::Timeout("timed out".into()), true);
        assert!(!status.waiting_for_network && !status.dialing);
        assert_eq!((status.next_attempt_ms, status.attempt), (Some(2_000), 1));
    }

    #[test]
    fn a_refusal_while_offline_keeps_the_timer_because_the_host_answered() {
        let refused = crate::RemoteError::Unreachable {
            kind: crate::UnreachableKind::Refused,
            detail: "Connection refused".into(),
        };
        let status = failed_attempt(refused, false);
        assert!(!status.waiting_for_network);
        assert_eq!(status.next_attempt_ms, Some(2_000));
    }

    #[test]
    fn a_blocking_failure_while_offline_waits_for_a_manual_retry() {
        let status = failed_attempt(crate::RemoteError::Authentication("denied".into()), false);
        assert!(!status.waiting_for_network && !status.dialing);
        assert_eq!(status.next_attempt_ms, None);
    }

    #[test]
    fn a_session_replaced_mid_sync_leaves_no_progress_behind() {
        let mut status = super::ConnectionStatus::default();
        status.record_connected(crate::Route::Lan, "1.0.0".into());
        status.catching_up = true;
        status.sync_percent = Some(40);
        status.begin_dial();
        assert_eq!((status.catching_up, status.sync_percent), (false, None));
    }

    #[test]
    fn connecting_and_stopping_clear_the_schedule() {
        let mut status = failed_attempt(crate::RemoteError::Timeout("timed out".into()), false);
        status.begin_dial();
        assert!(status.dialing && !status.waiting_for_network);
        status.record_connected(crate::Route::Lan, "1.0.0".into());
        assert_eq!(
            (status.attempt, status.dialing, status.next_attempt_ms),
            (0, false, None)
        );
        assert!(status.connected && status.failure_kind.is_none());
        status = failed_attempt(crate::RemoteError::Timeout("timed out".into()), true);
        status.record_stopped();
        assert!(!status.retrying && !status.dialing && status.next_attempt_ms.is_none());
    }
}
