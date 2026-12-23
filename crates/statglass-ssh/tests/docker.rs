#![cfg(feature = "software-signer")]
//! Run through `make ssh-docker-test`, which enables `software-signer` and starts sshd.

use statglass_schema::{HostId, lock::LockExt};
use statglass_session::{
    Dialer, Endpoint, PinnedHostKey, RemoteCommand, Route, Target,
    conformance::{self, ConformanceHost},
};
use statglass_ssh::{RusshDialer, SoftwareSigner};
use std::{
    env, fmt, fs,
    sync::{Arc, Mutex},
};
use tracing::{
    Event, Metadata, Subscriber,
    field::{Field, Visit},
    span,
    subscriber::{Interest, NoSubscriber},
};

fn env(name: &str) -> String {
    env::var(format!("STATGLASS_SSH_DOCKER_{name}")).unwrap_or_else(|err| {
        panic!("STATGLASS_SSH_DOCKER_{name}: {err}. Run make ssh-docker-test")
    })
}

fn fixture() -> (Arc<RusshDialer>, ConformanceHost) {
    let key = fs::read(env("KEY")).expect("read the fixture's P-256 key");
    let signer = SoftwareSigner::from_pkcs8_der(&key).expect("decode the fixture's P-256 key");
    let host_key = env("HOST_KEY");
    let (algorithm, sha256) = host_key
        .split_once(' ')
        .expect("algorithm and SHA256 fingerprint");
    let bin = env("AGENT_BIN");
    let socket = env("SOCKET");
    let endpoint = Endpoint {
        targets: vec![Target {
            route: Route::Lan,
            host: env("HOST"),
        }],
        port: Some(env("PORT").parse().expect("sshd port")),
        user: Some(env("USER")),
        host_keys: vec![PinnedHostKey {
            algorithm: algorithm.into(),
            sha256: sha256.into(),
        }],
        command: RemoteCommand::Agent {
            bin: bin.clone(),
            system: false,
            socket: Some(socket.clone()),
        },
    };
    let stopped = Endpoint {
        command: RemoteCommand::Agent {
            bin,
            system: false,
            socket: Some(format!("{socket}.stopped")),
        },
        ..endpoint.clone()
    };
    let host_id = HostId(env("HOST_ID").parse().expect("agent's host UUID"));
    let dialer = Arc::new(RusshDialer::new(Arc::new(signer)));
    (
        dialer,
        ConformanceHost {
            endpoint,
            stopped,
            host_id,
        },
    )
}

#[tokio::test]
#[ignore = "requires the Linux agent and sshd fixture from make ssh-docker-test"]
async fn live_session() {
    let (dialer, host) = fixture();
    conformance::live_session(dialer.as_ref(), &host).await;
}

#[tokio::test]
#[ignore = "requires the Linux agent and sshd fixture from make ssh-docker-test"]
async fn agent_not_running() {
    let (dialer, host) = fixture();
    conformance::agent_not_running(dialer.as_ref(), &host).await;
}

#[tokio::test]
#[ignore = "requires the Linux agent and sshd fixture from make ssh-docker-test"]
async fn source_syncs_mirror() {
    let (dialer, host) = fixture();
    conformance::source_syncs_mirror(dialer, &host).await;
}

/// Collects the `compression` field the dialer logs once a key exchange finishes.
#[derive(Clone, Default)]
struct AgreedCompression(Arc<Mutex<Vec<String>>>);

struct CompressionField<'a>(&'a AgreedCompression);

impl Visit for CompressionField<'_> {
    fn record_debug(&mut self, field: &Field, value: &dyn fmt::Debug) {
        if field.name() == "compression" {
            self.0.0.lock_ok().push(format!("{value:?}"));
        }
    }
}

impl Subscriber for AgreedCompression {
    fn register_callsite(&self, _: &'static Metadata<'static>) -> Interest {
        Interest::sometimes()
    }
    fn enabled(&self, metadata: &Metadata<'_>) -> bool {
        metadata.target().starts_with("statglass_ssh")
    }
    fn new_span(&self, _: &span::Attributes<'_>) -> span::Id {
        span::Id::from_u64(1)
    }
    fn record(&self, _: &span::Id, _: &span::Record<'_>) {}
    fn record_follows_from(&self, _: &span::Id, _: &span::Id) {}
    fn event(&self, event: &Event<'_>) {
        event.record(&mut CompressionField(self));
    }
    fn enter(&self, _: &span::Id) {}
    fn exit(&self, _: &span::Id) {}
}

#[tokio::test]
#[ignore = "requires the Linux agent and sshd fixture from make ssh-docker-test"]
async fn openssh_agrees_to_delayed_compression() {
    let agreed = AgreedCompression::default();
    // With a single dispatcher registered, tracing caches a callsite's interest from
    // whichever thread hits it first, so a parallel test could turn it off.
    let _second_dispatch = tracing::Dispatch::new(NoSubscriber::default());
    let _subscriber = tracing::subscriber::set_default(agreed.clone());
    let (dialer, host) = fixture();
    let stream = dialer
        .dial(&host.endpoint, &host.endpoint.targets[0])
        .await
        .expect("dial the sshd fixture");
    stream.close.close().await;
    assert_eq!(*agreed.0.lock_ok(), ["ZlibOpenSSH"]);
}
