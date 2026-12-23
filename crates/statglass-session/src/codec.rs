use crate::{RemoteError, Result};
use statglass_proto::Message;
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

/// A tighter transport envelope than the compatibility codec's historical ceiling.
pub const MAX_WIRE_BYTES: usize = 1024 * 1024;
/// How long one frame may take to write before the peer counts as gone. The same as the
/// client's heartbeat timeout, so a host never gives up on a slow link before its viewer.
pub const WRITE_TIMEOUT: Duration = Duration::from_secs(30);
pub async fn read<R: AsyncRead + Unpin>(reader: &mut R) -> Result<Message> {
    let len = reader.read_u32().await? as usize;
    if len == 0 || len > MAX_WIRE_BYTES {
        return Err(RemoteError::Protocol(format!(
            "frame length {len} exceeds bounds"
        )));
    }
    let mut body = vec![0; len];
    reader.read_exact(&mut body).await?;
    Ok(statglass_proto::decode_message(&body)?)
}
pub async fn write<W: AsyncWrite + Unpin>(writer: &mut W, message: &Message) -> Result<()> {
    write_frame(writer, &statglass_proto::encode_frame(message)?).await
}
/// Writes a frame already encoded with `statglass_proto::encode_frame`.
///
/// # Errors
///
/// [`RemoteError::Protocol`] for a frame over [`MAX_WIRE_BYTES`], and
/// [`RemoteError::Transport`] when the peer takes longer than [`WRITE_TIMEOUT`] to read it.
pub async fn write_frame<W: AsyncWrite + Unpin>(writer: &mut W, bytes: &[u8]) -> Result<()> {
    if bytes.len() > MAX_WIRE_BYTES + 4 {
        return Err(RemoteError::Protocol("outbound frame too large".into()));
    }
    tokio::time::timeout(WRITE_TIMEOUT, async {
        writer.write_all(bytes).await?;
        writer.flush().await
    })
    .await
    .map_err(|_| RemoteError::Transport("peer stopped reading".into()))??;
    Ok(())
}
/// Keep reads in their own task: cancelling read_exact midway would corrupt framing.
pub fn reader_task<R: AsyncRead + Unpin + Send + 'static>(
    mut reader: R,
) -> (
    tokio::sync::mpsc::Receiver<Result<Message>>,
    tokio::task::JoinHandle<()>,
) {
    let (tx, rx) = tokio::sync::mpsc::channel(8);
    let task = tokio::spawn(async move {
        loop {
            let result = read(&mut reader).await;
            let failed = result.is_err();
            if tx.send(result).await.is_err() || failed {
                break;
            }
        }
    });
    (rx, task)
}
pub struct AbortOnDrop(pub tokio::task::JoinHandle<()>);
impl Drop for AbortOnDrop {
    fn drop(&mut self) {
        self.0.abort();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn rejects_oversized_prefix_before_body() {
        let mut bytes = ((MAX_WIRE_BYTES + 1) as u32)
            .to_be_bytes()
            .as_slice()
            .to_owned();
        assert!(matches!(
            read(&mut bytes.as_slice()).await,
            Err(RemoteError::Protocol(_))
        ));
        bytes.clear();
    }
    #[tokio::test(start_paused = true)]
    async fn a_peer_that_stops_reading_gets_the_heartbeat_timeout_to_resume() {
        let (mut host, _viewer) = tokio::io::duplex(8);
        let start = tokio::time::Instant::now();
        assert!(matches!(
            write_frame(&mut host, &[0; 64]).await,
            Err(RemoteError::Transport(_))
        ));
        assert_eq!(start.elapsed(), Duration::from_secs(30));
    }
}
