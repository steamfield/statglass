//! Recent live-ring samples from a host for one module's series (D-165): asks the
//! connected host and turns its wire answer into the phone's `HostSamples`.
use statglass_ipc::{
    error::CommandError,
    mobile::{HostSamples, HostSamplesRequest, SampleRun, SampleSeries},
};
use statglass_proto::{RecentSamplesAnswer, RecentSamplesQuery, WireSampleRun, WireSampleSeries};
use statglass_session::RemoteError;

use super::registry::Registry;

/// What the phone is told when the host can't send recent samples; its chart then keeps
/// the coarser history head.
const UNSUPPORTED: &str = "This host does not send recent samples";

impl Registry {
    /// Asks the host for its raw ring rows for `request.series` since `request.since_ms`.
    ///
    /// # Errors
    ///
    /// The registry's unknown-host and not-running errors; `CommandError::RemoteUnsupported`
    /// when the host doesn't offer the feature; the session's other errors, mapped as for
    /// every remote query, otherwise. Nothing is retried.
    pub(super) async fn recent_samples(
        &self,
        request: HostSamplesRequest,
    ) -> Result<HostSamples, CommandError> {
        let entry = self.entry(request.host)?.running()?;
        let query = RecentSamplesQuery {
            series: request.series,
            since_ms: request.since_ms,
        };
        let answer = entry
            .source
            .recent_samples(query)
            .await
            .map_err(command_error)?;
        Ok(host_samples(answer))
    }
}

/// Maps a session error, naming the missing feature in the phone's own words.
fn command_error(error: RemoteError) -> CommandError {
    match error {
        RemoteError::Unsupported(_) => CommandError::RemoteUnsupported {
            message: UNSUPPORTED.into(),
        },
        other => other.into(),
    }
}

/// Copies the host's answer one series and one run at a time, in the order it sent them.
fn host_samples(answer: RecentSamplesAnswer) -> HostSamples {
    HostSamples {
        series: answer.series.into_iter().map(sample_series).collect(),
    }
}

fn sample_series(series: WireSampleSeries) -> SampleSeries {
    SampleSeries {
        key: series.key,
        runs: series.runs.into_iter().map(sample_run).collect(),
    }
}

fn sample_run(run: WireSampleRun) -> SampleRun {
    SampleRun {
        start_ms: run.start_ms,
        interval_ms: run.interval_ms,
        values: run.values,
    }
}
