//! Recent live-ring samples from a host for one module's series (D-165).
use statglass_ipc::{
    error::CommandError,
    mobile::{HostSamples, HostSamplesRequest},
};

use super::registry::Registry;

impl Registry {
    /// Asks the host for its raw ring rows for `request.series` since `request.since_ms`.
    ///
    /// # Errors
    ///
    /// `CommandError::RemoteUnsupported` when the host doesn't offer the feature; the
    /// session's other errors otherwise.
    pub(super) async fn recent_samples(
        &self,
        _request: HostSamplesRequest,
    ) -> Result<HostSamples, CommandError> {
        Err(CommandError::Internal {
            message: "recent samples are not implemented".into(),
        })
    }
}
