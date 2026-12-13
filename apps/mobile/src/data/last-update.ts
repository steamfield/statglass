/** A presentation-only receipt. Host time labels the update, local time limits its life. */
import { formatClock, formatPercent } from "@core/format";
import type { HostId } from "@core/generated/types";
import { useIsFocused } from "expo-router";
import { useEffect, useLayoutEffect, useReducer, useRef } from "react";
import { useUnlocked } from "@/lock/unlocked";
import { useAppActive } from "./live";
import { usePhoneTransport } from "./transport-context";

const RETENTION_MS = 30_000;

/** Only the two dashboard figures can survive a transient interruption. */
export interface UpdateReceipt {
  receivedMs: number;
  ts: number;
  timeline: number;
  cpu: number | null;
  memoryBytes: number | null;
}

/** Resolve percentages against the same machine's installed memory. */
export function updateFigures(frame: UpdateReceipt, capacity: number) {
  const memory =
    frame.memoryBytes !== null && capacity > 0
      ? (frame.memoryBytes / capacity) * 100
      : null;
  return {
    label: `Last update ${formatClock(frame.ts)}`,
    cpu: formatPercent(frame.cpu),
    memory: formatPercent(memory),
    fraction: memory === null ? null : memory / 100,
  };
}

/**
 * A reconnect can outlive a subscription. Remember only updates observed while
 * this surface was visible and trusted. A cached frame on mount is ineligible.
 */
export function useLastUpdate(
  host: HostId,
  frame: UpdateReceipt | null,
  eligible: boolean,
  interrupted: boolean,
  timeline: number | null = frame?.timeline ?? null
) {
  const transport = usePhoneTransport();
  const focused = useIsFocused();
  const foreground = useAppActive();
  const unlocked = useUnlocked();
  const allowed = eligible && focused && foreground && unlocked;
  const seen = useRef(frame);
  const saved = useRef<{
    host: HostId;
    transport: typeof transport;
    frame: UpdateReceipt;
  } | null>(null);
  const [, expire] = useReducer((revision: number) => revision + 1, 0);
  const current = saved.current;
  const retained =
    allowed &&
    interrupted &&
    current?.host === host &&
    current.transport === transport &&
    (timeline === null || timeline === current.frame.timeline)
      ? current.frame
      : null;
  useLayoutEffect(() => {
    const previous = saved.current;
    if (
      !allowed ||
      previous?.host !== host ||
      previous.transport !== transport ||
      (timeline !== null && previous.frame.timeline !== timeline)
    ) {
      saved.current = null;
    }
    if (allowed && !interrupted && frame && seen.current !== frame) {
      saved.current =
        frame.cpu === null && frame.memoryBytes === null
          ? null
          : { host, transport, frame };
    }
    seen.current = frame;
  }, [allowed, frame, host, interrupted, transport, timeline]);
  useEffect(() => {
    if (!retained) return;
    const remaining = RETENTION_MS - (performance.now() - retained.receivedMs);
    const timer = setTimeout(
      () => {
        if (saved.current?.frame === retained) saved.current = null;
        expire();
      },
      Math.max(0, remaining)
    );
    return () => clearTimeout(timer);
  }, [retained]);
  if (!retained) return null;
  const age = performance.now() - retained.receivedMs;
  return age >= 0 && age < RETENTION_MS ? retained : null;
}
