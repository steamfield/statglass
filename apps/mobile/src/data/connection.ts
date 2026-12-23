/**
 * What a screen says about one host's connection, from the remote status and
 * the host's live stream together.
 */
import type { HostId } from "@core/generated/types";
import {
  hostStatusSummary,
  type PhoneProblemKind,
  type PhoneRemoteHostStatus,
} from "@core/phone-connection";
import { useLayoutEffect, useState } from "react";
import { shallow } from "zustand/shallow";
import { lastReadingAt, reconnectingLabel } from "./last-reading";
import { useHostLive, useLiveFailure } from "./live";

const routeNames = { lan: "LAN", tailscale: "Tailscale" };

/** The remote status line used by both the host and module pages. */
function remoteStatusLine(remote: PhoneRemoteHostStatus | undefined) {
  return remote && remote.state !== "connected"
    ? hostStatusSummary(remote, { nowMs: Date.now() })
    : null;
}

function useStreamConnection(host: HostId, blocked: boolean) {
  // A status recovery can precede the first measurement on the new connection.
  // Only subscribe to the frame identity during an outage, never on normal ticks.
  const [barrier, setBarrier] = useState<{
    host: HostId;
    timeline: number;
    ts: number;
  } | null>(null);
  const { connection, stale, paused, idle, interrupted, waiting, heldFrameTs } =
    useHostLive(
      host,
      (s) => {
        const waiting =
          barrier?.host === host &&
          (s.receipt === null ||
            (s.receipt.timeline === barrier.timeline &&
              s.receipt.ts === barrier.ts));
        const held =
          blocked || waiting || s.stale || s.connection === "reconnecting";
        return {
          // Backfill can open the history channel before any live measurements.
          connection:
            s.connection === "live" && !s.receipt ? "connecting" : s.connection,
          stale: s.stale,
          paused: s.status?.paused,
          idle: s.status?.display_idle,
          interrupted: blocked ? s.receipt : null,
          waiting,
          heldFrameTs: held ? (s.lastFrameKey?.ts ?? null) : null,
        };
      },
      shallow
    );
  useLayoutEffect(() => {
    if (interrupted)
      setBarrier({ host, timeline: interrupted.timeline, ts: interrupted.ts });
    else if (!waiting) setBarrier(null);
  }, [host, interrupted, waiting]);
  return { connection, stale: stale || waiting, paused, idle, heldFrameTs };
}

/** What the pill and the module pages say about a host's connection. */
export interface Connection {
  state: "live" | "waiting" | "reconnecting" | "offline";
  /** Holds still while a host reconnects, so it is what VoiceOver reads. */
  label: string;
  route?: string | null;
  remoteState?: PhoneRemoteHostStatus["state"] | "status-read-failed";
  problemKind?: PhoneProblemKind | null;
  /** Set while reconnecting: when the held readings were taken, for `useLabelWithAge`. */
  lastReadingMs?: number | null;
}

/** A dropped host is being dialed again, or is about to be while its readings are held. */
function redialing(
  remote: PhoneRemoteHostStatus | undefined,
  heldFrameTs: number | null
) {
  return (
    remote?.state === "connecting" && (remote.dialing || heldFrameTs !== null)
  );
}

function reconnecting(
  remote: PhoneRemoteHostStatus | undefined,
  heldFrameTs: number | null
): Connection {
  const lastReadingMs = lastReadingAt(heldFrameTs, remote);
  return {
    state: "reconnecting",
    label: reconnectingLabel(remote, lastReadingMs),
    lastReadingMs,
  };
}

/** The connection while the remote status has something to say, or null when it is up. */
function remoteConnection(
  remote: PhoneRemoteHostStatus | undefined,
  failure: string | null,
  heldFrameTs: number | null
): Connection | null {
  const line = remoteStatusLine(remote);
  if (!line?.kind && redialing(remote, heldFrameTs))
    return reconnecting(remote, heldFrameTs);
  const label = line?.label ?? failure;
  if (!label) return null;
  return {
    state: remote?.state === "connecting" ? "reconnecting" : "offline",
    label,
    ...(remote && { remoteState: remote.state }),
    ...(line && { problemKind: line.kind }),
  };
}

/** Connection state shared by the pill and the module's current readings. */
export function useConnection(
  host: HostId,
  remote: PhoneRemoteHostStatus | undefined,
  statusError: string | null
): Connection {
  const failure = useLiveFailure(host, remote);
  const blocked = Boolean(
    statusError ?? remoteStatusLine(remote)?.label ?? failure
  );
  const { connection, stale, paused, idle, heldFrameTs } = useStreamConnection(
    host,
    blocked
  );
  if (statusError) {
    return {
      state: "offline",
      label: statusError,
      remoteState: "status-read-failed",
    };
  }
  const unavailable = remoteConnection(remote, failure, heldFrameTs);
  if (unavailable) return unavailable;
  if (paused || idle)
    return { state: "waiting", label: paused ? "Paused" : "Display asleep" };
  if (stale || connection === "reconnecting")
    return reconnecting(remote, heldFrameTs);
  if (connection !== "live") return { state: "waiting", label: "Connecting" };
  const route = remote?.route ? routeNames[remote.route] : null;
  return { state: "live", label: "Live", route };
}
