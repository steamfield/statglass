//! One sudo session, against an in-memory host: how it starts, answers, refuses and ends.
use crate::test_support::{bare_host, endpoint, eventually, fixture_hello};
use crate::{
    BoxFuture, Close, DialFailure, DialedStream, Dialer, Endpoint, HOST_ID_UNREADABLE,
    RemoteCommand, RemoteError, Result, Route, SUDO_MISSING, StderrTail, SudoSpace, Target, codec,
    connect, sudo_refusal::recognize,
};
use statglass_proto::{Answer, ErrorCode, Message, Query};
use statglass_schema::lock::LockExt;
use statglass_schema::{HostId, OsKind};
use std::sync::Mutex;
use std::time::Duration;
use tokio::io::{AsyncReadExt, DuplexStream};
use uuid::Uuid;

const LOCAL: HostId = HostId(Uuid::from_u128(9));
const HOST: HostId = HostId(Uuid::from_u128(1));

struct NothingToClose;
impl Close for NothingToClose {
    fn close(self: Box<Self>) -> BoxFuture<'static, ()> {
        Box::pin(async {})
    }
}

/// Hands out one prepared stream and notes the command it was asked to run.
struct OneStream {
    stream: Mutex<Option<DuplexStream>>,
    stderr: &'static str,
    ran: Mutex<Option<RemoteCommand>>,
}

impl OneStream {
    fn new(stderr: &'static str) -> (Self, DuplexStream) {
        let (client, host) = tokio::io::duplex(64 * 1024);
        let dialer = Self {
            stream: Mutex::new(Some(client)),
            stderr,
            ran: Mutex::default(),
        };
        (dialer, host)
    }
}

impl Dialer for OneStream {
    fn dial<'a>(
        &'a self,
        endpoint: &'a Endpoint,
        _: &'a Target,
    ) -> BoxFuture<'a, Result<DialedStream>> {
        Box::pin(async move {
            *self.ran.lock_ok() = Some(endpoint.command.clone());
            let stream = self.stream.lock_ok().take().expect("one dial");
            let (reader, writer) = tokio::io::split(stream);
            let stderr = StderrTail::default();
            stderr.push(self.stderr.as_bytes());
            Ok(DialedStream {
                reader: Box::pin(reader),
                writer: Box::pin(writer),
                stderr,
                close: Box::new(NothingToClose),
            })
        })
    }

    fn classify(&self, _: &DialFailure<'_>) -> RemoteError {
        RemoteError::Transport("ordinary classification".into())
    }
}

fn agent(system: bool) -> Endpoint {
    Endpoint {
        command: RemoteCommand::Agent {
            bin: "/home/riley/.local/bin/statglass-agent".into(),
            system,
            socket: Some("/run/user/1000/s.sock".into()),
        },
        ..endpoint(&[(Route::Lan, "prod")])
    }
}

/// Plays the host's side of the handshake, as `statglass-agent space --stdio` does.
async fn greet(host: &mut DuplexStream) {
    let mut hello = fixture_hello();
    hello.host = bare_host(1, "prod", OsKind::Linux).identity();
    codec::write(host, &Message::Hello(Box::new(hello)))
        .await
        .unwrap();
    let ack = codec::read(host).await.unwrap();
    assert!(matches!(ack, Message::HelloAck(_)), "{ack:?}");
}

async fn opened() -> (SudoSpace, DuplexStream) {
    let (dialer, mut host) = OneStream::new("");
    let endpoint = agent(false);
    let (space, ()) = tokio::time::timeout(Duration::from_secs(30), async {
        tokio::join!(
            SudoSpace::open(&dialer, &endpoint, LOCAL, HOST),
            greet(&mut host)
        )
    })
    .await
    .expect("the controller dials and answers the handshake");
    assert_eq!(
        *dialer.ran.lock_ok(),
        Some(RemoteCommand::SudoSpace {
            bin: "/home/riley/.local/bin/statglass-agent".into()
        })
    );
    (space.unwrap(), host)
}

fn path(answer: Answer) -> Option<String> {
    match answer {
        Answer::SpacePath(path) => Some(path),
        _ => None,
    }
}

/// The host's next message that isn't a ping.
async fn request(host: &mut DuplexStream) -> (u32, Query) {
    loop {
        match codec::read(host).await.unwrap() {
            Message::Request { id, query } => return (id, query),
            Message::Ping { .. } => {}
            other => panic!("expected a request, got {other:?}"),
        }
    }
}

#[tokio::test(start_paused = true)]
async fn answers_and_refusals_reach_the_caller() {
    let (space, mut host) = opened().await;
    // A host sends its status first; the session has no use for it.
    let status = statglass_proto::SourceStatus::default();
    codec::write(&mut host, &Message::SourceStatus(status))
        .await
        .unwrap();
    let (answered, ()) = tokio::join!(space.ask(Query::SpaceStatus, path), async {
        let (id, query) = request(&mut host).await;
        assert_eq!(query, Query::SpaceStatus);
        let answer = Answer::SpacePath("/home/ci".into());
        codec::write(&mut host, &Message::Reply { id, answer })
            .await
            .unwrap();
    });
    assert_eq!(answered.unwrap(), "/home/ci");

    let (refused, ()) = tokio::join!(space.ask(Query::SpaceStatus, path), async {
        let (id, _) = request(&mut host).await;
        let answer = Answer::Error {
            code: ErrorCode::Internal,
            message: "a scan is already running".into(),
        };
        codec::write(&mut host, &Message::Reply { id, answer })
            .await
            .unwrap();
    });
    assert!(matches!(
        refused,
        Err(RemoteError::Internal(text)) if text == "a scan is already running"
    ));
    assert!(space.is_open());
}

#[tokio::test(start_paused = true)]
async fn a_host_that_stops_answering_pings_ends_the_session() {
    let (space, mut host) = opened().await;
    let nonce_of = |message| match message {
        Message::Ping { nonce, t0_ms } => (nonce, t0_ms),
        other => panic!("expected a ping, got {other:?}"),
    };
    // Answered pings keep it open well past the silence limit.
    for _ in 0..10 {
        let ping = tokio::time::timeout(Duration::from_secs(16), codec::read(&mut host))
            .await
            .expect("a ping every 15 seconds")
            .unwrap();
        let (nonce, t0_ms) = nonce_of(ping);
        let pong = Message::Pong {
            nonce,
            t0_ms,
            t_remote_ms: t0_ms,
        };
        codec::write(&mut host, &pong).await.unwrap();
    }
    assert!(space.is_open());
    // The host's side stays open and says nothing, as on a link that died.
    eventually("the session to end", Duration::from_secs(60), || {
        !space.is_open()
    })
    .await;
    assert!(matches!(
        space.ask(Query::SpaceStatus, path).await,
        Err(RemoteError::Transport(_))
    ));
}

#[tokio::test(start_paused = true)]
async fn dropping_the_session_closes_the_stream() {
    let (space, mut host) = opened().await;
    drop(space);
    let mut rest = Vec::new();
    tokio::time::timeout(Duration::from_secs(5), host.read_to_end(&mut rest))
        .await
        .expect("the host sees its input close")
        .unwrap();
}

#[tokio::test(start_paused = true)]
async fn closing_the_session_fails_the_query_waiting_on_it() {
    let (space, mut host) = opened().await;
    let (answered, ()) = tokio::join!(space.ask(Query::SpaceStatus, path), async {
        request(&mut host).await;
        space.close();
        let mut rest = Vec::new();
        tokio::time::timeout(Duration::from_secs(5), host.read_to_end(&mut rest))
            .await
            .expect("the host sees its input close")
            .unwrap();
    });
    assert!(matches!(answered, Err(RemoteError::Transport(_))));
    assert!(!space.is_open());
}

#[tokio::test(start_paused = true)]
async fn a_stream_that_ends_fails_the_query_waiting_on_it() {
    let (space, mut host) = opened().await;
    let (answered, ()) = tokio::join!(space.ask(Query::SpaceStatus, path), async {
        request(&mut host).await;
        drop(host);
    });
    assert!(matches!(answered, Err(RemoteError::Transport(_))));
    eventually("the session to end", Duration::from_secs(5), || {
        !space.is_open()
    })
    .await;
}

#[tokio::test(start_paused = true)]
async fn only_an_ordinary_accounts_agent_can_be_run_through_sudo() {
    let mac = endpoint(&[(Route::Lan, "studio")]);
    for endpoint in [agent(true), mac] {
        let (dialer, _host) = OneStream::new("");
        let refused = SudoSpace::open(&dialer, &endpoint, LOCAL, HOST).await;
        assert!(matches!(refused.err(), Some(RemoteError::Unsupported(_))));
        assert_eq!(*dialer.ran.lock_ok(), None, "nothing was dialed");
    }
}

#[tokio::test(start_paused = true)]
async fn sudos_words_are_read_only_when_sudo_was_asked_for() {
    let stderr = "Welcome to prod\nsudo: a password is required\n";
    let (dialer, host) = OneStream::new(stderr);
    drop(host);
    let refused = SudoSpace::open(&dialer, &agent(false), LOCAL, HOST).await;
    let error = refused.err().expect("sudo refused");
    assert!(matches!(&error, RemoteError::Refused(_)), "{error:?}");
    assert!(!error.retryable());

    let (dialer, host) = OneStream::new(stderr);
    drop(host);
    let failed = connect(&dialer, &agent(false), LOCAL, Some(HOST)).await;
    assert!(matches!(
        failed.err(),
        Some(RemoteError::Transport(text)) if text == "ordinary classification"
    ));
}

#[test]
fn each_refusal_says_what_to_do_about_it() {
    let password =
        "sudo on prod asks for a password. A sudo scan needs passwordless sudo for this login.";
    let cases = [
        ("sudo: a password is required", password),
        // sudo-rs, Ubuntu's default since 25.10.
        ("sudo: interactive authentication is required", password),
        (
            "sudo: I'm sorry riley. I'm afraid I can't do that",
            "sudo on prod refused: I'm sorry riley. I'm afraid I can't do that",
        ),
        (
            "Sorry, user riley is not allowed to execute '/x space' as root on prod.",
            "sudo on prod refused: Sorry, user riley is not allowed to execute '/x space' as root on prod.",
        ),
        (
            "riley is not in the sudoers file.\nThis incident has been reported to the administrator.",
            "sudo on prod refused: riley is not in the sudoers file.",
        ),
        (
            "motd\r\nsudo: unable to resolve host prod: Name or service not known\r\nsudo: a password is required\r\n",
            password,
        ),
        (SUDO_MISSING, "sudo isn't installed on prod."),
        // Not an SSH login failure, whose text also says "Permission denied".
        (
            "statglass-agent: cannot start sudo: Permission denied (os error 13)",
            "The agent on prod couldn't start sudo: Permission denied (os error 13)",
        ),
    ];
    for (stderr, expected) in cases {
        match recognize("prod", stderr) {
            Some(RemoteError::Refused(text)) => assert_eq!(text, expected),
            other => panic!("{stderr}: {other:?}"),
        }
    }
    let id = format!("{HOST_ID_UNREADABLE}: /x/host-id doesn't exist");
    assert!(matches!(
        recognize("prod", &id),
        Some(RemoteError::Refused(text))
            if text == "The agent on prod couldn't read its host id: /x/host-id doesn't exist"
    ));
    for unrelated in [
        "",
        "Welcome to prod",
        "sudo: unable to resolve host prod: Name or service not known",
        "sh: 1: /home/riley/.local/bin/statglass-agent: not found",
    ] {
        assert!(recognize("prod", unrelated).is_none(), "{unrelated}");
    }
}

#[test]
fn the_command_is_quoted_runs_at_low_priority_and_is_never_saved() {
    let command = RemoteCommand::SudoSpace {
        bin: "/home/my user/statglass-agent".into(),
    };
    assert_eq!(
        command.serve_command().unwrap(),
        r#"exec /bin/sh -c 'exec nice -n 10 "/home/my user/statglass-agent" space --stdio --sudo'"#
    );
    let unquotable = RemoteCommand::SudoSpace { bin: "/a'b".into() };
    assert!(matches!(
        unquotable.serve_command(),
        Err(RemoteError::Protocol(_))
    ));
    assert!(serde_json::to_string(&command).is_err());
}
