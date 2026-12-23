/**
 * How old a reconnecting host's readings are: when the last one was taken, the
 * words for the connection, and the text that ages while the phone waits.
 */
import type { PhoneRemoteHostStatus } from "@core/phone-connection";
import { lastReadingText } from "@core/remote-connection";
import { useCallback, useSyncExternalStore } from "react";

/**
 * When the newest reading on screen was taken, on the phone's clock, or null
 * when the phone has none. Without a frame of its own the screen falls back to
 * when the disconnected host was last heard from.
 *
 * @param frameTs - Host time of the last frame this screen received.
 */
export function lastReadingAt(
  frameTs: number | null,
  remote: PhoneRemoteHostStatus | null | undefined
): number | null {
  const seenMs =
    remote && remote.state !== "connected" ? remote.last_seen_ms : null;
  const readingTs = frameTs ?? seenMs;
  // Frames and last_seen_ms are both in the host's clock.
  return readingTs === null ? null : readingTs - (remote?.clock_offset_ms ?? 0);
}

/** "Connecting" until a dialing host has given a reading, then "Reconnecting". */
export function reconnectingLabel(
  remote: PhoneRemoteHostStatus | null | undefined,
  lastReadingMs: number | null
): "Connecting" | "Reconnecting" {
  return remote?.state === "connecting" && lastReadingMs === null
    ? "Connecting"
    : "Reconnecting";
}

function everySecond(onTick: () => void) {
  const timer = setInterval(onTick, 1000);
  return () => clearInterval(timer);
}

const never = () => () => {};

/**
 * A connection label with the age of the last reading, "Reconnecting · last
 * reading 12 s ago", kept current. Give VoiceOver `label` alone, so it doesn't
 * hear a new text every second.
 *
 * @param lastReadingMs - From `lastReadingAt`; null leaves the label as it is.
 */
export function useLabelWithAge(
  label: string,
  lastReadingMs: number | null
): string {
  // The snapshot is the text itself, so an age in minutes re-renders once a minute.
  const age = useSyncExternalStore(
    lastReadingMs === null ? never : everySecond,
    useCallback(
      () =>
        lastReadingMs === null
          ? null
          : lastReadingText(lastReadingMs, Date.now()),
      [lastReadingMs]
    )
  );
  return age === null ? label : `${label} · ${age}`;
}
