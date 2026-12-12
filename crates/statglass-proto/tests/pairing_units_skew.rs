//! Wire skew tests for `PairReply::Approved::units` (D-165): round trips with and
//! without units, omission of absent units for older peers, and lenient decoding when
//! a newer host sends an unknown unit variant.

use ciborium::Value;
use serde::{Deserialize, Serialize};
use statglass_proto::pairing::{
    BundleHost, BundleHostKey, BundleRoute, BundleTarget, PairReply, decode_pair_body,
    encode_pair_frame,
};
use statglass_schema::{
    HostId, SharedUnits,
    settings::{MemoryUnit, NetworkUnit},
};
use uuid::Uuid;

fn host() -> BundleHost {
    BundleHost {
        host_id: HostId(Uuid::from_u128(1)),
        name: "Studio".into(),
        os: "macos".into(),
        user: "riley".into(),
        port: None,
        targets: vec![BundleTarget {
            route: BundleRoute::Lan,
            host: "studio.local".into(),
        }],
        host_keys: vec![BundleHostKey {
            algorithm: "ssh-ed25519".into(),
            sha256: format!("SHA256:{}e8A", "Ab3z".repeat(10)),
        }],
    }
}

/// An older phone or Mac layout from before `PairReply::Approved::units` existed.
#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum OlderApprovedReply {
    Approved {
        device: String,
        hosts: Vec<BundleHost>,
    },
}

fn encode_cbor(value: &Value) -> Vec<u8> {
    let mut bytes = Vec::new();
    ciborium::into_writer(value, &mut bytes).expect("ciborium Value encodes to a Vec");
    bytes
}

#[test]
fn pairing_reply_round_trips_with_shared_units() {
    for units in [
        SharedUnits {
            network: NetworkUnit::BitsPerSec,
            memory: MemoryUnit::Binary,
        },
        SharedUnits {
            network: NetworkUnit::BytesPerSec,
            memory: MemoryUnit::Decimal,
        },
    ] {
        let reply = PairReply::Approved {
            device: "7F3A2C".into(),
            hosts: vec![host()],
            unavailable: Vec::new(),
            units: Some(units),
        };
        let frame = encode_pair_frame(&reply).unwrap();
        assert_eq!(decode_pair_body::<PairReply>(&frame[4..]).unwrap(), reply);

        // An older phone without the `units` field ignores it and still pairs.
        assert_eq!(
            decode_pair_body::<OlderApprovedReply>(&frame[4..]).unwrap(),
            OlderApprovedReply::Approved {
                device: "7F3A2C".into(),
                hosts: vec![host()],
            }
        );
    }
}

#[test]
fn pairing_reply_without_units_omits_the_field_and_decodes_older_macs() {
    let reply = PairReply::Approved {
        device: "7F3A2C".into(),
        hosts: vec![host()],
        unavailable: Vec::new(),
        units: None,
    };
    let frame = encode_pair_frame(&reply).unwrap();
    let map: Value = ciborium::from_reader(&frame[4..]).unwrap();
    let entries = map.as_map().expect("approved reply is a CBOR map");
    assert!(
        entries
            .iter()
            .all(|(key, _)| key.as_text() != Some("units")),
        "absent units must be omitted from the wire map"
    );
    assert_eq!(decode_pair_body::<PairReply>(&frame[4..]).unwrap(), reply);

    let older_frame = encode_pair_frame(&OlderApprovedReply::Approved {
        device: "7F3A2C".into(),
        hosts: vec![host()],
    })
    .unwrap();
    assert_eq!(
        decode_pair_body::<PairReply>(&older_frame[4..]).unwrap(),
        reply
    );
}

#[test]
fn pairing_reply_decodes_unknown_or_malformed_units_as_none() {
    let base = PairReply::Approved {
        device: "7F3A2C".into(),
        hosts: vec![host()],
        unavailable: Vec::new(),
        units: None,
    };
    let base_frame = encode_pair_frame(&base).unwrap();
    let base_value: Value = ciborium::from_reader(&base_frame[4..]).unwrap();
    let base_entries = base_value.into_map().unwrap();

    let unknown_values = [
        // Unknown memory unit string from a future Mac.
        Value::Map(vec![
            (
                Value::Text("network".into()),
                Value::Text("bytes_per_sec".into()),
            ),
            (
                Value::Text("memory".into()),
                Value::Text("terabytes".into()),
            ),
        ]),
        // Unknown network unit string from a future Mac.
        Value::Map(vec![
            (
                Value::Text("network".into()),
                Value::Text("packets_per_sec".into()),
            ),
            (Value::Text("memory".into()), Value::Text("binary".into())),
        ]),
        // Incomplete units map missing network.
        Value::Map(vec![(
            Value::Text("memory".into()),
            Value::Text("binary".into()),
        )]),
        // Wrong CBOR value types.
        Value::Text("binary".into()),
        Value::Integer(42.into()),
        Value::Array(vec![]),
        Value::Null,
    ];

    for bad_units in unknown_values {
        let mut entries = base_entries.clone();
        entries.push((Value::Text("units".into()), bad_units.clone()));
        let body = encode_cbor(&Value::Map(entries));
        let decoded = decode_pair_body::<PairReply>(&body)
            .unwrap_or_else(|err| panic!("lenient decode failed for {bad_units:?}: {err}"));
        assert_eq!(decoded, base, "expected None units for {bad_units:?}");
    }
}
