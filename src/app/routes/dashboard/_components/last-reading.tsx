/** The age of a reconnecting host's readings, counted up each second. */
import { lastReadingText } from "@core/remote-connection";
import { useEffect, useState } from "react";

const TICK_MS = 1000;

/**
 * "last reading 12 s ago". Its own component so only this text re-renders each
 * second, not the line or card around it.
 *
 * @param lastSeenMs - This Mac's wall clock, as Rust stamps `last_seen_ms`.
 */
export function LastReading({ lastSeenMs }: { lastSeenMs: number }) {
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), TICK_MS);
    return () => clearInterval(timer);
  }, []);
  return <span className="figures">{lastReadingText(lastSeenMs, nowMs)}</span>;
}
