//! `recent_samples` through the facade: feature on and off, errors and the reply shape.
use statglass_ipc::{error::CommandError, mobile::HostSamplesRequest};
use statglass_proto::{
    Answer, ErrorCode, Query, RECENT_SAMPLES_FEATURE, RecentSamplesAnswer, RecentSamplesQuery,
    WireSampleRun, WireSampleSeries,
};
use statglass_schema::SeriesSelector;

use super::*;

const UNSUPPORTED: &str = "This host does not send recent samples";

fn memory() -> SeriesKey {
    SeriesKey::parse("mem.used").unwrap()
}

fn request(host: HostId) -> HostSamplesRequest {
    HostSamplesRequest {
        host,
        series: [cpu(), memory()]
            .into_iter()
            .map(|key| SeriesSelector {
                metric: key.metric,
                labels: Default::default(),
            })
            .collect(),
        since_ms: NOW - 60_000,
    }
}

/// Introduces the host, offering recent samples when `samples` is set, and checks the
/// phone agreed to the feature exactly then, so the gate is the host's offer.
async fn handshake(peer: &mut Dial, host: &MobileHost, samples: bool) {
    let mut features = statglass_proto::local_features();
    if samples {
        features.insert(RECENT_SAMPLES_FEATURE.into());
    }
    let identity = endpoint::record(host).identity();
    codec::write(
        &mut peer.peer,
        &Message::Hello(Box::new(Hello {
            proto_version: statglass_proto::PROTO_VERSION,
            min_compatible: statglass_proto::MIN_COMPATIBLE,
            app_version: "fixture".into(),
            host: identity,
            db_instance_uuid: host.id.0,
            capabilities: Capabilities::default(),
            features,
        })),
    )
    .await
    .unwrap();
    let Message::HelloAck(ack) = peer.read().await else {
        panic!("expected HelloAck");
    };
    assert_eq!(ack.features.contains(RECENT_SAMPLES_FEATURE), samples);
    assert!(matches!(peer.read().await, Message::Interest(_)));
    assert!(matches!(peer.read().await, Message::Ping { .. }));
}

/// Reads the one recent-samples request the phone sent and returns its id.
async fn expect_request(peer: &mut Dial, request: &HostSamplesRequest) -> u32 {
    let message = peer.read().await;
    let Message::Request { id, query } = message else {
        panic!("expected one recent-samples request, got {message:?}");
    };
    assert_eq!(
        query,
        Query::RecentSamples(RecentSamplesQuery {
            series: request.series.clone(),
            since_ms: request.since_ms,
        })
    );
    id
}

async fn reply(peer: &mut Dial, request: &HostSamplesRequest, answer: Answer) {
    let id = expect_request(peer, request).await;
    codec::write(&mut peer.peer, &Message::Reply { id, answer })
        .await
        .unwrap();
}

fn call(request: &HostSamplesRequest) -> MobileCall {
    MobileCall::RecentSamples(request.clone())
}

#[tokio::test(start_paused = true)]
async fn a_host_with_the_feature_returns_every_series_and_run_in_its_order() {
    let host = host(1);
    let mut fixture = Fixture::start(vec![host.clone()]);
    let mut peer = fixture.next_dial().await;
    handshake(&mut peer, &host, true).await;
    let request = request(host.id);
    // Memory first, unlike the request, so a mapping that sorts or drops series shows.
    let answer = RecentSamplesAnswer {
        series: vec![
            WireSampleSeries {
                key: memory(),
                runs: vec![WireSampleRun {
                    start_ms: NOW - 10_000,
                    interval_ms: 10_000,
                    values: vec![Some(4096.0), Some(4352.5)],
                }],
            },
            WireSampleSeries {
                key: cpu(),
                runs: vec![
                    WireSampleRun {
                        start_ms: NOW - 6_000,
                        interval_ms: 2_000,
                        values: vec![Some(12.0), None],
                    },
                    WireSampleRun {
                        start_ms: NOW - 2_000,
                        interval_ms: 1_000,
                        values: vec![Some(30.0), Some(31.5)],
                    },
                ],
            },
        ],
    };
    let (samples, ()) = tokio::join!(
        fixture.sessions.call(call(&request)),
        reply(&mut peer, &request, Answer::RecentSamples(answer)),
    );
    assert_eq!(
        samples.unwrap(),
        json!({"series": [
            {"key": memory(), "runs": [
                {"start_ms": NOW - 10_000, "interval_ms": 10_000, "values": [4096.0, 4352.5]},
            ]},
            {"key": cpu(), "runs": [
                {"start_ms": NOW - 6_000, "interval_ms": 2_000, "values": [12.0, null]},
                {"start_ms": NOW - 2_000, "interval_ms": 1_000, "values": [30.0, 31.5]},
            ]},
        ]})
    );
    assert!(timeout(WAIT, codec::read(&mut peer.peer)).await.is_err());
}

#[tokio::test(start_paused = true)]
async fn a_host_without_the_feature_is_unsupported_and_receives_no_request() {
    let host = host(1);
    let mut fixture = Fixture::start(vec![host.clone()]);
    let mut peer = fixture.next_dial().await;
    handshake(&mut peer, &host, false).await;
    assert_eq!(
        fixture.sessions.call(call(&request(host.id))).await,
        Err(CommandError::RemoteUnsupported {
            message: UNSUPPORTED.into()
        }),
    );
    assert!(timeout(WAIT, codec::read(&mut peer.peer)).await.is_err());
}

#[tokio::test(start_paused = true)]
async fn a_host_refusing_the_query_as_unsupported_reads_as_the_same_refusal() {
    let host = host(1);
    let mut fixture = Fixture::start(vec![host.clone()]);
    let mut peer = fixture.next_dial().await;
    handshake(&mut peer, &host, true).await;
    let request = request(host.id);
    let refusal = Answer::Error {
        code: ErrorCode::Unsupported,
        message: "This host does not answer that query".into(),
    };
    let (samples, ()) = tokio::join!(
        fixture.sessions.call(call(&request)),
        reply(&mut peer, &request, refusal),
    );
    assert_eq!(
        samples,
        Err(CommandError::RemoteUnsupported {
            message: UNSUPPORTED.into()
        })
    );
}

#[tokio::test(start_paused = true)]
async fn a_busy_host_returns_its_typed_error_without_a_retry() {
    let host = host(1);
    let mut fixture = Fixture::start(vec![host.clone()]);
    let mut peer = fixture.next_dial().await;
    handshake(&mut peer, &host, true).await;
    let request = request(host.id);
    let message = "the ring is being read".to_owned();
    let busy = Answer::Error {
        code: ErrorCode::Busy,
        message: message.clone(),
    };
    let (samples, ()) = tokio::join!(
        fixture.sessions.call(call(&request)),
        reply(&mut peer, &request, busy),
    );
    assert_eq!(samples, Err(CommandError::RemoteBusy { message }));
    assert!(timeout(WAIT, codec::read(&mut peer.peer)).await.is_err());
}

#[tokio::test(start_paused = true)]
async fn an_unknown_host_is_refused_by_id() {
    let known = host(1);
    let absent = host(2);
    let fixture = Fixture::start(vec![known]);
    assert_eq!(
        fixture.sessions.call(call(&request(absent.id))).await,
        Err(CommandError::UnknownHost { host: absent.id })
    );
}

#[tokio::test(start_paused = true)]
async fn a_disconnected_session_fails_at_once_and_the_host_is_never_asked() {
    let host = host(1);
    let mut fixture = Fixture::start(vec![host.clone()]);
    let mut peer = fixture.next_dial().await;
    assert_eq!(
        timeout(
            Duration::ZERO,
            fixture.sessions.call(call(&request(host.id)))
        )
        .await
        .unwrap(),
        Err(CommandError::RemoteUnreachable {
            message: "the host is not connected".into()
        }),
    );
    handshake(&mut peer, &host, true).await;
    assert!(timeout(WAIT, codec::read(&mut peer.peer)).await.is_err());
}

#[tokio::test(start_paused = true)]
async fn a_session_that_drops_mid_call_reports_the_host_unreachable() {
    let host = host(1);
    let mut fixture = Fixture::start(vec![host.clone()]);
    let mut peer = fixture.next_dial().await;
    handshake(&mut peer, &host, true).await;
    let request = request(host.id);
    let (samples, ()) = tokio::join!(fixture.sessions.call(call(&request)), async {
        expect_request(&mut peer, &request).await;
        drop(peer);
    });
    assert_eq!(
        samples,
        Err(CommandError::RemoteUnreachable {
            message: "the host disconnected".into()
        })
    );
}
