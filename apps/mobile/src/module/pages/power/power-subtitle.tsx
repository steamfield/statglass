/**
 * The Power page's subtitle: power source, system draw and battery time. It reads
 * the two per-tick values itself so a tick re-renders this line, not the page.
 */
import { formatHoursMinutes, formatWatts } from "@core/format";
import type { HostId, PowerSource } from "@core/generated/types";
import { held } from "@core/live-selectors";
import { MINUTE_MS } from "@core/time-grid";
import { useHostLive } from "@/data/live";

function subtitleText(
  source: PowerSource,
  watts: number | null,
  remaining: number | null
) {
  const label =
    source === "battery"
      ? "On battery"
      : source === "unknown"
        ? "Power source unknown"
        : "On power adapter";
  const time =
    source === "battery" && remaining !== null
      ? ` · ${formatHoursMinutes(remaining * MINUTE_MS)} remaining`
      : "";
  return `${label} · ${formatWatts(watts)} system draw${time}`;
}

/** The live subtitle text for `source`; rendered inside the frame's caption. */
export function PowerSubtitle({
  host,
  source,
}: {
  host: HostId;
  source: PowerSource;
}) {
  const system = useHostLive(host, (s) => held(s, "power.system"));
  const remaining = useHostLive(host, (s) => held(s, "battery.time_remaining"));
  return subtitleText(source, system, remaining);
}
