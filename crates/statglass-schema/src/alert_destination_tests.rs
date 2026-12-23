use uuid::Uuid;

use super::*;

fn ntfy(server: &str, topic: &str, token: Option<&str>) -> Destination {
    Destination {
        id: Uuid::from_u128(0xde57),
        name: "Phone".into(),
        enabled: true,
        kind: DestinationKind::Ntfy {
            server: server.into(),
            topic: topic.into(),
            token: token.map(Into::into),
        },
    }
}

fn webhook(url: &str) -> Destination {
    Destination {
        id: Uuid::from_u128(0xde58),
        name: "Team chat".into(),
        enabled: true,
        kind: DestinationKind::Webhook { url: url.into() },
    }
}

#[test]
fn each_error_states_its_rule_without_the_refused_value() {
    assert_eq!(
        DestinationError::Name.to_string(),
        "destination name must be 1 to 40 characters with no leading or trailing spaces"
    );
    assert_eq!(
        DestinationError::Url.to_string(),
        "address must start with http:// or https://, name a host, and be at most 2048 characters with no spaces, quotes or backslashes, with no user name or password in it"
    );
    assert_eq!(
        DestinationError::Topic.to_string(),
        "topic must be 1 to 64 letters, digits, hyphens or underscores"
    );
    assert_eq!(
        DestinationError::Token.to_string(),
        "access token must be at most 256 characters with no spaces"
    );
}

#[test]
fn debug_output_leaves_out_the_server_topic_token_and_url() {
    let shown = format!(
        "{:?} {:?}",
        ntfy(
            "https://ntfy.private.example",
            "topic-private",
            Some("tk_private")
        ),
        webhook("https://hooks.example.com/private-path")
    );
    for private in [
        "ntfy.private",
        "topic-private",
        "tk_private",
        "private-path",
    ] {
        assert!(!shown.contains(private), "{shown}");
    }
}

#[test]
fn destinations_and_outcomes_have_the_json_shape_the_client_reads() {
    let json = serde_json::to_value(ntfy("https://ntfy.sh", "alerts", None)).unwrap();
    assert_eq!(
        json,
        serde_json::json!({
            "id": "00000000-0000-0000-0000-00000000de57",
            "name": "Phone",
            "enabled": true,
            "kind": { "type": "ntfy", "server": "https://ntfy.sh", "topic": "alerts", "token": null }
        })
    );
    let record = DeliveryRecord {
        at_ms: 1_800_000_000_000,
        outcome: DeliveryOutcome::Failed {
            reason: DeliveryFailure::Http,
            detail: "HTTP 403".into(),
        },
    };
    assert_eq!(
        serde_json::to_value(&record).unwrap(),
        serde_json::json!({
            "at_ms": 1_800_000_000_000_i64,
            "outcome": { "kind": "failed", "reason": "http", "detail": "HTTP 403" }
        })
    );
    let back: Destination = serde_json::from_value(json).unwrap();
    assert_eq!(back, ntfy("https://ntfy.sh", "alerts", None));
}

#[derive(serde::Deserialize)]
struct ValidationCase {
    label: String,
    destination: serde_json::Value,
    error: Option<String>,
}

#[test]
fn validates_the_shared_destination_cases() {
    let rows: Vec<ValidationCase> = serde_json::from_str(include_str!(
        "../../../tests/fixtures/alert-destinations.json"
    ))
    .expect("valid destination fixture");
    assert!(!rows.is_empty());
    for row in rows {
        let parsed = serde_json::from_value::<Destination>(row.destination);
        let expected = match row.error.as_deref() {
            Some("unknown_kind") => {
                let error = parsed.expect_err(&row.label);
                assert!(error.to_string().contains("unknown variant"), "{error}");
                continue;
            }
            Some("name") => Err(DestinationError::Name),
            Some("url") => Err(DestinationError::Url),
            Some("topic") => Err(DestinationError::Topic),
            Some("token") => Err(DestinationError::Token),
            None => Ok(()),
            Some(error) => panic!("unknown rule {error} in {}", row.label),
        };
        assert_eq!(
            parsed.expect(&row.label).validate(),
            expected,
            "{}",
            row.label
        );
    }
}
