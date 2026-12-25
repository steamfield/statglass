//! The report fields D-170 added, sent to and from a host that doesn't have them.
#![allow(clippy::unwrap_used)] // Fixture helpers panic on bad fixtures by design.
use ciborium::Value;
use statglass_proto::{Answer, Message, decode_message, encode_message};
use statglass_schema::disk_space::{
    SpaceHiddenFolder, SpaceKind, SpaceNode, SpaceReport, SpaceSubtree, SpaceSudo, SpaceVisibility,
    SpaceVolume,
};

fn report() -> SpaceReport {
    SpaceReport {
        id: 7,
        volume: SpaceVolume {
            mount: "/".into(),
            name: "/".into(),
            is_boot: true,
            used_bytes: 100.0,
            total_bytes: 200.0,
            protected: Vec::new(),
        },
        finished_ms: 1.0,
        duration_ms: 2.0,
        items: 3.0,
        used_bytes: 100.0,
        files_bytes: 40.0,
        volumes_bytes: 0.0,
        other_bytes: Some(60.0),
        unreadable: 1,
        unreadable_paths: vec!["home/ci".into()],
        skipped: Vec::new(),
        truncated: false,
        visibility: Some(SpaceVisibility {
            account: "riley".into(),
            denied: 1,
            hidden: vec![SpaceHiddenFolder {
                path: "/home/ci".into(),
                owner: Some("ci".into()),
            }],
            sudo: SpaceSudo::Available,
        }),
    }
}

fn subtree() -> SpaceSubtree {
    let folder = SpaceNode {
        id: Some(1),
        name: "target".into(),
        kind: SpaceKind::Folder,
        bytes: 5.0,
        items: 1.0,
        done: true,
        openable: true,
        children: Vec::new(),
        cache: Some(true),
    };
    SpaceSubtree {
        folder,
        path: Vec::new(),
        children: Vec::new(),
        unmeasured_bytes: None,
        total_bytes: 5.0,
    }
}

fn reply(answer: Answer) -> Message {
    Message::Reply { id: 1, answer }
}

/// Removes every map entry named `key`, as a host from before D-170 encodes.
fn without(value: Value, key: &str) -> Value {
    match value {
        Value::Map(entries) => Value::Map(
            entries
                .into_iter()
                .filter(|(k, _)| k.as_text() != Some(key))
                .map(|(k, v)| (k, without(v, key)))
                .collect(),
        ),
        Value::Array(items) => Value::Array(items.into_iter().map(|v| without(v, key)).collect()),
        other => other,
    }
}

fn from_old_host(message: &Message, key: &str) -> Message {
    let encoded = encode_message(message).unwrap();
    let value: Value = ciborium::from_reader(encoded.as_slice()).unwrap();
    let mut old = Vec::new();
    ciborium::into_writer(&without(value, key), &mut old).unwrap();
    assert!(old.len() < encoded.len(), "{key} was on the wire");
    decode_message(&old).unwrap()
}

#[test]
fn an_older_hosts_report_and_folders_decode_without_the_new_fields() {
    let mut expect = report();
    expect.visibility = None;
    assert_eq!(
        from_old_host(
            &reply(Answer::SpaceReport(Some(report().into()))),
            "visibility"
        ),
        reply(Answer::SpaceReport(Some(expect.into())))
    );
    let mut expect = subtree();
    expect.folder.cache = None;
    assert_eq!(
        from_old_host(&reply(Answer::SpaceSubtree(subtree())), "cache"),
        reply(Answer::SpaceSubtree(expect))
    );
}

#[test]
fn the_new_fields_survive_the_wire() {
    for message in [
        reply(Answer::SpaceReport(Some(report().into()))),
        reply(Answer::SpaceSubtree(subtree())),
    ] {
        assert_eq!(
            decode_message(&encode_message(&message).unwrap()).unwrap(),
            message
        );
    }
}

/// An app from before D-170 reads a new host's report: unknown fields are ignored.
#[test]
fn an_older_app_ignores_the_new_fields() {
    #[derive(serde::Deserialize)]
    struct OldReport {
        id: u32,
        unreadable_paths: Vec<String>,
        truncated: bool,
    }
    let mut encoded = Vec::new();
    ciborium::into_writer(&report(), &mut encoded).unwrap();
    let old: OldReport = ciborium::from_reader(encoded.as_slice()).unwrap();
    assert_eq!((old.id, old.truncated), (7, false));
    assert_eq!(old.unreadable_paths, ["home/ci"]);
}
