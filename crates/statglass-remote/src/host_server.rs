//! The metrics server for one host this process samples: the [`ServerProvider`] the app
//! and the headless agent both serve over their metrics socket. [`ServedHost`] is the
//! per-host data it reads; history comes from that host's [`HistoryStore`].
use crate::history_query::limits::HistoryLimits;
use crate::host_queries::SpaceAccess;
use crate::status_to_wire;
use crate::{DeviceSeenLog, ServerProvider};
use statglass_engine::disk_space::SpaceService;
use statglass_engine::{HistoryStore, LiveHub};
use statglass_proto::{
    ADDRESSES_QUERY_FEATURE, Answer, Hello, HostAddresses, Message, Query, RECENT_SAMPLES_FEATURE,
    RemoteInterest, RuleEntry, SourceStatus, SyncRequest, WireBucket, WireLayout,
};
use statglass_schema::{Capabilities, HostRecord, SyncKinds, Tier, floor_to};
use statglass_store::{CursorRead, PageLimit};
use std::collections::HashMap;
use std::sync::Arc;
use uuid::Uuid;

/// Sync page size for a viewer that does not name one.
const DEFAULT_PAGE_BYTES: u32 = 16 * 1024;
const MIN_PAGE_BYTES: u32 = 1024;
/// Largest sync page a viewer can ask for, and the most a single history row may take.
const MAX_PAGE_BYTES: u32 = 256 * 1024;

/// One sampled host as the metrics server sees it.
pub trait ServedHost: Send + Sync + 'static {
    fn record(&self) -> HostRecord;
    fn capabilities(&self) -> Capabilities;
    fn hub(&self) -> &LiveHub;
    /// Opts in to the address query advertised in the handshake.
    fn serves_addresses(&self) -> bool {
        false
    }
    fn network_addresses(&self) -> HostAddresses {
        HostAddresses::unavailable("addresses not served by this host")
    }
    /// Replace one session's interest; the default interest releases its demand.
    fn set_remote_interest(&self, session: u64, interest: RemoteInterest);
    /// `Query::AlertRules`: the host's custom alert rules. Hosts that do not take rules
    /// from a controller (the Mac app) keep this default refusal.
    fn alert_rules(&self) -> Answer {
        crate::host_queries::unsupported()
    }
    /// `Query::SetAlertRules`: replaces the custom alert rules (plan/rfc-remote-alerts.md
    /// 5.1). Same default refusal as [`Self::alert_rules`].
    fn set_alert_rules(
        &self,
        base_revision: i64,
        rules: Vec<RuleEntry>,
        keep: Vec<Uuid>,
    ) -> Answer {
        let _ = (base_revision, rules, keep);
        crate::host_queries::unsupported()
    }
}

/// What a host's viewers want collected: its own windows (`local`) and each remote
/// session. The source runs at the union, the fastest process period winning.
#[derive(Default)]
pub struct InterestSet {
    pub local: RemoteInterest,
    remote: HashMap<u64, RemoteInterest>,
}

impl InterestSet {
    /// Replaces `session`'s interest; the default interest removes the session.
    pub fn set_remote(&mut self, session: u64, interest: RemoteInterest) {
        if interest == RemoteInterest::default() {
            self.remote.remove(&session);
        } else {
            self.remote.insert(session, interest);
        }
    }

    pub fn merged(&self) -> RemoteInterest {
        let mut interest = self.local.clone();
        for remote in self.remote.values() {
            interest.detail |= remote.detail;
            interest.network_processes |= remote.network_processes;
            interest.gpu_processes |= remote.gpu_processes;
            interest.port_processes |= remote.port_processes;
            if let Some(period) = remote.process_period_ms {
                interest.process_period_ms =
                    Some(interest.process_period_ms.map_or(period, |p| p.min(period)));
            }
        }
        interest
    }
}

pub struct HostServer<H> {
    host: Arc<H>,
    history: Arc<HistoryStore>,
    pub(crate) history_limits: Arc<HistoryLimits>,
    space: Option<SpaceAccess>,
    device_seen: Option<DeviceSeenLog>,
}

impl<H: ServedHost> HostServer<H> {
    pub fn new(host: Arc<H>, history: Arc<HistoryStore>) -> Self {
        Self {
            host,
            history,
            history_limits: Arc::new(HistoryLimits::default()),
            space: None,
            device_seen: None,
        }
    }
    /// Answers space report queries from `service` (D-117); without it they are
    /// unsupported.
    pub fn with_space(mut self, service: Arc<SpaceService>) -> Self {
        self.space = Some(SpaceAccess::new(service));
        self
    }
    /// Records connections made with restricted keys in `log`.
    pub fn with_device_seen(mut self, log: DeviceSeenLog) -> Self {
        self.device_seen = Some(log);
        self
    }
    pub(crate) fn host(&self) -> &H {
        &self.host
    }
    pub(crate) fn history(&self) -> &HistoryStore {
        &self.history
    }
    pub(crate) fn space(&self) -> Option<&SpaceAccess> {
        self.space.as_ref()
    }
}

impl<H: ServedHost> ServerProvider for HostServer<H> {
    fn device_seen(&self) -> Option<&DeviceSeenLog> {
        self.device_seen.as_ref()
    }

    fn hello(&self) -> Hello {
        let mut features = statglass_proto::local_features();
        features.insert(RECENT_SAMPLES_FEATURE.into());
        if self.host.serves_addresses() {
            features.insert(ADDRESSES_QUERY_FEATURE.into());
        }
        Hello {
            proto_version: statglass_proto::PROTO_VERSION,
            min_compatible: statglass_proto::MIN_COMPATIBLE,
            app_version: env!("CARGO_PKG_VERSION").into(),
            host: self.host.record().identity(),
            db_instance_uuid: self.history.read(|r| Ok(r.epoch())).unwrap_or(Uuid::nil()),
            capabilities: self.host.capabilities(),
            features,
        }
    }
    fn capabilities(&self) -> Capabilities {
        self.host.capabilities()
    }
    fn live(&self) -> LiveHub {
        self.host.hub().clone()
    }
    fn status(&self) -> SourceStatus {
        status_to_wire(&self.host.hub().status(), self.history.is_available())
    }
    fn recent(&self, from: i64, to: i64) -> Result<Message, String> {
        let now = statglass_engine::wall_ms();
        let rows = self.host.hub().recent_rows(
            self.host.record().id,
            from.max(now - 300_000),
            to.min(now),
        );
        let mut layouts: Vec<WireLayout> = Vec::new();
        let mut wire = Vec::new();
        for row in rows.into_iter().filter(|r| r.tier == Tier::S10) {
            let idx = layouts
                .iter()
                .position(|l| l.series.as_slice() == row.series.as_ref())
                .unwrap_or_else(|| {
                    let i = layouts.len();
                    layouts.push(WireLayout {
                        layout_no: i as u32,
                        series: row.series.to_vec(),
                    });
                    i
                });
            wire.push(WireBucket {
                seq: 0,
                bucket_ts: row.bucket_ts,
                layout_no: idx as u32,
                stats: row.stats,
            });
        }
        let message = Message::RecentRows {
            epoch: self.hello().db_instance_uuid,
            tier: Tier::S10,
            complete_to_ms: floor_to(now, 10_000),
            layouts,
            rows: wire,
        };
        if statglass_proto::encode_message(&message)
            .map_err(|e| e.to_string())?
            .len()
            > 256 * 1024
        {
            return Err(
                "Recent history exceeds the page limit; durable history remains available".into(),
            );
        }
        Ok(message)
    }

    fn set_interest(&self, session: u64, interest: RemoteInterest) {
        self.host.set_remote_interest(session, interest);
    }
    fn answer(&self, session: u64, query: Query) -> Answer {
        self.answer_query(session, query)
    }
    fn history_limits(&self) -> Option<&HistoryLimits> {
        Some(&self.history_limits)
    }
    fn end_session(&self, session: u64) {
        self.release_queries(session);
    }
    fn sync(&self, req: &SyncRequest, kinds: SyncKinds) -> Result<Message, String> {
        let host = self.host.record().id;
        let limit = PageLimit {
            max_rows: req.max_rows.clamp(1, 2000),
            max_bytes: req
                .max_bytes
                .unwrap_or(DEFAULT_PAGE_BYTES)
                .clamp(MIN_PAGE_BYTES, MAX_PAGE_BYTES) as usize,
        };
        let read = self
            .history
            .read(|r| r.read_page(host, req.tier, req.after, limit, kinds, req.from_ms))
            .map_err(|e| e.to_string())?;
        // Only a page of one item can be over its budget: the first item always goes out.
        let may_exceed_budget = matches!(
            &read,
            CursorRead::Page(page) if page.rows.len() + page.gaps.len() + page.events.len() == 1
        );
        let message = crate::page_to_wire(read);
        if may_exceed_budget && encoded_len(&message)? > MAX_PAGE_BYTES as usize {
            return Err("A history row exceeds the maximum page size".into());
        }
        Ok(message)
    }
}

fn encoded_len(message: &Message) -> Result<usize, String> {
    statglass_proto::encode_message(message)
        .map(|body| body.len())
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use statglass_schema::disk_space::SpacePhase;
    use statglass_schema::lock::LockExt;
    use statglass_schema::{HostId, OsKind};
    use std::sync::Mutex;

    struct Host {
        record: HostRecord,
        hub: LiveHub,
        interests: Mutex<Vec<(u64, RemoteInterest)>>,
        addresses: HostAddresses,
    }
    impl ServedHost for Host {
        fn record(&self) -> HostRecord {
            self.record.clone()
        }
        fn capabilities(&self) -> Capabilities {
            Capabilities::default()
        }
        fn hub(&self) -> &LiveHub {
            &self.hub
        }
        fn serves_addresses(&self) -> bool {
            true
        }
        fn network_addresses(&self) -> HostAddresses {
            self.addresses.clone()
        }
        fn set_remote_interest(&self, session: u64, interest: RemoteInterest) {
            self.interests.lock_ok().push((session, interest));
        }
    }

    fn host() -> Arc<Host> {
        Arc::new(Host {
            record: crate::test_support::bare_host(7, "Server", OsKind::Linux),
            hub: LiveHub::default(),
            interests: Mutex::default(),
            addresses: HostAddresses {
                interface: Some("eth0".into()),
                link_mbps: Some(1000),
                ipv4: vec![[192, 0, 2, 10].into()],
                ipv6: Vec::new(),
                public_ip: statglass_proto::PublicIp::Known {
                    ip: [203, 0, 113, 7].into(),
                },
                as_of_ms: 30_000,
            },
        })
    }

    fn request() -> SyncRequest {
        SyncRequest {
            tier: Tier::S10,
            after: None,
            max_rows: 100,
            from_ms: None,
            max_bytes: None,
        }
    }

    /// The handshake, status and history pages come from the host and its store.
    #[test]
    fn serves_the_host_and_its_history() {
        let dir = tempfile::tempdir().unwrap();
        let history = Arc::new(HistoryStore::open(dir.path()));
        let host = host();
        assert!(history.register_host(&host.record).is_some());
        let server = HostServer::new(host.clone(), history.clone());

        let hello = server.hello();
        assert_eq!(hello.host, host.record.identity());
        assert_eq!(
            hello.db_instance_uuid,
            history.read(|r| Ok(r.epoch())).unwrap()
        );
        assert_ne!(hello.db_instance_uuid, Uuid::nil());
        assert!(server.status().history_available);
        assert!(matches!(
            server.sync(&request(), SyncKinds::ALL),
            Ok(Message::SyncPage(page)) if page.tier == Tier::S10 && page.epoch == hello.db_instance_uuid
        ));
        let interest = RemoteInterest {
            detail: true,
            ..Default::default()
        };
        server.set_interest(3, interest.clone());
        assert_eq!(*host.interests.lock_ok(), vec![(3, interest)]);
    }

    /// Without history the session still runs: a nil epoch, `history_available: false`,
    /// and sync answers with an error the server sends as a message.
    #[test]
    fn unavailable_history_is_reported_not_fatal() {
        let server = HostServer::new(host(), Arc::new(HistoryStore::unavailable()));
        assert_eq!(server.hello().db_instance_uuid, Uuid::nil());
        assert!(!server.status().history_available);
        assert!(server.sync(&request(), SyncKinds::ALL).is_err());
    }

    fn unsupported(answer: &Answer) -> bool {
        matches!(
            answer,
            Answer::Error {
                code: statglass_proto::ErrorCode::Unsupported,
                ..
            }
        )
    }

    #[test]
    fn addresses_are_unavailable_without_host_opt_in() {
        struct HostWithoutAddresses(Arc<Host>);

        impl ServedHost for HostWithoutAddresses {
            fn record(&self) -> HostRecord {
                self.0.record()
            }
            fn capabilities(&self) -> Capabilities {
                self.0.capabilities()
            }
            fn hub(&self) -> &LiveHub {
                self.0.hub()
            }
            fn set_remote_interest(&self, session: u64, interest: RemoteInterest) {
                self.0.set_remote_interest(session, interest);
            }
        }

        let server = HostServer::new(
            Arc::new(HostWithoutAddresses(host())),
            Arc::new(HistoryStore::unavailable()),
        );
        let features = server.hello().features;
        let answer = server.answer(1, Query::NetworkAddresses);
        assert!(!features.contains(ADDRESSES_QUERY_FEATURE));
        assert_eq!(
            answer,
            Answer::NetworkAddresses(HostAddresses::unavailable(
                "addresses not served by this host"
            ))
        );
    }

    #[test]
    fn addresses_are_advertised_and_answered_without_history() {
        let host = host();
        let server = HostServer::new(host.clone(), Arc::new(HistoryStore::unavailable()));
        assert!(server.hello().features.contains(ADDRESSES_QUERY_FEATURE));
        assert_eq!(
            server.answer(1, Query::NetworkAddresses),
            Answer::NetworkAddresses(host.addresses.clone())
        );
        assert!(unsupported(&server.answer(1, Query::Unknown)));
    }

    #[tokio::test(start_paused = true)]
    async fn addresses_are_only_on_the_wire_in_the_query_reply() {
        use statglass_engine::{BusMsg, FrameLayout, LiveFrame};
        use statglass_session::codec;
        use std::time::Duration;
        use tokio::io::AsyncReadExt;

        let host = host();
        host.hub.publish(BusMsg::Frame(Arc::new(LiveFrame {
            ts_ms: 30_000,
            interval_ms: 1_000,
            layout: Arc::new(FrameLayout {
                layout_no: 1,
                series: [statglass_schema::SeriesKey::parse("cpu.total").unwrap()].into(),
            }),
            timeline: 0,
            values: [24.0].into(),
            held: [24.0].into(),
            holds: [2_500].into(),
        })));
        let provider = Arc::new(HostServer::new(
            host.clone(),
            Arc::new(HistoryStore::unavailable()),
        ));
        let (mut client, peer) = tokio::io::duplex(65_536);
        let serving = tokio::spawn(crate::server::serve_connection(peer, provider));
        let Message::Hello(hello) = codec::read(&mut client).await.unwrap() else {
            panic!("expected the host hello");
        };
        codec::write(
            &mut client,
            &Message::HelloAck(statglass_proto::HelloAck {
                proto_version: hello.proto_version,
                features: hello.features,
            }),
        )
        .await
        .unwrap();
        codec::write(
            &mut client,
            &Message::Request {
                id: 7,
                query: Query::NetworkAddresses,
            },
        )
        .await
        .unwrap();

        tokio::time::timeout(Duration::from_secs(20), async {
            let mut replied = false;
            let mut detailed = false;
            loop {
                let len = client.read_u32().await.unwrap() as usize;
                let mut body = vec![0; len];
                client.read_exact(&mut body).await.unwrap();
                let has_public_ip = body
                    .windows(b"public_ip".len())
                    .any(|value| value == b"public_ip");
                match statglass_proto::decode_message(&body).unwrap() {
                    Message::Reply {
                        id: 7,
                        answer: Answer::NetworkAddresses(addresses),
                    } => {
                        assert!(has_public_ip);
                        assert_eq!(addresses, host.addresses);
                        replied = true;
                    }
                    Message::HostSummary(summary) => {
                        assert!(!has_public_ip);
                        assert_eq!(summary.headline[0].1, 24.0);
                        if replied && !detailed {
                            codec::write(
                                &mut client,
                                &Message::Interest(RemoteInterest {
                                    detail: true,
                                    ..Default::default()
                                }),
                            )
                            .await
                            .unwrap();
                            detailed = true;
                        }
                    }
                    Message::Live(frame) => {
                        assert!(detailed);
                        assert!(!has_public_ip);
                        assert_eq!(frame.values, [24.0]);
                        break;
                    }
                    Message::SourceStatus(_) | Message::LayoutDef(_) => assert!(!has_public_ip),
                    other => panic!("unexpected message: {other:?}"),
                }
            }
        })
        .await
        .expect("the peer receives an address reply, summary and live frame");
        drop(client);
        assert!(serving.await.unwrap().is_err());
    }

    /// Per-app use comes from the host's ring; space queries need a space service.
    #[test]
    fn answers_usage_and_space_only_with_a_service() {
        let history = Arc::new(HistoryStore::unavailable());
        let bare = HostServer::new(host(), history.clone());
        let usage = Query::UsageByApp {
            from_ms: 0,
            to_ms: i64::MAX,
            by: statglass_schema::usage::UsageKey::Cpu,
            limit: 10,
        };
        assert!(matches!(
            bare.answer(1, usage.clone()),
            Answer::UsageByApp(_)
        ));
        assert!(unsupported(&bare.answer(1, Query::SpaceVolumes)));
        assert!(unsupported(&bare.answer(1, Query::Unknown)));

        let served = HostServer::new(host(), history).with_space(Arc::new(SpaceService::new()));
        assert!(matches!(
            served.answer(1, Query::SpaceVolumes),
            Answer::SpaceVolumes(_)
        ));
        assert!(matches!(
            served.answer(
                1,
                Query::SpaceSubtree {
                    report: 9,
                    node: None
                }
            ),
            Answer::Error {
                code: statglass_proto::ErrorCode::Internal,
                ..
            }
        ));
        assert!(unsupported(&served.answer(1, Query::Unknown)));
    }

    #[test]
    fn durable_queries_validate_before_reads_and_report_unavailable_history() {
        use statglass_schema::durable_usage::*;
        let served = host();
        let server = HostServer::new(served.clone(), Arc::new(HistoryStore::unavailable()));
        let mut request = HistoricalUsageRequest {
            host: served.record.id,
            from_ms: 0,
            to_ms: 60000,
            by: HistoricalUsageMetric::Cpu,
            app_names: Vec::new(),
        };
        assert!(matches!(
            server.answer(1, Query::HistoricalUsage(request.clone())),
            Answer::Error {
                code: statglass_proto::ErrorCode::HistoryUnavailable,
                ..
            }
        ));
        request.to_ms = request.from_ms;
        assert!(matches!(
            server.answer(1, Query::HistoricalUsage(request.clone())),
            Answer::Error {
                code: statglass_proto::ErrorCode::InvalidArgument,
                ..
            }
        ));
        request.to_ms = 60000;
        request.host = HostId(Uuid::nil());
        assert!(matches!(
            server.answer(1, Query::HistoricalUsage(request)),
            Answer::Error {
                code: statglass_proto::ErrorCode::InvalidArgument,
                ..
            }
        ));
    }

    #[test]
    fn durable_queries_serve_source_sqlite_and_preserve_every_process_page() {
        use statglass_schema::durable_usage::*;
        use statglass_store::usage::*;
        let dir = tempfile::tempdir().unwrap();
        let history = Arc::new(HistoryStore::open(dir.path()));
        let served = host();
        let writer = history.register_host(&served.record).unwrap();
        let coverage = PerMetric::from_fn(|_| UsageSourceCoverage {
            supported: true,
            measured_ms: 10000,
            causes: 0,
        });
        let facts = UsageFacts {
            cpu_seconds: 1.0,
            present_ms: 10000,
            coverage,
            ..Default::default()
        };
        writer
            .write_usage_bucket(
                served.record.id,
                UsageBucket {
                    from_ms: 10000,
                    to_ms: 20000,
                    source: coverage,
                    apps: vec![UsageAppFacts {
                        name: "Compiler".into(),
                        facts: UsageFacts {
                            cpu_seconds: 101.0,
                            ..facts.clone()
                        },
                    }],
                    processes: (0..101)
                        .map(|n| UsageProcessFacts {
                            app_name: "Compiler".into(),
                            pid: 1000 + n,
                            start_time_us: i64::from(n),
                            name: "worker".into(),
                            facts: facts.clone(),
                        })
                        .collect(),
                    uncertain_network: Vec::new(),
                },
            )
            .unwrap();
        writer.flush().unwrap();
        let server = HostServer::new(served.clone(), history);
        let query = HistoricalUsageRequest {
            host: served.record.id,
            from_ms: 10000,
            to_ms: 20000,
            by: HistoricalUsageMetric::Cpu,
            app_names: Vec::new(),
        };
        let Answer::HistoricalUsage(apps) = server.answer(1, Query::HistoricalUsage(query)) else {
            panic!("expected source history")
        };
        assert_eq!(apps.apps.len(), 1);
        assert_eq!(apps.apps[0].name, "Compiler");
        assert_eq!(apps.apps[0].figures.cpu_avg_pct, Some(1010.0));
        let mut query = UsageProcessRequest {
            host: served.record.id,
            from_ms: 10000,
            to_ms: 20000,
            app_name: "Compiler".into(),
            by: HistoricalUsageMetric::Cpu,
            page_size: 100,
            cursor: None,
        };
        let Answer::UsageProcesses(first) = server.answer(1, Query::UsageProcesses(query.clone()))
        else {
            panic!("expected first page")
        };
        assert_eq!(first.processes.len(), 100);
        query.cursor = first.next_cursor;
        assert!(query.cursor.is_some());
        let Answer::UsageProcesses(last) = server.answer(1, Query::UsageProcesses(query.clone()))
        else {
            panic!("expected last page")
        };
        assert_eq!(last.processes.len(), 1);
        assert!(last.next_cursor.is_none());
        assert_ne!(first.processes[0].pid, last.processes[0].pid);
        query.to_ms += 10000;
        assert!(matches!(
            server.answer(1, Query::UsageProcesses(query)),
            Answer::Error {
                code: statglass_proto::ErrorCode::InvalidArgument,
                ..
            }
        ));
    }

    /// A scan belongs to the session that started it: another session ending or clearing
    /// leaves it running, its own session ending or clearing cancels it and drops the
    /// report.
    #[test]
    fn ending_the_owning_session_stops_its_scan() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("file.bin"), [1u8; 4096]).unwrap();
        let service = Arc::new(SpaceService::folder(dir.path().to_path_buf()));
        let server = HostServer::new(host(), Arc::new(HistoryStore::unavailable()))
            .with_space(service.clone());
        let volume = service.volumes().remove(0).mount;
        let start = || Query::SpaceStart {
            volume: volume.clone(),
            include: Vec::new(),
        };
        let Answer::SpaceStatus(started) = server.answer(1, start()) else {
            panic!("expected a status")
        };
        // Another session's end, clear or cancel leaves session 1's scan, running or done.
        server.end_session(2);
        assert!(matches!(server.answer(3, Query::SpaceClear), Answer::Done));
        assert!(matches!(
            server.answer(3, Query::SpaceCancel),
            Answer::Error { .. }
        ));
        let kept = service.status();
        assert_ne!(kept.phase, SpacePhase::Idle);
        assert_ne!(kept.phase, SpacePhase::Cancelled);
        assert_eq!(kept.report_id, started.report_id);
        server.end_session(1);
        assert_eq!(service.status().phase, SpacePhase::Idle);
        assert!(service.report().is_none());

        // Its dashboard closing clears it the same way.
        assert!(matches!(server.answer(4, start()), Answer::SpaceStatus(_)));
        server.answer(4, Query::SpaceClear);
        assert_eq!(service.status().phase, SpacePhase::Idle);
    }

    #[test]
    fn closing_one_viewer_preserves_other_viewers_and_local_demand() {
        let mut interests = InterestSet::default();
        interests.local.detail = true;
        interests.local.process_period_ms = Some(5000);
        interests.set_remote(
            1,
            RemoteInterest {
                detail: true,
                process_period_ms: Some(1000),
                gpu_processes: true,
                ..Default::default()
            },
        );
        interests.set_remote(
            2,
            RemoteInterest {
                network_processes: true,
                process_period_ms: Some(3000),
                ..Default::default()
            },
        );
        let merged = interests.merged();
        assert_eq!(merged.process_period_ms, Some(1000));
        assert!(merged.gpu_processes && merged.network_processes && merged.detail);
        interests.set_remote(1, RemoteInterest::default());
        let merged = interests.merged();
        assert_eq!(merged.process_period_ms, Some(3000));
        assert!(!merged.gpu_processes);
        assert!(merged.network_processes && merged.detail);
        interests.set_remote(2, RemoteInterest::default());
        assert_eq!(interests.merged(), interests.local);
    }
}
