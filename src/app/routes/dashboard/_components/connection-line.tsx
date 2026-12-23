/** The one-line status above a remote host's page while its readings are shown. */
import type { RemoteHostRecord } from "@core/generated/types";
import { connectionLabel } from "@core/remote-hosts";
import { LastReading } from "./last-reading";

/** Clock difference, ms, from which the line says whose clock the charts follow. */
const CLOCK_NOTE_MS = 30_000;

/**
 * The route and sync progress of a connected host, or how old the readings are
 * while a brief drop reconnects.
 */
export function ConnectionLine({
  remote,
  reconnecting,
}: {
  remote: RemoteHostRecord;
  reconnecting: boolean;
}) {
  const { config, status } = remote;
  const clockDiffers = Math.abs(status.clock_offset_ms ?? 0) >= CLOCK_NOTE_MS;
  return (
    <p className="figures m-0 border-border-subtle border-b pb-2.5 text-muted-foreground text-small">
      {/* The age stays outside the live region, so it isn't announced each second. */}
      <span role="status">
        {config.name} ·{" "}
        {reconnecting ? "Reconnecting" : connectionLabel(remote)}
        {!reconnecting &&
          clockDiffers &&
          " · chart times follow this Mac’s clock"}
      </span>
      {reconnecting && status.last_seen_ms !== null && (
        <>
          {" · "}
          <LastReading lastSeenMs={status.last_seen_ms} />
        </>
      )}
    </p>
  );
}
