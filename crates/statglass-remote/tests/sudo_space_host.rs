#![allow(clippy::unwrap_used)]
//! A sudo scan of a real host over SSH (D-170): connects as an ordinary account with
//! passwordless sudo, scans `/` as root and prints the largest folders. It changes nothing
//! on the host; copy the agent there first and remove it after. Run by hand:
//!
//! ```sh
//! make agent-linux
//! STATGLASS_SUDO_ALIAS=my-host \
//! STATGLASS_SUDO_AGENT=/tmp/statglass-sudo/statglass-agent \
//! STATGLASS_SUDO_HOST_ID=$(ssh my-host head -1 .local/state/statglass-agent/host-id) \
//!   cargo test -p statglass-remote --test sudo_space_host -- --ignored --nocapture
//! ```
use std::time::Duration;

use statglass_proto::{Answer, Query};
use statglass_remote::{Endpoint, OpenSshDialer, RemoteCommand, Route, SudoSpace, Target};
use statglass_schema::HostId;
use statglass_schema::disk_space::{SUDO_REPORT_IDS, SpacePhase, SpaceSudo};

fn var(name: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| panic!("set {name}"))
}

#[tokio::test]
#[ignore = "needs a Linux host with passwordless sudo; run by hand with --ignored --nocapture"]
async fn a_sudo_scan_reads_every_folder_of_a_real_host() {
    let endpoint = Endpoint {
        targets: vec![Target {
            route: Route::Lan,
            host: var("STATGLASS_SUDO_ALIAS"),
        }],
        port: None,
        user: None,
        host_keys: Vec::new(),
        command: RemoteCommand::Agent {
            bin: var("STATGLASS_SUDO_AGENT"),
            system: false,
            socket: None,
        },
    };
    let host = HostId(var("STATGLASS_SUDO_HOST_ID").trim().parse().unwrap());
    let local = HostId(uuid::Uuid::from_u128(1));
    let space = SudoSpace::open(&OpenSshDialer::default(), &endpoint, local, host)
        .await
        .unwrap();

    let status = |answer| match answer {
        Answer::SpaceStatus(status) => Some(status),
        _ => None,
    };
    let start = Query::SpaceStart {
        volume: "/".into(),
        include: Vec::new(),
    };
    let mut now = space.ask(start, status).await.unwrap();
    while now.phase == SpacePhase::Scanning {
        tokio::time::sleep(Duration::from_millis(500)).await;
        now = space.ask(Query::SpaceStatus, status).await.unwrap();
    }
    assert_eq!(now.phase, SpacePhase::Done, "{now:?}");

    let report = space
        .ask(Query::SpaceReport, |answer| match answer {
            Answer::SpaceReport(report) => report,
            _ => None,
        })
        .await
        .unwrap();
    let seen = report.visibility.unwrap();
    println!(
        "{} read {} items in {:.1} s; other {:.1} GB; denied {}",
        seen.account,
        report.items,
        report.duration_ms / 1e3,
        report.other_bytes.unwrap_or_default() / 1e9,
        seen.denied
    );
    assert!(report.id >= SUDO_REPORT_IDS);
    assert_eq!((seen.sudo, seen.denied), (SpaceSudo::Used, 0));

    let subtree = |node| Query::SpaceSubtree {
        report: report.id,
        node,
    };
    let pick = |answer| match answer {
        Answer::SpaceSubtree(tree) => Some(tree),
        _ => None,
    };
    let root = space.ask(subtree(None), pick).await.unwrap();
    let home = root.children.iter().find(|n| n.name == "home").unwrap();
    let homes = space.ask(subtree(home.id), pick).await.unwrap();
    for (folder, nodes) in [("/", &root.children), ("/home/", &homes.children)] {
        for node in nodes.iter().take(8) {
            let gb = node.bytes / 1e9;
            println!("{folder}{}: {gb:.1} GB, cache {:?}", node.name, node.cache);
        }
    }
}
