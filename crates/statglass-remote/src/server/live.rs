//! What a viewer is sent of the live stream: frames with their layouts, host summaries, and
//! process rows no faster than it asked for or its link allows.

use std::{sync::Arc, time::Duration};

use statglass_engine::{LiveFrame, ProcessBatch, ProcessSample};
use statglass_proto::{HostSummary, LiveProcesses, Message, WireLayout, WireProcess};
use statglass_schema::{OsKind, SeriesKey};
use tokio::{io::AsyncWrite, time::Instant};

use crate::{RemoteError, Result, codec};

const MAX_PROCESS_ROWS: usize = 32768;
/// How much earlier than its period a batch may go out. The engine's timer and the write
/// before it both move by a few milliseconds; without slack a batch 20 ms early is
/// dropped and the viewer waits a whole period more.
const MAX_PERIOD_SLACK: Duration = Duration::from_millis(250);

/// The metrics a `HostSummary` carries for a host on `os`, so a controller's host list
/// stays current while no window shows that host in detail.
pub fn headline_metrics(os: OsKind) -> &'static [&'static str] {
    const MAC: &[&str] = &[
        "cpu.total",
        "cpu.loadavg",
        "mem.pressure_level",
        "mem.psi",
        "disk.used",
        "disk.free",
        "disk.total",
        "net.rx_total",
        "net.tx_total",
        "mem.used",
        "mem.pressure",
        "gpu.util",
        "thermal.hottest",
        "net.rx",
        "net.tx",
        "disk.read",
        "disk.write",
    ];
    match os {
        OsKind::MacOs | OsKind::Linux | OsKind::Unknown => MAC,
    }
}

/// Whether a summary of `metrics` includes this series: the one-minute load, the "some"
/// memory stall and the boot volume stand for their metrics.
pub fn headline_series(metrics: &[&str], key: &SeriesKey) -> bool {
    metrics.contains(&key.metric.as_str())
        && match key.metric.as_str() {
            "cpu.loadavg" => key.labels.get("window") == Some("1"),
            "mem.psi" => key.labels.get("stall") == Some("some"),
            "disk.used" | "disk.free" | "disk.total" => key.labels.get("vol") == Some("/"),
            _ => true,
        }
}

/// The current headline values of `frame`.
pub(super) fn summary_message(headline: &[&str], frame: &LiveFrame) -> Message {
    let series = frame.layout.series.iter().cloned();
    Message::HostSummary(HostSummary {
        ts_ms: frame.ts_ms,
        online: true,
        headline: series
            .zip(frame.held.iter().copied())
            .filter(|(key, _)| headline_series(headline, key))
            .collect(),
    })
}

/// Writes `frame`, after its layout when that is not the `last` one written.
pub(super) async fn send_frame<W: AsyncWrite + Unpin>(
    writer: &mut W,
    frame: &LiveFrame,
    last: &mut Option<u32>,
) -> Result<()> {
    if *last != Some(frame.layout.layout_no) {
        codec::write(
            writer,
            &Message::LayoutDef(WireLayout {
                layout_no: frame.layout.layout_no,
                series: frame.layout.series.to_vec(),
            }),
        )
        .await?;
        *last = Some(frame.layout.layout_no);
    }
    codec::write(
        writer,
        &Message::Live(statglass_proto::LiveFrame {
            ts_ms: frame.ts_ms,
            layout_no: frame.layout.layout_no,
            values: frame.values.to_vec(),
            held: frame.held.to_vec(),
            holds: frame.holds.to_vec(),
            interval_ms: frame.interval_ms,
            timeline: frame.timeline,
        }),
    )
    .await
}

/// The newest process batch due for a viewer, held until its link is free. Only the newest
/// is shown, so a newer one replaces it.
#[derive(Default)]
pub(super) struct ProcessPacing {
    held: Option<Arc<ProcessBatch>>,
    last_write: Option<Instant>,
}

impl ProcessPacing {
    /// Holds `batch` if `period`, less a little slack, has passed since the last write.
    pub(super) fn offer(&mut self, batch: Arc<ProcessBatch>, period: Duration) {
        let due = period - (period / 4).min(MAX_PERIOD_SLACK);
        if self.last_write.is_none_or(|at| at.elapsed() >= due) {
            self.held = Some(batch);
        }
    }

    /// Whether a batch is waiting to be written.
    pub(super) fn is_holding(&self) -> bool {
        self.held.is_some()
    }

    /// Drops the held batch: the viewer no longer wants processes.
    pub(super) fn discard(&mut self) {
        self.held = None;
    }

    /// Writes the held batch, if any, and starts the next period once it is written.
    ///
    /// # Errors
    ///
    /// [`RemoteError::Protocol`] when the batch has more rows than the protocol allows, and
    /// the write's own errors.
    pub(super) async fn write_held<W: AsyncWrite + Unpin>(&mut self, writer: &mut W) -> Result<()> {
        let Some(batch) = self.held.take() else {
            return Ok(());
        };
        codec::write(writer, &processes_message(&batch)?).await?;
        self.last_write = Some(Instant::now());
        Ok(())
    }
}

fn processes_message(batch: &ProcessBatch) -> Result<Message> {
    if batch.rows.len() > MAX_PROCESS_ROWS {
        return Err(RemoteError::Protocol("too many process rows".into()));
    }
    Ok(Message::LiveProcesses(LiveProcesses {
        ts_ms: batch.ts_ms,
        rows: batch.rows.iter().map(process_to_wire).collect(),
        gpu_span_ms: batch.gpu_span_ms,
    }))
}

fn process_to_wire(p: &ProcessSample) -> WireProcess {
    WireProcess {
        pid: p.pid,
        start_time_us: p.start_time_us,
        name: p.name.to_string(),
        cpu_pct: p.cpu_pct,
        mem_bytes: p.mem_bytes,
        compressed_bytes: p.compressed_bytes,
        threads: p.threads,
        idle_wakeups_per_s: p.idle_wakeups_per_s,
        energy: p.energy,
        disk_read_bps: p.disk_read_bps,
        disk_write_bps: p.disk_write_bps,
        user: p.user.to_string(),
        net_rx_bps: p.net_rx_bps,
        net_tx_bps: p.net_tx_bps,
        gpu_pct: p.gpu_pct,
        ports: p.ports.as_ref().map(|p| p.to_vec()),
        interval_s: p.interval_s,
        energy_j: p.energy_j,
        app: p.app.as_ref().map(ToString::to_string),
        app_main: p.app_main,
    }
}

#[cfg(test)]
mod tests {
    use statglass_schema::Catalog;

    use super::*;

    #[test]
    fn headline_metrics_carry_host_vitals_and_only_the_boot_volume() {
        for os in [OsKind::MacOs, OsKind::Linux] {
            let metrics = headline_metrics(os);
            for key in [
                "cpu.loadavg{window=1}",
                "mem.pressure_level",
                "mem.psi{stall=some}",
                "disk.used{vol=/}",
                "disk.free{vol=/}",
                "disk.total{vol=/}",
                "net.rx_total",
                "net.tx_total",
            ] {
                let key = SeriesKey::parse(key).unwrap();
                Catalog::builtin().validate(&key).unwrap();
                assert!(headline_series(metrics, &key), "{key:?}");
            }
            for key in [
                "disk.used{vol=/data}",
                "disk.free{vol=/data}",
                "disk.total{vol=/data}",
                "cpu.loadavg{window=5}",
                "mem.psi{stall=full}",
            ] {
                assert!(!headline_series(metrics, &SeriesKey::parse(key).unwrap()));
            }
        }
    }

    fn batch(ts_ms: i64) -> Arc<ProcessBatch> {
        Arc::new(ProcessBatch {
            ts_ms,
            rows: vec![],
            gpu_span_ms: None,
        })
    }

    async fn written(pacing: &mut ProcessPacing) -> Option<i64> {
        let mut bytes = Vec::new();
        pacing.write_held(&mut bytes).await.unwrap();
        if bytes.is_empty() {
            return None;
        }
        match codec::read(&mut bytes.as_slice()).await.unwrap() {
            Message::LiveProcesses(processes) => Some(processes.ts_ms),
            other => panic!("expected processes, got {other:?}"),
        }
    }

    #[tokio::test(start_paused = true)]
    async fn the_period_runs_from_the_last_write_not_the_last_batch() {
        let period = Duration::from_secs(2);
        let mut pacing = ProcessPacing::default();
        pacing.offer(batch(1), period);
        tokio::time::advance(Duration::from_secs(5)).await;
        assert_eq!(written(&mut pacing).await, Some(1));

        tokio::time::advance(Duration::from_millis(1749)).await;
        pacing.offer(batch(2), period);
        assert_eq!(written(&mut pacing).await, None);

        tokio::time::advance(Duration::from_millis(1)).await;
        pacing.offer(batch(3), period);
        pacing.offer(batch(4), period);
        assert_eq!(written(&mut pacing).await, Some(4));
        assert_eq!(written(&mut pacing).await, None);
    }
}
