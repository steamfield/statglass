//! Resident-memory gate for the built Linux agent (D-166): four viewers at a time sync a
//! full history at the smallest page, which is what a far-away viewer asks for, while each
//! also watches the host live. The agent's cgroup throttles it above `MemoryHigh`, so
//! memory it takes and never gives back ends as gaps in every chart.
//!
//! Runs against the binary cargo built for the target, allocator included, so the CI step
//! that matters builds the static musl target. Thresholds: `perf-budget.json`,
//! `agent.rss`.
#![cfg(target_os = "linux")]
#![allow(clippy::unwrap_used, clippy::print_stdout)]

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Arc;
use std::time::{Duration, Instant};

use statglass_engine::HistoryStore;
use statglass_proto::{Hello, Message, Offer, RemoteInterest, SyncRequest};
use statglass_schema::{Cursor, HostRecord, SeriesKey, Tier};
use statglass_store::BucketRow;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::UnixStream;

const VIEWERS: usize = 4;
/// Syncs one after another, so memory kept by each one adds up.
const ROUNDS: usize = 5;
/// A page this small holds a handful of rows, so a full sync is over a thousand reads.
const PAGE_BYTES: u32 = 16 * 1024;
/// Rows and series of a busy Linux host: 4,000 rows are 11 hours, 13 MB of blobs.
const ROWS: i64 = 4_000;
const SERIES: usize = 280;
/// How long the agent has to give memory back once the viewers are done.
const SETTLE: Duration = Duration::from_secs(10);

struct Daemon {
    child: Child,
    socket: PathBuf,
}

impl Daemon {
    fn start(root: &Path) -> Self {
        let socket = root.join("s/metrics.sock");
        let child = Command::new(env!("CARGO_BIN_EXE_statglass-agent"))
            .arg("run")
            .arg("--data-dir")
            .arg(root.join("data"))
            .arg("--socket")
            .arg(&socket)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let mut daemon = Self { child, socket };
        let deadline = Instant::now() + Duration::from_secs(30);
        while !daemon.socket.exists() {
            if let Some(status) = daemon.child.try_wait().unwrap() {
                panic!("the agent exited early: {status}");
            }
            assert!(Instant::now() < deadline, "the agent never served");
            std::thread::sleep(Duration::from_millis(50));
        }
        daemon
    }

    /// Anonymous resident memory: what the allocator holds, without file cache.
    fn rss_mib(&self) -> f64 {
        let path = format!("/proc/{}/status", self.child.id());
        let status = std::fs::read_to_string(path).unwrap();
        let line = status.lines().find(|l| l.starts_with("RssAnon")).unwrap();
        let kib: f64 = line.split_whitespace().nth(1).unwrap().parse().unwrap();
        kib / 1024.0
    }

    fn stop(mut self) {
        let pid = rustix::process::Pid::from_child(&self.child);
        rustix::process::kill_process(pid, rustix::process::Signal::TERM).unwrap();
        assert!(self.child.wait().unwrap().success());
    }
}

impl Drop for Daemon {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

struct Viewer(UnixStream);

impl Viewer {
    async fn connect(socket: &Path) -> (Self, Hello) {
        let mut viewer = Self(UnixStream::connect(socket).await.unwrap());
        let Message::Hello(hello) = viewer.read().await else {
            panic!("expected Hello");
        };
        let ack = statglass_proto::negotiate(
            &Offer::local(statglass_proto::local_features()),
            &Offer::from(&*hello),
        )
        .unwrap()
        .ack();
        viewer.write(&Message::HelloAck(ack)).await;
        (viewer, *hello)
    }

    async fn write(&mut self, message: &Message) {
        let frame = statglass_proto::encode_frame(message).unwrap();
        self.0.write_all(&frame).await.unwrap();
    }

    async fn read(&mut self) -> Message {
        tokio::time::timeout(Duration::from_secs(10), async {
            let length = self.0.read_u32().await.unwrap();
            let mut body = vec![0; length as usize];
            self.0.read_exact(&mut body).await.unwrap();
            statglass_proto::decode_message(&body).unwrap()
        })
        .await
        .expect("the agent must keep serving")
    }

    /// Syncs the whole 10 s tier, then reads on until two live frames have come in all.
    /// Returns the rows received, and the live frames that came during the sync with how
    /// long that took.
    async fn sync(mut self) -> (usize, usize, Duration) {
        let started = Instant::now();
        let interest = RemoteInterest {
            detail: true,
            process_period_ms: Some(1_000),
            ..RemoteInterest::default()
        };
        self.write(&Message::Interest(interest)).await;
        let (mut rows, mut after) = (0, None);
        let mut frames = BTreeSet::new();
        loop {
            let request = SyncRequest {
                tier: Tier::S10,
                after,
                max_rows: 2_000,
                from_ms: None,
                max_bytes: Some(PAGE_BYTES),
            };
            self.write(&Message::SyncRequest(request)).await;
            let page = loop {
                match self.read().await {
                    Message::SyncPage(page) => break page,
                    Message::Live(frame) => drop(frames.insert(frame.ts_ms)),
                    Message::Error { message, .. } => panic!("sync failed: {message}"),
                    _ => {}
                }
            };
            rows += page.rows.len();
            if !page.more {
                let (during_sync, took) = (frames.len(), started.elapsed());
                while frames.len() < 2 {
                    if let Message::Live(frame) = self.read().await {
                        frames.insert(frame.ts_ms);
                    }
                }
                return (rows, during_sync, took);
            }
            after = Some(Cursor {
                epoch: page.epoch,
                seq: page.last_seq,
            });
        }
    }
}

/// Writes `ROWS` buckets for `host` into the agent's own database.
fn fill_history(data_dir: &Path, host: &HostRecord) {
    let store = HistoryStore::open(data_dir);
    let writer = store.register_host(host).unwrap();
    let series: Arc<[SeriesKey]> = (0..SERIES)
        .map(|i| SeriesKey::parse(&format!("cgroup.cpu_pct{{unit=service-{i}}}")).unwrap())
        .collect();
    let width = Tier::S10.bucket_ms().unwrap();
    let end = Tier::S10.bucket_start(statglass_engine::wall_ms()).unwrap();
    for i in 1..=ROWS {
        let row = BucketRow {
            host: host.id,
            tier: Tier::S10,
            bucket_ts: end - i * width,
            series: Arc::clone(&series),
            stats: (0..SERIES * 3).map(|n| n as f32 + 0.1).collect(),
        };
        writer.write_bucket(row).unwrap();
    }
    writer.flush().unwrap();
    store.close();
}

fn budget(key: &str) -> f64 {
    let text = include_str!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../perf-budget.json"
    ));
    let budget: serde_json::Value = serde_json::from_str(text).unwrap();
    budget["agent"]["rss"][key].as_f64().unwrap()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn four_syncing_viewers_leave_the_agent_within_its_memory_budget() {
    // A short path: a Unix socket's is limited to about 100 bytes.
    let root = tempfile::Builder::new()
        .prefix("ka")
        .tempdir_in("/tmp")
        .unwrap();
    // The agent chooses its own host id on its first run.
    let first = Daemon::start(root.path());
    let (_, hello) = Viewer::connect(&first.socket).await;
    first.stop();
    fill_history(
        &root.path().join("data"),
        &HostRecord::from_identity(hello.host, true),
    );

    let agent = Daemon::start(root.path());
    let mut round_ends = Vec::new();
    let mut peak = 0.0_f64;
    for _ in 0..ROUNDS {
        peak = peak.max(sync_round(&agent).await);
        round_ends.push(agent.rss_mib().round());
    }
    let deadline = Instant::now() + SETTLE;
    let mut settled = agent.rss_mib();
    while Instant::now() < deadline {
        tokio::time::sleep(Duration::from_millis(250)).await;
        settled = settled.min(agent.rss_mib());
    }
    println!(
        "[perf] agent RSS MiB: peak {peak:.1}, settled {settled:.1}, after each round {round_ends:?}"
    );
    assert!(peak <= budget("peakMiB"), "peak {peak:.1} MiB");
    assert!(settled <= budget("settledMiB"), "settled {settled:.1} MiB");
}

/// Syncs `VIEWERS` new viewers at once, checks each got everything, and returns the most
/// memory the agent held meanwhile.
async fn sync_round(agent: &Daemon) -> f64 {
    let mut viewers = tokio::task::JoinSet::new();
    for _ in 0..VIEWERS {
        let (viewer, _) = Viewer::connect(&agent.socket).await;
        viewers.spawn(viewer.sync());
    }
    let mut peak = agent.rss_mib();
    let mut synced = Vec::new();
    while synced.len() < VIEWERS {
        tokio::select! {
            Some(done) = viewers.join_next() => synced.push(done.unwrap()),
            () = tokio::time::sleep(Duration::from_millis(50)) => peak = peak.max(agent.rss_mib()),
        }
    }
    for (rows, frames, took) in synced {
        assert!(rows >= ROWS as usize, "a viewer received {rows} rows");
        assert!(
            frames as u64 >= took.as_secs() / 2,
            "{frames} live frames in {took:.1?}"
        );
    }
    peak
}
