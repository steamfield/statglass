use super::*;
fn row(pid: i32, ip: &str) -> ListenerRow {
    ListenerRow {
        pid,
        start_time_us: 123,
        process: "node".into(),
        port: 3000,
        binding: Some(ip.into()),
        directory: None,
        checkout: None,
        branch: None,
        publication: None,
        actionable: false,
    }
}

fn sample(snapshot: u32, rows: Vec<ListenerRow>) -> ListenerSnapshot {
    ListenerSnapshot {
        snapshot,
        observed_ms: 1.,
        unreadable: 0,
        truncated: false,
        rows,
    }
}

#[test]
fn only_verified_loopback_actions() {
    let mut snap = sample(
        1,
        vec![
            row(1, "::1"),
            row(1, "127.0.0.1"),
            row(1, "0.0.0.0"),
            row(1, "192.168.1.1"),
            row(1, "bad"),
        ],
    );
    mark_actions(&mut snap);
    let allowed: Vec<_> = snap
        .rows
        .iter()
        .filter(|r| r.actionable)
        .map(|r| r.socket().unwrap().to_string())
        .collect();
    assert_eq!(allowed, ["[::1]:3000", "127.0.0.1:3000"]);
    for (unreadable, truncated, extra) in [(1, false, 1), (0, true, 1), (0, false, 2)] {
        let mut snap = sample(1, vec![row(1, "::1"), row(extra, "127.0.0.1")]);
        snap.unreadable = unreadable;
        snap.truncated = truncated;
        mark_actions(&mut snap);
        assert!(snap.rows.iter().all(|r| !r.actionable));
    }
}

#[test]
fn stale_owner_release_and_late_read() {
    let registry = Registry::default();
    let old = sample(registry.clear(), vec![row(1, "::1")]);
    let current = sample(registry.clear(), vec![row(2, "::1")]);
    registry.install(&current).unwrap();
    assert!(registry.install(&old).is_err());
    registry.release(old.snapshot);
    let r = registry.get(current.snapshot, 0).unwrap();
    assert!(r.same_owner(&row(2, "::1")));
    assert!(!r.same_owner(&ListenerRow {
        start_time_us: 124,
        ..row(2, "::1")
    }));
    registry.release(current.snapshot);
    assert!(registry.get(current.snapshot, 0).is_err());
}

#[cfg(all(target_os = "macos", not(feature = "appstore")))]
#[test]
fn reads_current_user_listener_on_demand() {
    let socket = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let endpoint = socket.local_addr().unwrap();
    let start = std::time::Instant::now();
    let snap = collect(Some(endpoint.port()), 1).unwrap();
    eprintln!(
        "listener read {:?}, unreadable {}",
        start.elapsed(),
        snap.unreadable
    );
    assert!(
        snap.rows
            .iter()
            .any(|r| r.pid == std::process::id() as i32 && r.socket() == Some(endpoint))
    );
    assert!(snap.rows.iter().all(|r| r.port == endpoint.port()));
}

#[test]
fn proxy_cannot_reuse_a_listener_action_for_a_new_container() {
    let publication = ListenerPublication {
        engine: "local".into(),
        id: "one".into(),
        name: "db".into(),
        private_port: 5432,
    };
    let original = ListenerRow {
        process: "com.docker.backend".into(),
        publication: Some(publication.clone()),
        ..row(2, "127.0.0.1")
    };
    let mut latest = original.clone();
    assert!(original.same_owner(&latest));
    latest.publication = Some(ListenerPublication {
        id: "two".into(),
        ..publication
    });
    assert!(!original.same_owner(&latest));
    latest.publication = None;
    assert!(!original.same_owner(&latest));
}
