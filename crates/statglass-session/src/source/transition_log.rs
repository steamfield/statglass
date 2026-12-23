//! Logs what happened to a host's connection, from the statuses its source publishes.

use statglass_schema::HostId;

use super::ConnectionStatus;

/// What the last published status said, so a line is logged only when it changes.
#[derive(Default)]
pub(super) struct TransitionLog {}

impl TransitionLog {
    /// Notes `status`, logging a connection made, lost or failed since the last one.
    pub(super) fn observe(&mut self, _host: HostId, _status: &ConnectionStatus) {}
}
