/**
 * Decides when a lost connection is still short enough to keep a remote host's
 * readings on screen, instead of replacing them with the connection card.
 */
import type { RemoteHostRecord } from "@core/generated/types";
import { useEffect, useState } from "react";

/** How old the last reading may get before a drop counts as an outage. */
const BRIEF_DROP_MS = 30_000;

/**
 * When a reconnecting host's drop stops being brief, on this Mac's wall clock.
 * Null when the host isn't reconnecting, was never read, or has a failure that
 * names a cause: those show their connection card at once.
 */
export function briefDropEndsMs({ status }: RemoteHostRecord): number | null {
  if (status.state !== "connecting" || status.last_seen_ms === null)
    return null;
  if (status.identity_changed || status.agent_update.kind === "required")
    return null;
  // A closed stream arrives as `unreachable`, Rust's kind for "no known cause".
  const classified =
    status.failure_kind !== null && status.failure_kind !== "unreachable";
  return classified ? null : status.last_seen_ms + BRIEF_DROP_MS;
}

/**
 * True until `endsMs` passes, then re-renders the caller once. Sets no
 * per-second timer.
 *
 * @param endsMs - From `briefDropEndsMs`; null when there is no brief drop.
 */
export function useBriefDrop(endsMs: number | null): boolean {
  const [expiredMs, setExpiredMs] = useState<number | null>(null);
  useEffect(() => {
    if (endsMs === null) return;
    const timer = setTimeout(
      () => setExpiredMs(endsMs),
      Math.max(0, endsMs - Date.now())
    );
    return () => clearTimeout(timer);
  }, [endsMs]);
  return endsMs !== null && expiredMs !== endsMs && Date.now() < endsMs;
}
