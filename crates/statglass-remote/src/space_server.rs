//! Serves disk space queries, and nothing else, on one stream (D-170): what the agent runs
//! as root for a sudo scan.
use crate::{RemoteError, Result};
use statglass_engine::disk_space::SpaceService;
use statglass_schema::HostRecord;
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncWrite};

/// Serves one viewer as `host` until it leaves, fails or sends nothing for `silence`. A scan
/// it started stops with the session. Every query but the disk space ones is refused.
///
/// # Errors
///
/// Always returns why the session ended; a viewer that hangs up is an end of file.
pub async fn serve_space<S: AsyncRead + AsyncWrite + Unpin + Send + 'static>(
    _stream: S,
    _host: HostRecord,
    _service: Arc<SpaceService>,
    _silence: Duration,
) -> Result<()> {
    Err(RemoteError::Unsupported("not built yet".into()))
}
