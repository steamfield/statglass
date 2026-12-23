import {
  displayUnits,
  formatDateTime,
  formatPercent,
  MISSING,
} from "@core/format";
import type {
  HostRecord,
  HostVitals,
  RemoteHostRecord,
  RrJob,
} from "@core/generated/types";
import { type HostReadingUnits, hostReadings } from "@core/host-readings";
import { remoteConnectionView } from "@core/remote-connection";
import {
  agentVersionState,
  type HostVersionState,
  localVersionState,
  routeLabel,
} from "@core/remote-hosts";

export interface HostCardModel {
  id: string;
  name: string;
  status: string;
  mark: "live" | "idle" | "paused" | "error" | "warn";
  route: string;
  /** When the kept readings were taken, during a brief drop; null otherwise. */
  lastReadingMs: number | null;
  message: { text: string; tone: "note" | "error" } | null;
  version: HostVersionState;
  stateAction: "Retry" | "Turn on" | "Re-pair…" | null;
  isLive: boolean;
  /** Automatic retry state for a failing remote card; null for live, local or paused cards. */
  retry: { nextAttemptMs: number | null; dialing: boolean } | null;
  /** The panel that replaces the metric lanes once a remote card has no readings to show. */
  reconnect: HostCardReconnectModel | null;
  system: string;
  cpu: string;
  memory: string;
  /** Memory used as a fraction of the total, for the meter; null when unread. */
  memoryFraction: number | null;
  diskWarning: string | null;
  rr: {
    command: string | null;
    detail: string;
    startedMs: number;
    clockOffsetMs: number;
  } | null;
  vitals: { label: string; value: string; secondary?: string }[];
}

/** What a non-live remote card says about its connection in place of its readings. */
export interface HostCardReconnectModel {
  /** What is happening: "Reconnecting to Studio", "Waiting for network", … */
  headline: string;
  /** The classified one-line cause. */
  cause: string;
  /** `warning` while a failing host retries; `muted` while waiting, connecting or off. */
  tone: "warning" | "muted";
  /** `schedule` shows the countdown or the attempt in flight; `network` waits for this Mac. */
  timing: "schedule" | "network" | "none";
  /** The routes an attempt dials, e.g. "LAN (studio.local)". */
  routes: string;
  /** Secondary facts: the attempt count once retries slow down, and the last reading. */
  facts: string[];
}

/** Attempts at which the facts row starts explaining the slowing retries. */
const SLOWING_ATTEMPT = 2;

function reconnectHeadline(
  remote: RemoteHostRecord,
  status: string
): Pick<HostCardReconnectModel, "headline" | "tone" | "timing"> {
  const { config, status: s } = remote;
  if (s.waiting_for_network)
    return {
      headline: "Waiting for network",
      tone: "muted",
      timing: "network",
    };
  if (s.identity_changed || s.agent_update.kind === "required")
    return { headline: status, tone: "warning", timing: "none" };
  if (s.state === "disabled")
    return { headline: "Connection off", tone: "muted", timing: "none" };
  if (s.state === "connecting" && s.failure_kind === null)
    return {
      headline: `Connecting to ${config.name}`,
      tone: "muted",
      timing: "schedule",
    };
  return {
    headline: `Reconnecting to ${config.name}`,
    tone: "warning",
    timing: "schedule",
  };
}

function reconnectFacts(remote: RemoteHostRecord): string[] {
  const { status } = remote;
  const facts: string[] = [];
  if (status.attempt >= SLOWING_ATTEMPT)
    facts.push(`Attempt ${status.attempt} · retries slow to once a minute`);
  const lastReadingMs = status.last_seen_ms ?? status.synced_through_ms;
  if (lastReadingMs !== null)
    facts.push(`Last reading ${formatDateTime(lastReadingMs)}`);
  return facts;
}

/** The reconnect panel for a remote card with no readings to show. */
function reconnectPanel(
  remote: RemoteHostRecord,
  state: Pick<HostCardModel, "status" | "message">
): HostCardReconnectModel {
  const view = remoteConnectionView(remote);
  return {
    ...reconnectHeadline(remote, state.status),
    // The card's own message is the most specific line (identity, update, network
    // cause); the panel shows it in place of the message row.
    cause: state.message?.text ?? view.shortReason,
    routes: view.routeText,
    facts: reconnectFacts(remote),
  };
}

function percentFraction(percent: number | null | undefined): number | null {
  return percent == null ? null : percent / 100;
}

function system(host: HostRecord | undefined): string {
  return host
    ? [host.info.os_version, host.info.kernel, host.info.chip]
        .filter(Boolean)
        .join(" · ") || MISSING
    : MISSING;
}

export function isLiveHost({ status }: RemoteHostRecord): boolean {
  return (
    status.state === "connected" &&
    !status.identity_changed &&
    status.agent_update.kind !== "required"
  );
}

function connectingState(
  remote: RemoteHostRecord,
  base: Pick<
    HostCardModel,
    "status" | "mark" | "route" | "message" | "stateAction" | "isLive"
  >
) {
  const { status } = remote;
  if (status.failure_kind === null) {
    return { ...base, status: "Connecting…", mark: "idle" as const };
  }
  const route =
    status.last_seen_ms !== null
      ? `Last seen ${formatDateTime(status.last_seen_ms)}`
      : status.synced_through_ms !== null
        ? `History through ${formatDateTime(status.synced_through_ms)}`
        : "";
  const offline = status.failure_kind === "local_offline";
  return {
    ...base,
    status: offline ? "Waiting for network" : "Reconnecting…",
    mark: offline ? ("idle" as const) : ("warn" as const),
    route,
    stateAction: "Retry" as const,
    // While this Mac is offline the Hosts page notice explains it once for every card.
    message: status.waiting_for_network
      ? null
      : {
          tone: "note" as const,
          text: remoteConnectionView(remote).shortReason,
        },
  };
}

/** The automatic retry schedule, only for a card that offers Retry (a failing remote). */
function retrySchedule(
  remote: RemoteHostRecord,
  stateAction: HostCardModel["stateAction"]
): HostCardModel["retry"] {
  if (stateAction !== "Retry") return null;
  return {
    nextAttemptMs: remote.status.next_attempt_ms,
    dialing: remote.status.dialing,
  };
}

function connection(
  remote: RemoteHostRecord
): Pick<
  HostCardModel,
  "status" | "mark" | "route" | "message" | "stateAction" | "isLive"
> {
  const { status } = remote;
  const route =
    status.route === "lan"
      ? "LAN"
      : status.route === "tailscale"
        ? "Tailscale"
        : "";
  const base: Pick<
    HostCardModel,
    "status" | "mark" | "route" | "message" | "stateAction" | "isLive"
  > = {
    status: "Live",
    mark: "live",
    route,
    message: null,
    stateAction: null,
    isLive: isLiveHost(remote),
  };
  if (status.identity_changed)
    return {
      ...base,
      status: "Identity changed",
      mark: "warn",
      stateAction: "Re-pair…",
      message: {
        tone: "note",
        text: "This host now answers with a different identity.",
      },
    };
  if (status.agent_update.kind === "required")
    return {
      ...base,
      status: "Update required",
      mark: "warn",
      message: {
        tone: "note",
        text: "Update StatGlass on this host to reconnect. Mirrored history stays available here.",
      },
    };
  switch (status.state) {
    case "connected":
      return {
        ...base,
        route: routeLabel(remote),
      };
    case "connecting":
      return connectingState(remote, base);
    case "offline":
      return {
        ...base,
        status: "Offline",
        mark: "idle",
        route:
          status.last_seen_ms === null
            ? ""
            : `Last seen ${formatDateTime(status.last_seen_ms)}`,
        stateAction: "Retry",
        message: {
          tone: "note",
          text: "The host is unreachable. StatGlass retries automatically; mirrored history stays available here.",
        },
      };
    case "disabled":
      return {
        ...base,
        status: "Connection off",
        mark: "paused",
        stateAction: "Turn on",
        message: {
          tone: "note",
          text: "Automatic connections are off. History already copied stays on this Mac.",
        },
      };
    case "error":
      return {
        ...base,
        status: "Connection failed",
        mark: "error",
        stateAction: "Retry",
        message: {
          tone: "error",
          text: errorMessage(remote),
        },
      };
  }
}

/** The classified short reason when Rust named a failure kind, else the raw SSH error. */
function errorMessage(remote: RemoteHostRecord): string {
  const { status } = remote;
  if (status.failure_kind === null) {
    return status.error ?? "The SSH connection failed.";
  }
  return remoteConnectionView(remote).shortReason;
}

function rrBand(
  job: RrJob | null,
  live: boolean,
  hosts: readonly HostRecord[],
  clockOffsetMs: number
): HostCardModel["rr"] {
  if (!live || !job) return null;
  const names = job.peers.map((id) => {
    const host = hosts.find((host) => host.id === id);
    return host?.is_local ? "This Mac" : (host?.display_name ?? id);
  });
  const peers =
    names.slice(0, 2).join(", ") +
    (names.length > 2 ? ` and ${names.length - 2} more` : "");
  return {
    command: job.command,
    detail: `From ${job.client_hostname}${peers ? ` · also on ${peers}` : ""}`,
    startedMs: job.started_ms,
    clockOffsetMs,
  };
}

/** The Units defaults, for callers that show no readings (alerts, host settings). */
export const DEFAULT_READING_UNITS: HostReadingUnits = displayUnits(null);

/** A card whose host just dropped: still its readings, marked as not live. */
function briefDropState({
  status,
}: RemoteHostRecord): ReturnType<typeof connection> &
  Pick<HostCardModel, "lastReadingMs"> {
  return {
    status: "Reconnecting",
    mark: "idle",
    route: "",
    message: null,
    stateAction: null,
    isLive: false,
    lastReadingMs: status.last_seen_ms,
  };
}

/**
 * A remote host's card. `units` is the Units setting (`useUnits()`) the disk and
 * network readings format in.
 *
 * @param briefDrop - The host dropped moments ago (`useBriefDrop`): keep its readings.
 */
export function remoteHostCardModel(
  remote: RemoteHostRecord,
  units: HostReadingUnits,
  host?: HostRecord,
  hosts: readonly HostRecord[] = [],
  briefDrop = false
): HostCardModel {
  const state = briefDrop
    ? briefDropState(remote)
    : { ...connection(remote), lastReadingMs: null };
  const showsReadings = state.isLive || briefDrop;
  const { vitals } = remote.status;
  return {
    ...state,
    retry: retrySchedule(remote, state.stateAction),
    reconnect: showsReadings ? null : reconnectPanel(remote, state),
    rr: rrBand(
      remote.status.rr,
      showsReadings,
      hosts,
      remote.status.clock_offset_ms ?? 0
    ),
    id: remote.config.id,
    name: remote.config.name,
    system: system(host),
    version: agentVersionState(remote),
    cpu: formatPercent(showsReadings ? vitals.cpu_pct : null),
    memory: formatPercent(showsReadings ? vitals.memory_pct : null),
    memoryFraction: percentFraction(showsReadings ? vitals.memory_pct : null),
    ...hostReadings(vitals, showsReadings, units),
  };
}

/**
 * This Mac's card. `units` is the Units setting (`useUnits()`) the disk and network
 * readings format in.
 */
export function localHostCardModel(
  host: HostRecord,
  vitals: HostVitals | null,
  version: string,
  target: string | null,
  units: HostReadingUnits,
  job: RrJob | null = null,
  hosts: readonly HostRecord[] = []
): HostCardModel {
  return {
    id: host.id,
    name: "This Mac",
    rr: rrBand(job, true, hosts, 0),
    status: "Live",
    mark: "live",
    route: "This Mac",
    lastReadingMs: null,
    message: null,
    stateAction: null,
    isLive: true,
    retry: null,
    reconnect: null,
    system: system(host),
    version: localVersionState(version, target),
    cpu: MISSING,
    memory: formatPercent(vitals?.memory_pct),
    memoryFraction: percentFraction(vitals?.memory_pct),
    ...hostReadings(vitals, true, units),
  };
}
