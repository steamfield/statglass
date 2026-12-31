//! Internal types to the CLI contract's DTOs and errors, in one place.

use std::cmp::Ordering;
use std::collections::BTreeMap;
use std::sync::LazyLock;

use statglass_query::{
    ErrorDetails, ErrorTag, Freshness, HostKind, HostRef, HostState, MetricDto, QueryError,
    SyncState, time::rfc3339_local,
};
use statglass_remote::{RemoteError, SyncWatermark};
use statglass_schema::{CATALOG, Catalog, HostRecord, OsKind};

use super::HostView;
use crate::error::CommandError;
use crate::remote::{RemoteState, RemoteSync};

/// The built-in catalog, indexed once.
pub(super) static CATALOG_INDEX: LazyLock<Catalog> = LazyLock::new(Catalog::builtin);

/// Every catalog entry as its DTO, by metric id.
static METRICS: LazyLock<BTreeMap<&'static str, MetricDto>> = LazyLock::new(|| {
    CATALOG
        .iter()
        .map(|def| (def.id.as_str(), MetricDto::from_def(def)))
        .collect()
});

/// The catalog DTOs, sorted by id.
pub(super) fn metrics() -> impl Iterator<Item = &'static MetricDto> {
    METRICS.values()
}

pub(super) fn metric(id: &str) -> Option<&'static MetricDto> {
    METRICS.get(id)
}

/// A metric's unit text; `unknown` for a metric this build does not know.
pub(super) fn unit_of(id: &str) -> String {
    metric(id).map_or_else(|| "unknown".to_owned(), |m| m.unit.clone())
}

pub(super) fn rfc(ms: i64) -> String {
    rfc3339_local(ms)
}

/// A handler's error answer, boxed: `QueryError` carries every optional detail field.
pub(super) type Fail = Box<QueryError>;

pub(super) fn err(tag: ErrorTag) -> Fail {
    Box::new(QueryError::new(tag))
}

pub(super) fn err_with(tag: ErrorTag, details: ErrorDetails) -> Fail {
    Box::new(QueryError::new(tag).with_details(details))
}

pub(super) fn hint(tag: ErrorTag, hint: impl Into<String>) -> Fail {
    err_with(
        tag,
        ErrorDetails {
            hint: Some(hint.into()),
            ..Default::default()
        },
    )
}

pub(super) fn bad_range(max_range_days: Option<u32>, why: &str) -> Fail {
    err_with(
        ErrorTag::BadRange,
        ErrorDetails {
            max_range_days,
            hint: Some(why.to_owned()),
            ..Default::default()
        },
    )
}

/// A failure from the internals the Tauri commands share.
pub(super) fn from_command(e: CommandError) -> Fail {
    match e {
        CommandError::HistoryUnavailable { .. } => err(ErrorTag::HistoryUnavailable),
        CommandError::StoreBusy { .. } | CommandError::RemoteBusy { .. } => err(ErrorTag::Busy),
        CommandError::RemoteUnsupported { .. } | CommandError::RemoteIncompatible { .. } => {
            err(ErrorTag::PeerTooOld)
        }
        CommandError::InvalidArgument { message } => hint(ErrorTag::Usage, message),
        CommandError::UnknownHost { host } => err_with(
            ErrorTag::UnknownHost,
            ErrorDetails {
                host: Some(host.to_string()),
                ..Default::default()
            },
        ),
        other => hint(ErrorTag::Defect, other.to_string()),
    }
}

/// A failure asking a remote host. `host` is its display name.
pub(super) fn from_remote(e: &RemoteError, host: &str, last_seen: Option<String>) -> Fail {
    let tag = match e {
        RemoteError::Unsupported(_)
        | RemoteError::Incompatible(_)
        | RemoteError::IncompatiblePeer { .. } => ErrorTag::PeerTooOld,
        RemoteError::Busy(_) => ErrorTag::Busy,
        RemoteError::HistoryUnavailable(_) => ErrorTag::HistoryUnavailable,
        RemoteError::InvalidArgument(_) => ErrorTag::Usage,
        RemoteError::Pairing(_)
        | RemoteError::Internal(_)
        | RemoteError::PhoneKeyUnavailable(_)
        | RemoteError::SignerInternal(_) => ErrorTag::Defect,
        RemoteError::Transport(_)
        | RemoteError::Timeout(_)
        | RemoteError::Unreachable { .. }
        | RemoteError::Routes(_)
        | RemoteError::Io(_)
        | RemoteError::AgentNotRunning(_)
        | RemoteError::AppNotRunning(_)
        | RemoteError::MonitoringOff(_)
        | RemoteError::TailscaleSsh(_)
        | RemoteError::Authentication(_)
        | RemoteError::HostKey(_)
        | RemoteError::Identity(_)
        | RemoteError::IdentityMismatch { .. } => ErrorTag::HostOffline,
        RemoteError::Codec(_)
        | RemoteError::Protocol(_)
        | RemoteError::Refused(_)
        | RemoteError::Stale(_) => ErrorTag::Defect,
    };
    let offline = tag == ErrorTag::HostOffline;
    err_with(
        tag,
        ErrorDetails {
            host: Some(host.to_owned()),
            last_seen: last_seen.filter(|_| offline),
            hint: Some(e.to_string()),
            ..Default::default()
        },
    )
}

pub(super) fn host_ref(record: &HostRecord) -> HostRef {
    HostRef {
        id: record.id.to_string(),
        name: record.display_name.clone(),
    }
}

pub(super) fn host_kind(record: &HostRecord) -> HostKind {
    match (record.is_local, record.info.os) {
        (true, _) => HostKind::ThisMac,
        (false, OsKind::MacOs) => HostKind::Mac,
        (false, OsKind::Linux) => HostKind::Linux,
        (false, OsKind::Unknown) => HostKind::Unknown,
    }
}

pub(super) fn host_state(view: &HostView) -> HostState {
    let Some(remote) = &view.remote else {
        return HostState::Local;
    };
    if !remote.enabled {
        return HostState::Disabled;
    }
    match remote.status.state {
        RemoteState::Connecting => HostState::Connecting,
        RemoteState::Connected => HostState::Connected,
        RemoteState::Offline => HostState::Offline,
        RemoteState::Disabled => HostState::Disabled,
        RemoteState::Error => HostState::Error,
    }
}

pub(super) fn sync_state(sync: &RemoteSync) -> SyncState {
    match sync {
        RemoteSync::Idle => SyncState::Idle,
        RemoteSync::CatchingUp => SyncState::CatchingUp,
        RemoteSync::Current => SyncState::Current,
        RemoteSync::Unavailable => SyncState::Unavailable,
    }
}

/// Whether the host's live frame is current: this Mac, or a remote host that is enabled
/// and connected.
pub(super) fn is_live(view: &HostView) -> bool {
    view.remote
        .as_ref()
        .is_none_or(|r| r.enabled && matches!(r.status.state, RemoteState::Connected))
}

/// Whether a remote host's mirror is as current as the session can make it: connected
/// and caught up, so the in-memory recent rows cover what the store has not committed.
pub(super) fn is_current(view: &HostView) -> bool {
    view.remote.as_ref().is_none_or(|r| {
        r.enabled
            && matches!(r.status.state, RemoteState::Connected)
            && matches!(r.status.sync, RemoteSync::Current)
    })
}

#[expect(
    clippy::cast_possible_truncation,
    reason = "a status time is a ms epoch below 2^53, carried as f64 for the webview"
)]
pub(super) fn last_seen_ms(view: &HostView) -> Option<i64> {
    let ms = view.remote.as_ref()?.status.last_seen_ms?;
    ms.is_finite().then_some(ms as i64)
}

/// `freshness` for a remote host; `None` for this Mac.
pub(super) fn freshness(view: &HostView, watermark: Option<&SyncWatermark>) -> Option<Freshness> {
    freshness_at(view, watermark.and_then(SyncWatermark::synced_through))
}

/// Describes a remote answer whose sync point can differ from the host's newest tier.
pub(super) fn freshness_at(view: &HostView, through_ms: Option<i64>) -> Option<Freshness> {
    view.remote.as_ref()?;
    Some(Freshness {
        state: host_state(view),
        last_seen: last_seen_ms(view).map(rfc),
        synced_through: through_ms.map(rfc),
    })
}

/// Text order with runs of digits compared as numbers: `core=2` before `core=10`.
pub(super) fn natural_cmp(a: &str, b: &str) -> Ordering {
    let (mut a, mut b) = (a, b);
    loop {
        let (Some(ca), Some(cb)) = (a.chars().next(), b.chars().next()) else {
            return a.len().cmp(&b.len());
        };
        if ca.is_ascii_digit() && cb.is_ascii_digit() {
            let da = a.len() - a.trim_start_matches(|c: char| c.is_ascii_digit()).len();
            let db = b.len() - b.trim_start_matches(|c: char| c.is_ascii_digit()).len();
            let (na, ra) = a.split_at(da);
            let (nb, rb) = b.split_at(db);
            let (ta, tb) = (na.trim_start_matches('0'), nb.trim_start_matches('0'));
            let ord = ta
                .len()
                .cmp(&tb.len())
                .then_with(|| ta.cmp(tb))
                .then(da.cmp(&db));
            if ord != Ordering::Equal {
                return ord;
            }
            (a, b) = (ra, rb);
        } else {
            if ca != cb {
                return ca.cmp(&cb);
            }
            (a, b) = (&a[ca.len_utf8()..], &b[cb.len_utf8()..]);
        }
    }
}
