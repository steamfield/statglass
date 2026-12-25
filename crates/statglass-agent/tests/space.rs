#![allow(clippy::too_many_lines)] // Integration scenarios keep setup and assertions together.
#![allow(clippy::unwrap_used)]
//! `space --stdio` from the built binary: a session that answers disk space queries and
//! nothing else, started directly or through a stand-in for sudo (D-170).
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use statglass_proto::{Answer, ErrorCode, Hello, Message, Offer, Query};
use statglass_remote::{HOST_ID_UNREADABLE, SUDO_MISSING, SUDO_NOT_STARTED};
use statglass_schema::disk_space::SUDO_REPORT_IDS;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::process::{Child, ChildStdin, ChildStdout, Command};

const AGENT: &str = env!("CARGO_BIN_EXE_statglass-agent");
const HOST: &str = "5ea6e7f4-2f3c-4a06-9f0e-0d0c1fb0a7c1";
const WITHIN: Duration = Duration::from_secs(20);

/// A home folder for the agent, and a PATH holding only what the test puts there.
struct Home(tempfile::TempDir);

impl Home {
    fn new(host_id: Option<&str>) -> Self {
        let dir = tempfile::tempdir().unwrap();
        let state = dir.path().join("state/statglass-agent");
        std::fs::create_dir_all(&state).unwrap();
        std::fs::create_dir(dir.path().join("bin")).unwrap();
        if let Some(id) = host_id {
            std::fs::write(state.join("host-id"), id).unwrap();
        }
        Self(dir)
    }

    fn arguments(&self) -> PathBuf {
        self.0.path().join("sudo-arguments")
    }

    /// A `sudo` that notes how it was called and runs the command as this user.
    fn with_sudo(self) -> Self {
        let script = format!(
            "#!/bin/sh\nprintf '%s\\n' \"LC_ALL=$LC_ALL\" \"$@\" > '{}'\n\
             while [ \"$1\" != -- ]; do shift; done\nshift\nexec \"$@\"\n",
            self.arguments().display()
        );
        let path = self.0.path().join("bin/sudo");
        std::fs::write(&path, script).unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
        self
    }

    fn command(&self, args: &[&str]) -> Command {
        let mut command = Command::new(AGENT);
        command
            .args(["space", "--stdio"])
            .args(args)
            .env("HOME", self.0.path())
            .env("XDG_STATE_HOME", self.0.path().join("state"))
            .env("PATH", self.0.path().join("bin"))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        command
    }

    /// Every file under the home, to show that a run left nothing behind.
    fn files(&self) -> Vec<PathBuf> {
        fn visit(dir: &Path, out: &mut Vec<PathBuf>) {
            for entry in std::fs::read_dir(dir).unwrap() {
                let path = entry.unwrap().path();
                if path.is_dir() {
                    visit(&path, out);
                } else {
                    out.push(path);
                }
            }
        }
        let mut files = Vec::new();
        visit(self.0.path(), &mut files);
        files.sort();
        files
    }
}

/// A controller past the handshake.
struct Session {
    child: Child,
    input: ChildStdin,
    output: ChildStdout,
    hello: Hello,
}

impl Session {
    async fn open(mut command: Command) -> Self {
        let mut child = command.spawn().unwrap();
        let mut input = child.stdin.take().unwrap();
        let mut output = child.stdout.take().unwrap();
        let Message::Hello(hello) = read(&mut output).await else {
            panic!("expected Hello")
        };
        let ack = statglass_proto::negotiate(
            &Offer::local(statglass_proto::local_features()),
            &Offer::from(&*hello),
        )
        .unwrap()
        .ack();
        write(&mut input, &Message::HelloAck(ack)).await;
        Self {
            child,
            input,
            output,
            hello: *hello,
        }
    }

    async fn ask(&mut self, query: Query) -> Answer {
        write(&mut self.input, &Message::Request { id: 7, query }).await;
        loop {
            if let Message::Reply { id, answer } = read(&mut self.output).await {
                assert_eq!(id, 7);
                return answer;
            }
        }
    }
}

async fn write(input: &mut ChildStdin, message: &Message) {
    input
        .write_all(&statglass_proto::encode_frame(message).unwrap())
        .await
        .unwrap();
    input.flush().await.unwrap();
}

async fn read(output: &mut ChildStdout) -> Message {
    tokio::time::timeout(WITHIN, async {
        let mut body = vec![0; output.read_u32().await.unwrap() as usize];
        output.read_exact(&mut body).await.unwrap();
        statglass_proto::decode_message(&body).unwrap()
    })
    .await
    .expect("the agent must make protocol progress")
}

#[tokio::test]
async fn a_session_through_sudo_serves_the_saved_host() {
    let home = Home::new(Some(&format!("{HOST}\nmachine=abc\n"))).with_sudo();
    let mut session = Session::open(home.command(&["--sudo"])).await;
    assert_eq!(session.hello.host.id.to_string(), HOST);

    let called = std::fs::read_to_string(home.arguments()).unwrap();
    let mut called: Vec<&str> = called.lines().collect();
    let program = called.remove(3);
    assert_eq!(
        std::fs::canonicalize(program).unwrap(),
        std::fs::canonicalize(AGENT).unwrap()
    );
    assert_eq!(
        called,
        [
            "LC_ALL=C",
            "-n",
            "--",
            "space",
            "--stdio",
            "--host-id",
            HOST
        ]
    );
    let Answer::SpaceVolumes(volumes) = session.ask(Query::SpaceVolumes).await else {
        panic!("expected volumes")
    };
    assert!(volumes.iter().any(|v| v.mount == "/"), "{volumes:?}");
}

#[tokio::test]
async fn why_sudo_never_started_is_one_line_on_stderr() {
    let missing = format!("{HOST_ID_UNREADABLE}: ");
    let cases = [
        (Some(HOST), SUDO_MISSING),
        (None, missing.as_str()),
        (Some("not an id\n"), missing.as_str()),
        (Some(""), missing.as_str()),
    ];
    for (host_id, marker) in cases {
        let home = Home::new(host_id);
        let before = home.files();
        let output = tokio::time::timeout(WITHIN, home.command(&["--sudo"]).output())
            .await
            .expect("it must not wait for input")
            .unwrap();
        let stderr = String::from_utf8(output.stderr).unwrap();
        assert!(!output.status.success(), "{host_id:?}");
        assert!(output.stdout.is_empty(), "stdout carries only the protocol");
        assert!(
            stderr.lines().any(|line| line.starts_with(marker)),
            "{host_id:?}: {stderr}"
        );
        assert_eq!(home.files(), before, "it reads the id and never writes one");
    }
}

#[tokio::test]
async fn a_sudo_this_account_may_not_run_is_said_on_stderr() {
    let home = Home::new(Some(HOST)).with_sudo();
    let sudo = home.0.path().join("bin/sudo");
    std::fs::set_permissions(&sudo, std::fs::Permissions::from_mode(0o644)).unwrap();
    let output = home.command(&["--sudo"]).output().await.unwrap();
    let stderr = String::from_utf8(output.stderr).unwrap();
    assert!(!output.status.success());
    assert!(
        stderr.starts_with(&format!("{SUDO_NOT_STARTED}: ")),
        "{stderr}"
    );
}

#[tokio::test]
async fn a_space_session_refuses_every_other_query_and_ends_with_its_input() {
    let home = Home::new(None);
    let before = home.files();
    let mut session = Session::open(home.command(&["--host-id", HOST])).await;
    assert_eq!(session.hello.host.id.to_string(), HOST);
    for query in [
        Query::AlertRules,
        Query::SetAlertRules {
            base_revision: 0,
            rules: Vec::new(),
            keep: Vec::new(),
        },
        Query::NetworkAddresses,
        Query::UsageByApp {
            from_ms: 0,
            to_ms: 1,
            by: statglass_schema::usage::UsageKey::Cpu,
            limit: 1,
        },
    ] {
        let answer = session.ask(query.clone()).await;
        assert!(
            matches!(
                &answer,
                Answer::Error {
                    code: ErrorCode::Unsupported,
                    ..
                }
            ),
            "{query:?}: {answer:?}"
        );
    }
    write(&mut session.input, &Message::Ping { nonce: 5, t0_ms: 9 }).await;
    loop {
        if let Message::Pong { nonce, t0_ms, .. } = read(&mut session.output).await {
            assert_eq!((nonce, t0_ms), (5, 9));
            break;
        }
    }
    let start = Query::SpaceStart {
        volume: "/".into(),
        include: Vec::new(),
    };
    let Answer::SpaceStatus(status) = session.ask(start).await else {
        panic!("expected a status")
    };
    // The controller sends a report's calls here only when its id is in this range.
    assert!(status.report_id >= Some(SUDO_REPORT_IDS), "{status:?}");
    drop(session.input);
    tokio::time::timeout(WITHIN, session.child.wait())
        .await
        .expect("the process exits when its controller goes away")
        .unwrap();
    assert_eq!(home.files(), before, "a space session writes no files");
}
