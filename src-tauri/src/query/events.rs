//! `events`: detector and alert events in a range, with the count of stored rows this
//! build cannot decode.

use super::map::Fail;
use statglass_query::{
    ErrorDetails, ErrorTag, EventDto, EventProcess, EventsAnswer, GapDto, Range, suggest::closest,
};
use statglass_schema::{Event, EventDetail, Gap, Tier};

use super::Backend;
use super::gaps::{self, Span};
use super::history::{MAX_RANGE_DAYS, available_history, check_range};
use super::hosts::resolve_enabled;
use super::map::{err_with, freshness_at, from_command, host_ref, rfc};

/// Reads events over the requested interval, including any older than the metric buckets.
///
/// Returns a query failure for an invalid request, unavailable host or failed store read.
pub(super) fn answer(
    backend: &dyn Backend,
    host: Option<&str>,
    from_ms: i64,
    to_ms: i64,
    kind: Option<&str>,
) -> Result<EventsAnswer, Fail> {
    check_range(from_ms, to_ms, MAX_RANGE_DAYS)?;
    let kind = kind.map(parse_kind).transpose()?;
    let view = resolve_enabled(backend, host)?;
    let history = available_history(backend, &view)?;
    let id = view.record.id;
    let (read, stored, tiers) = history
        .read(|reader| {
            reader.with_history_snapshot(|r| {
                Ok((
                    r.events_counted(id, from_ms, to_ms)?,
                    r.gaps(id, from_ms, to_ms)?,
                    r.tier_spans(id)?,
                ))
            })
        })
        .map_err(from_command)?;
    let retained = tiers.iter().map(|(_, span)| span.from_ms).min();
    // Only durable minute pages carry events and gaps. Recent in-memory buckets
    // and a faster ten-second stream say nothing about their arrival.
    let synced = view.remote.as_ref().and_then(|_| {
        tiers
            .iter()
            .find(|(tier, _)| *tier == Tier::M1)
            .map(|(_, span)| span.to_ms)
    });
    let now = backend.host_now(id);
    let missing = match synced {
        // All mirror holes after the durable minute are part of this tail.
        Some(start) => vec![(start, now)],
        // During the first copy the mirror can already identify missing pages.
        None if view.remote.is_some() => backend.unsynced(id, Tier::M1),
        None => Vec::new(),
    };
    let gaps = event_gaps(&stored, missing, from_ms, to_ms, now);
    Ok(EventsAnswer {
        host: host_ref(&view.record),
        freshness: freshness_at(&view, synced),
        range: Range {
            from: rfc(from_ms),
            to: rfc(to_ms),
            retained_from: retained.filter(|&start| start > from_ms).map(rfc),
        },
        gaps: Some(gaps),
        events: filtered_events(&read.events, kind),
        unreadable: u32::try_from(read.unreadable).unwrap_or(u32::MAX),
    })
}

fn filtered_events(events: &[Event], kind: Option<&str>) -> Vec<EventDto> {
    let mut matches: Vec<_> = events
        .iter()
        .filter(|e| kind.is_none_or(|k| e.detail.kind() == k))
        .collect();
    matches.sort_by_key(|e| (e.ts_ms, e.detail.kind()));
    matches.into_iter().map(event_dto).collect()
}

/// Clip known host-wide gaps. A missing sync point leaves the remote's extent
/// unknown, and an absence of events alone says nothing about recording gaps.
fn event_gaps(
    stored: &[Gap],
    missing: Vec<(i64, i64)>,
    from: i64,
    to: i64,
    now: i64,
) -> Vec<GapDto> {
    let unsynced = missing.into_iter().map(|(start, end)| Span {
        from: start,
        to: (end < now).then_some(end),
        reason: "not_synced".into(),
        module: None,
    });
    let spans = stored
        .iter()
        .filter(|gap| gap.module.is_none())
        .map(Span::from_gap)
        .chain(unsynced)
        .filter_map(|mut span| {
            span.from = span.from.max(from);
            let end = span.to.unwrap_or(now).min(to);
            if span.to.is_some() || to < now {
                span.to = Some(end);
            }
            (span.from < end).then_some(span)
        })
        .collect();
    gaps::merge(spans).iter().map(Span::dto).collect()
}

fn parse_kind(input: &str) -> Result<&'static str, Fail> {
    let kinds = EventDetail::KINDS;
    kinds
        .iter()
        .copied()
        .find(|k| k.eq_ignore_ascii_case(input.trim()))
        .ok_or_else(|| {
            err_with(
                ErrorTag::Usage,
                ErrorDetails {
                    suggestions: closest(input, kinds.iter().copied()),
                    input: Some(input.to_owned()),
                    hint: Some(format!("kinds: {}", kinds.join(", "))),
                    ..Default::default()
                },
            )
        })
}

fn event_dto(event: &Event) -> EventDto {
    // The kind's own fields, without the tag `kind` already carries.
    let mut detail = serde_json::to_value(&event.detail).unwrap_or(serde_json::Value::Null);
    if let Some(fields) = detail.as_object_mut() {
        fields.remove("kind");
    }
    EventDto {
        at: rfc(event.ts_ms),
        started: (event.start_ms != event.ts_ms).then(|| rfc(event.start_ms)),
        kind: event.detail.kind().to_owned(),
        detail,
        processes: event
            .processes
            .iter()
            .map(|name| EventProcess {
                name: name.clone(),
                pid: None,
                value: None,
                unit: None,
            })
            .collect(),
    }
}
