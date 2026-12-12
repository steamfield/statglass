//! Recent sample requests and replies across the D-165 protocol boundary.

use ciborium::Value;
use serde::{Deserialize, Deserializer};
use statglass_proto::{
    Answer, ErrorCode, Message, Query, RecentSamplesAnswer, RecentSamplesQuery, WireSampleRun,
    WireSampleSeries, decode_message, encode_message,
};
use statglass_schema::{SeriesKey, SeriesSelector};

fn request(key: &SeriesKey) -> Message {
    Message::Request {
        id: 8,
        query: Query::RecentSamples(RecentSamplesQuery {
            series: vec![SeriesSelector {
                metric: key.metric.clone(),
                labels: key.labels.clone(),
            }],
            since_ms: 10_000,
        }),
    }
}

#[test]
fn recent_samples_round_trip_with_labels_gaps_and_cadence_changes() {
    let key = SeriesKey::parse("cpu.load{core=P2}").unwrap();
    let series = WireSampleSeries {
        key: key.clone(),
        runs: vec![
            WireSampleRun {
                start_ms: 10_000,
                interval_ms: 2_000,
                values: vec![Some(12.25), None],
            },
            WireSampleRun {
                start_ms: 13_000,
                interval_ms: 1_000,
                values: vec![Some(0.0), Some(58.7)],
            },
        ],
    };
    let reply = Message::Reply {
        id: 8,
        answer: Answer::RecentSamples(RecentSamplesAnswer {
            series: vec![series],
        }),
    };
    for message in [request(&key), reply] {
        assert_eq!(
            decode_message(&encode_message(&message).unwrap()).unwrap(),
            message
        );
    }
}

#[derive(Debug, Deserialize, PartialEq)]
#[serde(tag = "q", content = "a")]
enum OldQuery {
    NetworkAddresses,
    #[serde(other)]
    Unknown,
}

#[derive(Debug, Deserialize, PartialEq)]
#[serde(tag = "t", content = "c")]
enum OldMessage {
    Request {
        id: u32,
        #[serde(deserialize_with = "old_lenient")]
        query: OldQuery,
    },
}

// D-117 decodes a query's tag and payload together, falling back for unfamiliar bodies.
fn old_lenient<'de, D: Deserializer<'de>>(d: D) -> Result<OldQuery, D::Error> {
    Ok(Value::deserialize(d)?
        .deserialized()
        .unwrap_or(OldQuery::Unknown))
}

#[test]
fn older_hosts_decode_recent_samples_as_unknown_and_their_refusal_still_decodes() {
    for (message, query) in [
        (
            Message::Request {
                id: 8,
                query: Query::NetworkAddresses,
            },
            OldQuery::NetworkAddresses,
        ),
        (
            request(&SeriesKey::parse("cpu.total").unwrap()),
            OldQuery::Unknown,
        ),
    ] {
        let bytes = encode_message(&message).unwrap();
        assert_eq!(
            ciborium::from_reader::<OldMessage, _>(bytes.as_slice()).unwrap(),
            OldMessage::Request { id: 8, query }
        );
    }
    assert_eq!(
        decode_message(include_bytes!("fixtures/v1/reply_error.cbor")).unwrap(),
        Message::Reply {
            id: 8,
            answer: Answer::Error {
                code: ErrorCode::Unsupported,
                message: "not answered by this host".into(),
            },
        }
    );
}
