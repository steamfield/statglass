//! Watches a real host through a slowed-down link, the way a far-away viewer does, and
//! prints when it connects, how live frames keep up, how far each tier has synced and
//! how many minutes of the last hour's CPU chart it could draw.
//!
//! ```text
//! cargo run -p statglass-remote --example link_probe -- \
//!     <ssh alias> <agent path | mac> <system | socket path> <rtt ms> <KB/s> <seconds>
//! ```
//!
//! The host is read over SSH like any other viewer does it. The mirror is a temporary
//! directory, removed at the end.
#![allow(clippy::unwrap_used, clippy::print_stdout)]

use std::path::PathBuf;
use std::pin::Pin;
use std::sync::{
    Arc, Mutex,
    atomic::{AtomicUsize, Ordering},
};
use std::time::Duration;

use statglass_engine::{BusMsg, HistoryStore, Recv, Source, SourceSink};
use statglass_remote::{
    ConnectionStatus, Dialer, Endpoint, Mirror, OpenSshDialer, RemoteCommand, RemoteError,
    RemoteSource, Result, Route, Target,
};
use statglass_schema::{HostId, HostRecord, SeriesSelector, lock::LockExt};
use statglass_session::{BoxFuture, DialFailure, DialedStream, connect};
use statglass_store::{HistoryQuery, TierChoice};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::time::{Instant, sleep, sleep_until};

const USAGE: &str = "usage: link_probe <ssh alias> <agent path | mac> <system | socket path> <rtt ms> <KB/s> <seconds>";
/// Round trips SSH spends on TCP, key exchange, sign-in and starting the command.
const SSH_ROUND_TRIPS: u32 = 6;
const REPORT_EVERY: Duration = Duration::from_secs(2);

#[derive(Clone, Copy)]
struct Link {
    one_way: Duration,
    bytes_per_s: f64,
}

/// Dials with the system's ssh, then delays and paces both directions.
struct ShapedDialer {
    ssh: OpenSshDialer,
    link: Link,
    received: Arc<AtomicUsize>,
}

impl Dialer for ShapedDialer {
    fn dial<'a>(
        &'a self,
        endpoint: &'a Endpoint,
        target: &'a Target,
    ) -> BoxFuture<'a, Result<DialedStream>> {
        Box::pin(async move {
            sleep(self.link.one_way * 2 * SSH_ROUND_TRIPS).await;
            let mut stream = self.ssh.dial(endpoint, target).await?;
            let (to_client, reader) = tokio::io::duplex(4096);
            let (writer, from_client) = tokio::io::duplex(4096);
            let host_reader = std::mem::replace(&mut stream.reader, Box::pin(reader));
            let host_writer = std::mem::replace(&mut stream.writer, Box::pin(writer));
            shape(
                host_reader,
                Box::pin(to_client),
                self.link,
                self.received.clone(),
            );
            shape(
                Box::pin(from_client),
                host_writer,
                self.link,
                Arc::default(),
            );
            Ok(stream)
        })
    }

    fn classify(&self, failure: &DialFailure<'_>) -> RemoteError {
        self.ssh.classify(failure)
    }
}

/// Copies `from` to `to` at the link's rate, each chunk arriving one way later.
fn shape(
    mut from: Pin<Box<dyn AsyncRead + Send>>,
    mut to: Pin<Box<dyn AsyncWrite + Send>>,
    link: Link,
    copied: Arc<AtomicUsize>,
) {
    let (sender, mut in_flight) = tokio::sync::mpsc::unbounded_channel::<(Instant, Vec<u8>)>();
    tokio::spawn(async move {
        let mut link_free = Instant::now();
        let mut chunk = vec![0; 4096];
        while let Ok(length @ 1..) = from.read(&mut chunk).await {
            copied.fetch_add(length, Ordering::Relaxed);
            let on_wire = Duration::from_secs_f64(length as f64 / link.bytes_per_s);
            link_free = link_free.max(Instant::now()) + on_wire;
            let arrives = link_free + link.one_way;
            if sender.send((arrives, chunk[..length].to_vec())).is_err() {
                break;
            }
            sleep_until(link_free).await;
        }
    });
    tokio::spawn(async move {
        while let Some((arrives, bytes)) = in_flight.recv().await {
            sleep_until(arrives).await;
            if to.write_all(&bytes).await.is_err() || to.flush().await.is_err() {
                break;
            }
        }
    });
}

struct Args {
    endpoint: Endpoint,
    link: Link,
    run_for: Duration,
}

fn parse_args() -> Option<Args> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let [alias, bin, socket, rtt_ms, kb_per_s, seconds] = args.as_slice() else {
        return None;
    };
    let command = if bin == "mac" {
        RemoteCommand::MacHelper(String::new())
    } else {
        let system = socket == "system";
        RemoteCommand::Agent {
            bin: bin.clone(),
            system,
            socket: (!system).then(|| socket.clone()),
        }
    };
    let target = Target {
        route: Route::Lan,
        host: alias.clone(),
    };
    Some(Args {
        endpoint: Endpoint {
            targets: vec![target],
            port: None,
            user: None,
            host_keys: vec![],
            command,
        },
        link: Link {
            one_way: Duration::from_millis(rtt_ms.parse().ok()?) / 2,
            bytes_per_s: kb_per_s.parse::<f64>().ok()? * 1024.0,
        },
        run_for: Duration::from_secs(seconds.parse().ok()?),
    })
}

/// Prints each status that differs from the last one printed.
fn print_changes(started: Instant) -> impl Fn(ConnectionStatus) + Send + Sync {
    let last = Mutex::new(String::new());
    move |status| {
        let line = format!(
            "connected={} catching_up={} percent={:?} error={:?} history_error={:?}",
            status.connected,
            status.catching_up,
            status.sync_percent,
            status.error,
            status.history_error
        );
        let mut last = last.lock_ok();
        if *last != line {
            println!("{:6.1}s {line}", started.elapsed().as_secs_f64());
            *last = line;
        }
    }
}

/// How many of the last 60 minutes have a point in the CPU chart, read as the app does.
fn cpu_minutes(mirror: &Mirror, host: HostId) -> usize {
    let to_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as i64;
    let query = HistoryQuery {
        host,
        selectors: vec![SeriesSelector {
            metric: statglass_schema::MetricId("cpu.total".into()),
            labels: Default::default(),
        }],
        from_ms: to_ms - 3_600_000,
        to_ms,
        tier: TierChoice::Auto,
        max_points: 400,
    };
    let read = mirror
        .store()
        .history_through_now(&query, || mirror.recent_rows(query.from_ms, to_ms))
        .unwrap();
    let points = read.series.first().map_or(&[][..], |series| &series.points);
    let minutes: std::collections::BTreeSet<_> = points
        .iter()
        .map(|p| (p.t - query.from_ms) / 60_000)
        .collect();
    minutes.len()
}

#[tokio::main]
async fn main() {
    let Some(args) = parse_args() else {
        println!("{USAGE}");
        std::process::exit(2);
    };
    let local = HostId(uuid::Uuid::new_v4());
    let ssh = OpenSshDialer::default();
    let session = connect(&ssh, &args.endpoint, local, None).await.unwrap();
    let record = HostRecord::from_identity(session.hello.host.clone(), false);
    session.close().await;

    let dir: PathBuf = std::env::temp_dir().join(format!("statglass-link-probe-{local}"));
    std::fs::create_dir_all(&dir).unwrap();
    let history = Arc::new(HistoryStore::open(&dir));
    history.register_host(&record).unwrap();
    let host = record.id;
    let mirror = Arc::new(Mirror::new(history, host, 100));

    let started = Instant::now();
    let received = Arc::new(AtomicUsize::new(0));
    let source = RemoteSource::new(
        record,
        local,
        Arc::new(ShapedDialer {
            ssh,
            link: args.link,
            received: received.clone(),
        }),
        args.endpoint,
        Arc::new(print_changes(started)),
        Some(mirror.clone()),
    );
    let sink = SourceSink {
        live: Default::default(),
        store: None,
    };
    let mut live = sink.live.subscribe();
    let handle = source.start(sink).unwrap();
    handle.control().set_detail_interest(true);
    handle.control().set_process_interest(Some(1000));

    let mut report = tokio::time::interval(REPORT_EVERY);
    let end = started + args.run_for;
    let (mut frames, mut last_frame, mut longest_wait) = (0, None::<Instant>, Duration::ZERO);
    loop {
        tokio::select! {
            () = sleep_until(end) => break,
            event = live.recv_event() => if let Recv::Msg(BusMsg::Frame(_)) = event {
                frames += 1;
                longest_wait = longest_wait.max(last_frame.map_or(Duration::ZERO, |at| at.elapsed()));
                last_frame = Some(Instant::now());
            },
            _ = report.tick() => println!(
                "{:6.1}s frames={frames} longest_wait={longest_wait:.1?} received={} KB cpu_chart={}/60 min synced={:?}",
                started.elapsed().as_secs_f64(),
                received.load(Ordering::Relaxed) / 1024,
                cpu_minutes(&mirror, host),
                mirror.sync_watermark(),
            ),
        }
    }
    std::fs::remove_dir_all(dir).unwrap();
    // The source's own thread would otherwise keep the process waiting on its session.
    std::process::exit(0);
}
