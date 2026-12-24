import { formatDuration } from "@core/format";
import { MINUTE_MS } from "@core/time-grid";
import { useNow } from "~/hooks/use-now";

/**
 * The host's uptime, refreshed every minute. It holds the clock itself so a
 * minute passing redraws this text and not the popover around it.
 *
 * @param bootTimeMs - Null while the host is unknown, which reads as no uptime.
 */
export function PopoverUptime({ bootTimeMs }: { bootTimeMs: number | null }) {
  const now = useNow(MINUTE_MS);
  return formatDuration(bootTimeMs === null ? 0 : now - bootTimeMs);
}
