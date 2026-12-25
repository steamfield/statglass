/**
 * Mock scenarios for a long, slow link: a host whose history is still being
 * copied (`remote-syncing`), a new one whose last hour is arriving
 * (`remote-first-sync`), one no window has watched yet (`remote-first-visit`), one
 * whose connection just dropped (`remote-reconnecting`), and one with every kind of
 * gap a Linux host records (`remote-gaps`).
 */
import type {
  Gap,
  HistoryPage,
  HistoryRequest,
  RemoteHostStatus,
} from "@core/generated/types";
import { HOUR_MS, MINUTE_MS } from "@core/time-grid";
import type { ScenarioName } from "./fixtures";
import type { MockRemotes } from "./remote";

const RECONNECTING_HOST_ID = "remote-reconnecting";

function seedLinuxHost(
  remotes: MockRemotes,
  name: string,
  peerScenarios: readonly ScenarioName[]
) {
  return remotes.addRemote(
    {
      id: `remote-${name}`,
      name,
      lan: null,
      tailscale: `${name}-ts`,
      enabled: true,
      mirror_budget_mb: 100,
    },
    ["linux", ...peerScenarios]
  );
}

/**
 * Adds one saved Linux host for each long-link scenario asked for. `remote-gaps` and
 * `remote-first-visit` add none with `linux`: that transport is the host's own peer.
 */
export function seedSyncHosts(
  remotes: MockRemotes,
  scenarios: readonly ScenarioName[]
) {
  if (scenarios.includes("remote-syncing")) {
    const record = seedLinuxHost(remotes, "syncing", []);
    const seen = record.status.last_seen_ms ?? 0;
    record.status = {
      ...record.status,
      sync: "catching_up",
      sync_percent: 40,
      synced_through_ms:
        seen + (record.status.clock_offset_ms ?? 0) - 10 * HOUR_MS,
    };
  }
  if (scenarios.includes("remote-first-sync")) {
    const record = seedLinuxHost(remotes, "first-sync", []);
    record.status = {
      ...record.status,
      sync: "catching_up",
      sync_percent: 0,
      synced_through_ms: null,
    };
  }
  if (scenarios.includes("remote-reconnecting")) {
    // Its frames stop, as they do when the link drops; the readings stay.
    const record = seedLinuxHost(remotes, "reconnecting", ["stale"]);
    record.status = {
      ...record.status,
      state: "connecting",
      route: null,
      sync: "idle",
      dialing: true,
      last_seen_ms: (record.status.last_seen_ms ?? 0) - 12_000,
    };
  }
  // These peers run the scenario too, as a Linux host: that is what gives the first
  // an unmeasured ring and the second its gaps.
  if (scenarios.includes("remote-first-visit") && !scenarios.includes("linux"))
    seedLinuxHost(remotes, "first-visit", ["remote-first-visit"]);
  if (scenarios.includes("remote-gaps") && !scenarios.includes("linux"))
    seedLinuxHost(remotes, "gaps", ["remote-gaps"]);
}

/** True for the host that is still dialing: a retry changes nothing. */
export function staysReconnecting(
  scenarios: readonly ScenarioName[],
  hostId: string
): boolean {
  return (
    scenarios.includes("remote-reconnecting") && hostId === RECONNECTING_HOST_ID
  );
}

/** Rows the host sends as soon as it connects, before any page. */
const RECENT_MS = 5 * MINUTE_MS;
/** One page of the newest hour arrives this often, on a link far away. */
const HEAD_PAGE_MS = 1_500;
const HEAD_PAGE_SPAN_MS = 8 * MINUTE_MS;

/** How much of the newest hour has arrived, oldest page first, `sinceMs` after the first request. */
export function arrivedHead(
  status: RemoteHostStatus | undefined,
  sinceMs: number
): number {
  if (status?.sync !== "catching_up" || status.synced_through_ms !== null)
    return HOUR_MS;
  return Math.min(
    HOUR_MS,
    Math.floor(sinceMs / HEAD_PAGE_MS) * HEAD_PAGE_SPAN_MS
  );
}

/** A Linux host's bad day: starved of memory, its agent stopped, then off. */
export function agentGaps(nowMs: number): Gap[] {
  const hours = (from: number, to: number, reason: Gap["reason"]): Gap => ({
    start_ms: nowMs - from * HOUR_MS,
    end_ms: nowMs - to * HOUR_MS,
    module: null,
    reason,
  });
  return [
    hours(16, 14, "stalled"),
    hours(10, 7.5, "app_not_running"),
    hours(4, 2.5, "source_offline"),
    {
      start_ms: nowMs - 40 * MINUTE_MS,
      end_ms: nowMs - 28 * MINUTE_MS,
      module: null,
      reason: "stalled",
    },
  ];
}

/**
 * What this Mac's copy of a remote host's page holds, and which parts of the
 * range it is missing (`unsynced`). A host that is still syncing has everything
 * up to `synced_through_ms` (nothing, when that is null) and, copied first, the
 * newest hour. A host that isn't connected has nothing after it was last seen.
 *
 * @param seenBy - Whose clock `last_seen_ms` is on. Rust stamps the desktop's
 *   records with this Mac's time and the phone's with the host's.
 * @param headMs - How much of the newest hour has arrived, counted from its start.
 */
export function mirroredPage(
  status: RemoteHostStatus | undefined,
  request: Pick<HistoryRequest, "from_ms" | "to_ms">,
  page: HistoryPage,
  nowMs: number,
  seenBy: "viewer" | "host",
  headMs = HOUR_MS
): HistoryPage {
  const missing = status
    ? missingSpans(status, nowMs, seenBy, headMs).filter(
        ([from, to]) => to > from
      )
    : [];
  if (missing.length === 0) return page;
  return {
    ...page,
    series: page.series.map((series) => ({
      ...series,
      points: series.points.filter((point) =>
        missing.every(([from, to]) => point.t < from || point.t >= to)
      ),
    })),
    unsynced: missing
      .filter(
        ([from, to]) =>
          to - from >
          (status?.sync === "catching_up" ? HOLE_MS : ORDINARY_LAG_MS)
      )
      .map(([from, to]) => ({
        from_ms: Math.max(from, request.from_ms),
        to_ms: Math.min(to, request.to_ms),
      }))
      .filter((span) => span.to_ms > span.from_ms),
  };
}

/** Rust marks no shorter wait up to now, or hole while copying (`mirror/unsynced.rs`). */
const ORDINARY_LAG_MS = 12 * MINUTE_MS;
const HOLE_MS = MINUTE_MS;

type Missing = [from: number, to: number];

function missingSpans(
  status: RemoteHostStatus,
  nowMs: number,
  seenBy: "viewer" | "host",
  headMs: number
): Missing[] {
  const offset = status.clock_offset_ms ?? 0;
  const hostNow = nowMs + offset;
  if (status.state !== "connected") {
    const seen = status.last_seen_ms ?? Number.NEGATIVE_INFINITY;
    return [[seenBy === "viewer" ? seen + offset : seen, hostNow]];
  }
  if (status.sync !== "catching_up") return [];
  if (status.synced_through_ms === null)
    return headMs === 0
      ? [[Number.NEGATIVE_INFINITY, hostNow - RECENT_MS]]
      : [
          [Number.NEGATIVE_INFINITY, hostNow - HOUR_MS],
          [hostNow - HOUR_MS + headMs, hostNow - RECENT_MS],
        ];
  if (status.sync_percent === null) return [];
  return [[status.synced_through_ms, hostNow - HOUR_MS]];
}
