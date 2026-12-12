//! Real sockets for SDK decoding and synthetic owner changes for race coverage.
use super::*;
use std::net::{TcpListener, TcpStream};

#[test]
fn ports_preserve_real_addresses_and_deduplicate_descriptors() {
    let pid = std::process::id() as i32;
    let owner = libproc::bsd_info(pid).unwrap();
    for host in ["127.0.0.1", "::1", "0.0.0.0", "::"] {
        let socket = TcpListener::bind((host, 0)).unwrap();
        let duplicate = socket.try_clone().unwrap();
        let addr = socket.local_addr().unwrap();
        let snapshot = read(Some(addr.port())).unwrap();
        let ours = snapshot
            .rows
            .iter()
            .filter(|r| r.pid == pid)
            .collect::<Vec<_>>();
        let [row] = ours.as_slice() else {
            panic!("unexpected rows {ours:?}");
        };
        assert_eq!(
            (
                row.port,
                row.address,
                row.start_time_us,
                row.process.as_str()
            ),
            (
                addr.port(),
                Some(addr.ip()),
                libproc::start_time_us(&owner),
                libproc::name_of(&owner).as_ref()
            )
        );
        assert_eq!(
            row.directory.as_deref(),
            std::env::current_dir().unwrap().to_str()
        );
        assert!(snapshot.rows.iter().all(|r| r.port == addr.port()));
        assert!(!snapshot.truncated);
        drop(duplicate);
    }
    assert_eq!(
        read(Some(0)).unwrap_err().kind(),
        io::ErrorKind::InvalidInput
    );
}

#[test]
fn ports_exclude_established_sockets() {
    let server = TcpListener::bind("127.0.0.1:0").unwrap();
    let client = TcpStream::connect(server.local_addr().unwrap()).unwrap();
    let snapshot = read(Some(client.local_addr().unwrap().port())).unwrap();
    assert!(
        !snapshot
            .rows
            .iter()
            .any(|r| r.pid == std::process::id() as i32)
    );
}

fn matches(exact: Option<u16>, ports: impl IntoIterator<Item = u16>) -> Matches {
    let mut bindings = Matches::default();
    for number in ports {
        bindings.insert(exact, Binding::decode(number, &[0; 792]));
    }
    bindings
}

#[test]
fn ports_filter_before_capping_and_retain_unknown_addresses() {
    let owner = libproc::bsd_info(std::process::id() as i32).unwrap();
    for (filter, expected, truncated) in [
        (None, (1..=1024).collect::<Vec<_>>(), true),
        (Some(1025), vec![1025], false),
    ] {
        let mut snapshot = Snapshot::default();
        snapshot.add(
            &owner,
            &owner,
            matches(filter, (1..=1025).rev()),
            true,
            None,
        );
        let result = snapshot.finish();
        assert_eq!((result.unreadable, result.truncated), (0, truncated));
        assert_eq!(
            result.rows.iter().map(|r| r.port).collect::<Vec<_>>(),
            expected
        );
        assert!(result.rows.iter().all(|r| r.address.is_none()));
    }
}

#[test]
fn ports_partial_reads_keep_shared_owners_and_discard_reused_pids() {
    let mut snapshot = Snapshot::default();
    let owner = libproc::bsd_info(std::process::id() as i32).unwrap();
    let mut other = owner;
    other.pbi_pid += 1;
    snapshot.add(&owner, &owner, matches(None, [80, 80]), false, None);
    snapshot.add(&other, &other, matches(None, [80]), true, None);
    let mut reused = owner;
    reused.pbi_start_tvsec += 1;
    snapshot.add(&owner, &reused, matches(None, [81]), true, None);
    let mut changed = other;
    changed.pbi_uid += 1;
    snapshot.add(&other, &changed, matches(None, [82]), true, None);
    snapshot.visible(Err(io::ErrorKind::PermissionDenied.into()));
    snapshot.visible(Ok(None));
    let result = snapshot.finish();
    assert_eq!(
        result
            .rows
            .iter()
            .map(|r| (r.pid, r.port))
            .collect::<Vec<_>>(),
        [(owner.pbi_pid as i32, 80), (other.pbi_pid as i32, 80)]
    );
    assert_eq!((result.unreadable, result.truncated), (4, false));
}

#[test]
fn ports_ignore_other_users_and_gone_processes() {
    let pid = std::process::id() as i32;
    let uid = libproc::bsd_info(pid).unwrap().pbi_uid;
    assert!(owners::inspect(pid, uid.wrapping_add(1)).unwrap().is_none());
    assert!(owners::inspect(i32::MAX, uid).unwrap().is_none());
}

#[test]
fn ports_keep_shared_families_and_interface_scopes_distinct() {
    let mut bindings = Matches::default();
    for (family, scope) in [
        (libc::AF_INET, 0u16),
        (libc::AF_INET6, 1),
        (libc::AF_INET6, 2),
        (libc::AF_INET6, 1),
    ] {
        let mut info = [0; 792];
        info[184..188].copy_from_slice(&family.to_ne_bytes());
        info[340..342].copy_from_slice(&scope.to_ne_bytes());
        bindings.insert(None, Binding::decode(3000, &info));
    }
    let owner = libproc::bsd_info(std::process::id() as i32).unwrap();
    let mut snapshot = Snapshot::default();
    snapshot.add(&owner, &owner, bindings, true, None);
    let rows = snapshot.finish().rows;
    assert_eq!(
        rows.iter().map(|r| (r.port, r.address)).collect::<Vec<_>>(),
        [
            (3000, Some("0.0.0.0".parse().unwrap())),
            (3000, Some("::".parse().unwrap())),
            (3000, Some("::".parse().unwrap())),
        ]
    );
}
