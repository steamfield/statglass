//! Answers remote queries from the sampled host's live ring, history and services.
//! Only the session that started a space scan can cancel or clear it. Ending the session
//! stops the scan and drops its report. A remote scan never enters privacy-protected
//! locations, so a remote user cannot read through this app's macOS privacy grants.
use crate::host_server::{HostServer, ServedHost};
use statglass_engine::disk_space::{SpaceError, SpaceService};
use statglass_engine::{BackfillSegment, LiveHub, RING_SPAN_MS, wall_ms};
use statglass_proto::{
    Answer, ErrorCode, MAX_SAMPLE_SELECTORS, Query, RecentSamplesAnswer, RecentSamplesQuery,
    WireSampleRun, WireSampleSeries,
};
use statglass_schema::disk_space::SpaceVolume;
use statglass_schema::lock::LockExt;
use statglass_schema::{JS_SAFE_INT_MAX, SeriesKey, SeriesSelector};
use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};

// Reserve 40% of the wire limit for framing and variation in CBOR metadata.
const SAMPLE_REPLY_BUDGET: usize = crate::codec::MAX_WIRE_BYTES * 3 / 5;
const SAMPLE_VALUE_BYTES: usize = 5;
const SAMPLE_RUN_BYTES: usize = 64;
const SAMPLE_KEY_BYTES: usize = 64;
const LABEL_PAIR_BYTES: usize = 20;

/// The host's space report service, and which session started its scan.
pub struct SpaceAccess {
    service: Arc<SpaceService>,
    owner: Mutex<Option<u64>>,
}

impl SpaceAccess {
    pub fn new(service: Arc<SpaceService>) -> Self {
        Self {
            service,
            owner: Mutex::new(None),
        }
    }

    /// Answers a disk space query for `session`; any other query is [`unsupported`].
    pub(crate) fn answer(&self, session: u64, query: Query) -> Answer {
        let service = &self.service;
        let result = match query {
            Query::SpaceVolumes => Ok(Answer::SpaceVolumes(
                service
                    .volumes()
                    .into_iter()
                    .map(|v| SpaceVolume {
                        protected: Vec::new(),
                        ..v
                    })
                    .collect(),
            )),
            // `include` names protected locations, which a remote scan never enters.
            Query::SpaceStart { volume, .. } => service.start(&volume, &[]).map(|status| {
                *self.owner.lock_ok() = Some(session);
                Answer::SpaceStatus(status)
            }),
            Query::SpaceStatus => Ok(Answer::SpaceStatus(service.status())),
            Query::SpaceCancel => {
                if matches!(*self.owner.lock_ok(), Some(owner) if owner != session) {
                    return Answer::Error {
                        code: ErrorCode::Internal,
                        message: "Another StatGlass started this scan".into(),
                    };
                }
                service.cancel();
                Ok(Answer::Done)
            }
            Query::SpaceClear => {
                self.release(session);
                Ok(Answer::Done)
            }
            Query::SpaceReport => Ok(Answer::SpaceReport(service.report().map(Box::new))),
            Query::SpaceSubtree { report, node } => {
                service.subtree(report, node).map(Answer::SpaceSubtree)
            }
            Query::SpaceLargestFiles { report } => {
                service.largest_files(report).map(Answer::SpaceFiles)
            }
            Query::SpacePath { report, target } => service
                .reveal_path(report, target)
                .map(|path| Answer::SpacePath(path.to_string_lossy().into_owned())),
            _ => return unsupported(),
        };
        result.unwrap_or_else(|e: SpaceError| Answer::Error {
            code: ErrorCode::Internal,
            message: e.to_string(),
        })
    }

    /// A session ended: a scan it started stops, and its report goes, so a controller
    /// that went away leaves no walk running and no tree held on the host.
    pub(crate) fn release(&self, session: u64) {
        let mut owner = self.owner.lock_ok();
        if *owner == Some(session) {
            *owner = None;
            self.service.cancel();
            self.service.clear();
        }
    }
}

/// The standard refusal for a host query this host cannot answer.
pub fn unsupported() -> Answer {
    Answer::Error {
        code: ErrorCode::Unsupported,
        message: "This host does not answer that query".into(),
    }
}

impl<H: ServedHost> HostServer<H> {
    pub(crate) fn answer_query(&self, session: u64, query: Query) -> Answer {
        match query {
            Query::History(query) => self.history_limits.answer(self.history(), &query, |query| {
                crate::history_query::answer(self, query)
            }),
            Query::NetworkAddresses => Answer::NetworkAddresses(self.host().network_addresses()),
            Query::RecentSamples(query) => recent_samples(self.host().hub(), query, wall_ms()),
            Query::UsageByApp {
                from_ms,
                to_ms,
                by,
                limit,
            } => Answer::UsageByApp(self.host().hub().usage_by_app(
                // Timestamps are below 2^53 (statglass-schema); a wire value past that would
                // overflow the bucket rounding.
                from_ms.clamp(-JS_SAFE_INT_MAX, JS_SAFE_INT_MAX),
                to_ms.clamp(-JS_SAFE_INT_MAX, JS_SAFE_INT_MAX),
                by,
                usize::try_from(limit).unwrap_or(usize::MAX).min(500),
            )),
            Query::HistoricalUsage(request) => {
                if let Err(error) = request.validate() {
                    return invalid(&error.to_string());
                }
                if request.host != self.host().record().id {
                    return invalid("usage query host does not match this host");
                }
                self.history()
                    .historical_usage(&request, || {
                        self.host()
                            .hub()
                            .recent_usage_apps(request.from_ms, request.to_ms)
                    })
                    .map(Answer::HistoricalUsage)
                    .unwrap_or_else(usage_error)
            }
            Query::UsageProcesses(request) => {
                if let Err(error) = request.validate() {
                    return invalid(&error.to_string());
                }
                if request.host != self.host().record().id {
                    return invalid("usage query host does not match this host");
                }
                self.history()
                    .usage_processes(&request, || {
                        self.host().hub().recent_usage_processes(
                            request.from_ms,
                            request.to_ms,
                            &request.app_name,
                        )
                    })
                    .map(Answer::UsageProcesses)
                    .unwrap_or_else(usage_error)
            }
            Query::AlertRules => self.host().alert_rules(),
            Query::SetAlertRules {
                base_revision,
                rules,
                keep,
            } => self.host().set_alert_rules(base_revision, rules, keep),
            Query::Unknown => unsupported(),
            space => match self.space() {
                Some(access) => access.answer(session, space),
                None => unsupported(),
            },
        }
    }

    pub(crate) fn release_queries(&self, session: u64) {
        if let Some(access) = self.space() {
            access.release(session);
        }
    }
}

fn recent_samples(hub: &LiveHub, query: RecentSamplesQuery, now: i64) -> Answer {
    let count = query.series.len();
    if count > usize::from(MAX_SAMPLE_SELECTORS) {
        return invalid(&format!(
            "Requested {count} recent sample selectors. Select at most {MAX_SAMPLE_SELECTORS}."
        ));
    }
    if query.since_ms > now || query.series.is_empty() {
        return Answer::RecentSamples(RecentSamplesAnswer { series: vec![] });
    }
    let since_ms = query.since_ms.max(now - RING_SPAN_MS);
    let segments = hub.backfill(since_ms);
    let series = newest_sample_runs(&segments, &query.series)
        .into_iter()
        .map(|((_, key), mut runs)| {
            runs.reverse();
            WireSampleSeries {
                key: key.clone(),
                runs,
            }
        })
        .collect();
    Answer::RecentSamples(RecentSamplesAnswer { series })
}

// The first matching selector determines each key's position, even across layout changes.
fn newest_sample_runs<'a>(
    segments: &'a [BackfillSegment],
    selectors: &[SeriesSelector],
) -> BTreeMap<(usize, &'a SeriesKey), Vec<WireSampleRun>> {
    let mut remaining = SAMPLE_REPLY_BUDGET;
    let mut by_key = BTreeMap::new();
    // Spend the budget newest first. Every matching column shares the same row cutoff.
    for segment in segments.iter().rev() {
        let mut columns = Vec::new();
        for (column, key) in segment.layout.series.iter().enumerate() {
            let Some(order) = selectors.iter().position(|selector| selector.matches(key)) else {
                continue;
            };
            remaining = remaining.saturating_sub(SAMPLE_RUN_BYTES);
            if !by_key.contains_key(&(order, key)) {
                remaining = remaining.saturating_sub(sample_key_bytes(key));
            }
            columns.push(((order, key), column));
        }
        if columns.is_empty() {
            continue;
        }
        let row_bytes = columns.len() * SAMPLE_VALUE_BYTES;
        let keep = segment.rows.len().min(remaining / row_bytes);
        if keep == 0 {
            break;
        }
        let skip = segment.rows.len() - keep;
        for (index, column) in columns {
            let runs = by_key.entry(index).or_insert_with(Vec::new);
            runs.push(sample_run(segment, column, skip));
        }
        if skip > 0 {
            break;
        }
        remaining -= keep * row_bytes;
    }
    by_key
}

fn sample_key_bytes(key: &SeriesKey) -> usize {
    // Allow for the series map and the CBOR headers around each pair of label strings.
    let labels: usize = key
        .labels
        .iter()
        .map(|(k, v)| LABEL_PAIR_BYTES + k.len() + v.len())
        .sum();
    SAMPLE_KEY_BYTES + key.metric.as_str().len() + labels
}

fn sample_run(segment: &BackfillSegment, column: usize, skip: usize) -> WireSampleRun {
    let interval_ms = i64::from(segment.interval_ms);
    let offset = i64::try_from(skip).unwrap_or(i64::MAX);
    WireSampleRun {
        start_ms: segment.start_ms + offset * interval_ms,
        interval_ms,
        values: segment
            .rows
            .iter()
            .skip(skip)
            .map(|row| row.get(column).copied().filter(|value| value.is_finite()))
            .collect(),
    }
}

fn invalid(message: &str) -> Answer {
    Answer::Error {
        code: ErrorCode::InvalidArgument,
        message: message.into(),
    }
}

fn usage_error(error: statglass_engine::HistoryStoreError) -> Answer {
    match error {
        statglass_engine::HistoryStoreError::Unavailable { .. }
        | statglass_engine::HistoryStoreError::Store(statglass_store::StoreError::WriterGone) => {
            Answer::Error {
                code: ErrorCode::HistoryUnavailable,
                message: "History is unavailable on this host".into(),
            }
        }
        statglass_engine::HistoryStoreError::Store(statglass_store::StoreError::Usage(message)) => {
            invalid(&message)
        }
        statglass_engine::HistoryStoreError::Store(error) if error.is_busy() => Answer::Error {
            code: ErrorCode::Busy,
            message: error.to_string(),
        },
        // A damaged database file cannot answer until it is reset on the host. A row that
        // fails to decode stays `Internal`: the rest of the store still answers.
        statglass_engine::HistoryStoreError::Store(error) if error.is_corrupt_database() => {
            Answer::Error {
                code: ErrorCode::HistoryUnavailable,
                message: error.to_string(),
            }
        }
        error => Answer::Error {
            code: ErrorCode::Internal,
            message: error.to_string(),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{DeviceTag, ServerProvider, SessionScope, codec, encode_preface, serve_connection};
    use statglass_engine::{BusMsg, FrameLayout, HistoryStore, HistoryStoreError, LiveFrame};
    use statglass_proto::{HelloAck, HostAlertRules, Message, RECENT_SAMPLES_FEATURE, RuleEntry};
    use statglass_schema::{
        AlertRule, Capabilities, Cmp, Condition, HostRecord, Labels, MetricId, OsKind,
    };
    use statglass_store::{StoreError, rusqlite};
    use tokio::io::AsyncWriteExt;
    use uuid::Uuid;

    #[derive(Default)]
    struct DefaultHost(LiveHub);

    impl ServedHost for DefaultHost {
        fn record(&self) -> HostRecord {
            crate::test_support::bare_host(7, "Server", OsKind::Linux)
        }

        fn capabilities(&self) -> Capabilities {
            Capabilities::default()
        }

        fn hub(&self) -> &LiveHub {
            &self.0
        }

        fn set_remote_interest(&self, _: u64, _: statglass_proto::RemoteInterest) {}
    }

    fn sample_host() -> HostServer<DefaultHost> {
        HostServer::new(
            Arc::new(DefaultHost::default()),
            Arc::new(HistoryStore::unavailable()),
        )
    }

    fn samples(since_ms: i64, keys: &[&str]) -> Query {
        let series = keys
            .iter()
            .map(|name| {
                let SeriesKey { metric, labels } = SeriesKey::parse(name).unwrap();
                SeriesSelector { metric, labels }
            })
            .collect();
        Query::RecentSamples(RecentSamplesQuery { series, since_ms })
    }

    fn publish(
        hub: &LiveHub,
        layout: &Arc<FrameLayout>,
        ts_ms: i64,
        interval_ms: u32,
        values: &[f32],
    ) {
        hub.publish(BusMsg::Frame(Arc::new(LiveFrame {
            ts_ms,
            interval_ms,
            layout: layout.clone(),
            timeline: 0,
            values: values.into(),
            held: values.into(),
            holds: vec![2_500; values.len()].into(),
        })));
    }

    fn run(start_ms: i64, interval_ms: i64, values: &[Option<f32>]) -> WireSampleRun {
        WireSampleRun {
            start_ms,
            interval_ms,
            values: values.to_vec(),
        }
    }

    #[test]
    fn recent_samples_follow_labels_across_layouts_and_preserve_gaps_and_ticks() {
        let server = sample_host();
        let hub = server.live();
        let start = wall_ms() - 20_000;
        let first = SeriesKey::parse("cpu.load{core=P1}").unwrap();
        let second = SeriesKey::parse("cpu.load{core=P2}").unwrap();
        let fast = Arc::new(FrameLayout {
            layout_no: 1,
            series: [first.clone(), second.clone()].into(),
        });
        let slow = Arc::new(FrameLayout {
            layout_no: 2,
            series: [second.clone(), first].into(),
        });
        publish(&hub, &fast, start - 1_000, 1_000, &[90.0, 10.0]);
        publish(&hub, &fast, start, 1_000, &[91.0, 0.0]);
        publish(&hub, &fast, start + 1_000, 1_000, &[92.0, f32::NAN]);
        publish(&hub, &slow, start + 3_000, 2_000, &[13.0, 93.0]);
        publish(&hub, &slow, start + 5_000, 2_000, &[14.0, 94.0]);
        publish(&hub, &slow, start + 15_000, 2_000, &[15.0, 95.0]);

        let query = samples(
            start,
            &["cpu.load{core=P2}", "cpu.load{core=P3}", "unknown.metric"],
        );
        let runs = vec![
            run(start, 1_000, &[Some(0.0), None]),
            run(start + 3_000, 2_000, &[Some(13.0), Some(14.0)]),
            run(start + 15_000, 2_000, &[Some(15.0)]),
        ];
        assert_eq!(
            server.answer(1, query),
            Answer::RecentSamples(RecentSamplesAnswer {
                series: vec![WireSampleSeries { key: second, runs }],
            })
        );
    }

    #[test]
    fn recent_samples_clamp_stale_rows_and_accept_empty_and_future_windows() {
        let server = sample_host();
        let empty = Answer::RecentSamples(RecentSamplesAnswer { series: vec![] });
        let query = |since| samples(since, &["cpu.total"]);
        assert_eq!(server.answer(1, query(0)), empty);

        let key = SeriesKey::parse("cpu.total").unwrap();
        let layout = Arc::new(FrameLayout {
            layout_no: 1,
            series: [key.clone()].into(),
        });
        let now = wall_ms();
        let cutoff = now - RING_SPAN_MS;
        let start_ms = now - 10_000;
        let hub = server.live();
        publish(&hub, &layout, cutoff - 1_000, 1_000, &[1.0]);
        publish(&hub, &layout, start_ms, 1_000, &[2.0]);
        let expected = Answer::RecentSamples(RecentSamplesAnswer {
            series: vec![WireSampleSeries {
                key,
                runs: vec![run(start_ms, 1_000, &[Some(2.0)])],
            }],
        });
        for since in [i64::MIN, 0] {
            assert_eq!(server.answer(1, query(since)), expected);
        }
        assert_eq!(server.answer(1, samples(0, &[])), empty);
        // A clock step can leave a frame ahead of the host's current wall time.
        let future = now + 600_000;
        publish(&hub, &layout, future, 1_000, &[3.0]);
        assert_eq!(server.answer(1, query(future)), empty);
    }

    #[test]
    fn recent_samples_accept_64_selectors_and_refuse_65_even_on_an_empty_ring() {
        let server = sample_host();
        assert_eq!(
            server.answer(1, samples(0, &["cpu.total"; 64])),
            Answer::RecentSamples(RecentSamplesAnswer { series: vec![] })
        );
        assert_eq!(
            server.answer(1, samples(0, &["cpu.total"; 65])),
            Answer::Error {
                code: ErrorCode::InvalidArgument,
                message: "Requested 65 recent sample selectors. Select at most 64.".into(),
            }
        );
    }

    async fn sample_reply(
        server: Arc<HostServer<DefaultHost>>,
        scope: SessionScope,
        query: Query,
    ) -> Answer {
        let (mut client, peer) = tokio::io::duplex(4096);
        let serving = tokio::spawn(serve_connection(peer, server));
        let Message::Hello(hello) = codec::read(&mut client).await.unwrap() else {
            panic!("expected a host hello");
        };
        assert!(hello.features.contains(RECENT_SAMPLES_FEATURE));
        client.write_all(&encode_preface(&scope)).await.unwrap();
        let ack = HelloAck {
            proto_version: hello.proto_version,
            features: hello.features,
        };
        codec::write(&mut client, &Message::HelloAck(ack))
            .await
            .unwrap();
        codec::write(&mut client, &Message::Request { id: 7, query })
            .await
            .unwrap();
        let answer = tokio::time::timeout(crate::test_support::WAIT, async {
            loop {
                match codec::read(&mut client).await.unwrap() {
                    Message::SourceStatus(_) | Message::HostSummary(_) => {}
                    Message::Reply { id: 7, answer } => break answer,
                    other => panic!("unexpected message: {other:?}"),
                }
            }
        })
        .await
        .unwrap();
        drop(client);
        assert!(serving.await.unwrap().is_err());
        answer
    }

    #[tokio::test]
    async fn recent_samples_are_advertised_and_served_to_full_and_phone_sessions() {
        let server = Arc::new(sample_host());
        let start_ms = wall_ms() - 1_000;
        let first = SeriesKey::parse("cpu.load{core=P1}").unwrap();
        let second = SeriesKey::parse("cpu.load{core=P2}").unwrap();
        let layout = Arc::new(FrameLayout {
            layout_no: 1,
            series: [first.clone(), second.clone()].into(),
        });
        publish(&server.live(), &layout, start_ms, 1_000, &[7.0, 8.0]);
        let series = |key, value| WireSampleSeries {
            key,
            runs: vec![run(start_ms, 1_000, &[Some(value)])],
        };
        let expected = Answer::RecentSamples(RecentSamplesAnswer {
            series: vec![series(second, 8.0), series(first, 7.0)],
        });
        let phone = SessionScope::Restricted {
            device: DeviceTag::parse("7F3A2C").unwrap(),
        };
        for scope in [SessionScope::Full, phone] {
            let query = samples(0, &["cpu.load{core=P2}", "cpu.load"]);
            assert_eq!(sample_reply(server.clone(), scope, query).await, expected);
        }
    }

    fn core_layout() -> Arc<FrameLayout> {
        Arc::new(FrameLayout {
            layout_no: 1,
            series: (0..64)
                .map(|i| SeriesKey::parse(&format!("cpu.load{{core={i:02}}}")).unwrap())
                .collect(),
        })
    }

    fn bounded_core_samples(
        server: &HostServer<DefaultHost>,
        layout: &FrameLayout,
        since_ms: i64,
    ) -> RecentSamplesAnswer {
        let reply = Message::Reply {
            id: u32::MAX,
            answer: server.answer(1, samples(since_ms, &["cpu.load"])),
        };
        let bytes = statglass_proto::encode_message(&reply).unwrap().len();
        assert!(bytes < codec::MAX_WIRE_BYTES, "reply took {bytes} bytes");
        let Message::Reply {
            answer: Answer::RecentSamples(answer),
            ..
        } = reply
        else {
            panic!("expected recent samples");
        };
        assert!(
            answer
                .series
                .iter()
                .map(|series| &series.key)
                .eq(layout.series.iter())
        );
        answer
    }

    #[test]
    fn oversized_recent_samples_keep_the_same_newest_window_for_every_key() {
        let server = sample_host();
        let hub = server.live();
        let layout = core_layout();
        // A CBOR float that needs all five bytes puts 64 full-rate series over 1 MiB.
        let since_ms = wall_ms() - 3_500_000;
        for i in 0..3_400 {
            publish(&hub, &layout, since_ms + i * 1_000, 1_000, &[42.123; 64]);
        }
        let slow_start = since_ms + 3_400_000;
        for i in 0..50 {
            publish(&hub, &layout, slow_start + i * 2_000, 2_000, &[51.123; 64]);
        }
        let answer = bounded_core_samples(&server, &layout, since_ms);
        let cutoff = answer.series[0].runs[0].start_ms;
        assert!(cutoff > since_ms && cutoff < slow_start);
        assert_eq!((cutoff - since_ms) % 1_000, 0);
        let kept = usize::try_from((slow_start - cutoff) / 1_000).unwrap();
        let expected = [
            run(cutoff, 1_000, &vec![Some(42.123); kept]),
            run(slow_start, 2_000, &[Some(51.123); 50]),
        ];
        for series in answer.series {
            assert_eq!(series.runs, expected);
        }
    }

    #[test]
    fn fragmented_recent_samples_budget_for_run_headers_and_drop_whole_segments() {
        let server = sample_host();
        let hub = server.live();
        let layout = core_layout();
        let since_ms = wall_ms() - 2_500_000;
        for i in 0..500 {
            publish(&hub, &layout, since_ms + i * 5_000, 1_000, &[42.123; 64]);
        }
        let answer = bounded_core_samples(&server, &layout, since_ms);
        let cutoff = answer.series[0].runs[0].start_ms;
        assert!(cutoff > since_ms);
        let expected: Vec<_> = (0..500)
            .map(|i| since_ms + i * 5_000)
            .filter(|&ts| ts >= cutoff)
            .map(|ts| run(ts, 1_000, &[Some(42.123)]))
            .collect();
        for series in answer.series {
            assert_eq!(series.runs, expected);
        }
    }

    #[derive(Default)]
    struct AlertHost {
        host: DefaultHost,
        set_call: Mutex<Option<Query>>,
    }

    impl ServedHost for AlertHost {
        fn record(&self) -> HostRecord {
            self.host.record()
        }

        fn capabilities(&self) -> Capabilities {
            self.host.capabilities()
        }

        fn hub(&self) -> &LiveHub {
            self.host.hub()
        }

        fn set_remote_interest(&self, session: u64, interest: statglass_proto::RemoteInterest) {
            self.host.set_remote_interest(session, interest);
        }

        fn alert_rules(&self) -> Answer {
            Answer::AlertRules(HostAlertRules {
                revision: 9,
                rules: vec![],
            })
        }

        fn set_alert_rules(
            &self,
            base_revision: i64,
            rules: Vec<RuleEntry>,
            keep: Vec<Uuid>,
        ) -> Answer {
            *self.set_call.lock_ok() = Some(Query::SetAlertRules {
                base_revision,
                rules: rules.clone(),
                keep,
            });
            Answer::AlertRules(HostAlertRules {
                revision: 12,
                rules,
            })
        }
    }

    #[test]
    fn host_without_alert_overrides_refuses_both_queries() {
        let server = HostServer::new(
            Arc::new(DefaultHost::default()),
            Arc::new(HistoryStore::unavailable()),
        );
        for query in [
            Query::AlertRules,
            Query::SetAlertRules {
                base_revision: 9,
                rules: vec![],
                keep: vec![],
            },
        ] {
            assert!(matches!(
                server.answer(1, query),
                Answer::Error {
                    code: ErrorCode::Unsupported,
                    ..
                }
            ));
        }
    }

    #[test]
    fn alert_queries_use_host_overrides_and_forward_the_complete_update() {
        let host = Arc::new(AlertHost::default());
        let server = HostServer::new(host.clone(), Arc::new(HistoryStore::unavailable()));
        assert_eq!(
            server.answer(1, Query::AlertRules),
            Answer::AlertRules(HostAlertRules {
                revision: 9,
                rules: vec![]
            })
        );
        let rules = vec![
            RuleEntry::Known(AlertRule {
                id: Uuid::from_u128(1),
                name: "Boot volume almost full".into(),
                when: Condition::Threshold {
                    series: SeriesSelector {
                        metric: MetricId::from_static("disk.free"),
                        labels: Labels::single("vol", "/"),
                    },
                    op: Cmp::Lt,
                    value: 20e9,
                },
                for_secs: 60,
                cooldown_secs: 600,
                enabled: true,
            }),
            RuleEntry::Unknown(41_u32.into()),
        ];
        let query = Query::SetAlertRules {
            base_revision: 9,
            rules: rules.clone(),
            keep: vec![Uuid::from_u128(6), Uuid::from_u128(3)],
        };
        assert_eq!(
            server.answer(1, query.clone()),
            Answer::AlertRules(HostAlertRules {
                revision: 12,
                rules
            })
        );
        assert_eq!(host.set_call.lock_ok().take(), Some(query));
    }

    #[test]
    fn source_query_errors_preserve_validation_availability_and_retryability() {
        let cases = [
            (
                StoreError::Usage("process history changed; restart expansion".into()),
                ErrorCode::InvalidArgument,
            ),
            (StoreError::WriterGone, ErrorCode::HistoryUnavailable),
            (
                StoreError::Corrupt("bad usage blob".into()),
                ErrorCode::Internal,
            ),
            (
                StoreError::Cbor("bad usage row".into()),
                ErrorCode::Internal,
            ),
            (
                StoreError::Sqlite(rusqlite::Error::SqliteFailure(
                    rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CORRUPT),
                    None,
                )),
                ErrorCode::HistoryUnavailable,
            ),
            (
                StoreError::Locked {
                    path: "history.sqlite".into(),
                },
                ErrorCode::Busy,
            ),
            (
                StoreError::Sqlite(rusqlite::Error::SqliteFailure(
                    rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_FULL),
                    None,
                )),
                ErrorCode::Internal,
            ),
            (
                StoreError::Sqlite(rusqlite::Error::SqliteFailure(
                    rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_BUSY),
                    None,
                )),
                ErrorCode::Busy,
            ),
        ];
        for (error, expected) in cases {
            let Answer::Error { code, message } = usage_error(HistoryStoreError::Store(error))
            else {
                panic!("expected typed error")
            };
            assert_eq!(code, expected);
            assert!(!message.is_empty());
        }
    }
}
