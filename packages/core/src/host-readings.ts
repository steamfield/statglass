/** The readings under a host card's charts, shared by the Mac's Hosts cards and the phone's host rows. */
import {
  type DisplayUnits,
  fixed,
  formatBytes,
  formatPercent,
  formatRate,
  MISSING,
} from "@core/format";
import type { HostVitals } from "@core/generated/types";

function pressure(vitals: HostVitals | null): string {
  const pressure = vitals?.memory_pressure;
  if (!pressure) return MISSING;
  if (pressure.kind === "stall")
    return `Some ${formatPercent(pressure.some_pct, { significantDigits: 3 })}`;
  return pressure.kind === "level"
    ? (["Normal", "Warn", "Critical"][pressure.level] ?? MISSING)
    : MISSING;
}

/** One reading on a host card: a label, its value and an optional second line. */
export interface HostReading {
  label: string;
  value: string;
  secondary?: string;
}

/** The units host readings format in: free disk follows `bytes`, network follows `rate`. */
export type HostReadingUnits = Pick<DisplayUnits, "bytes" | "rate">;

/**
 * A host's load, memory pressure, disk and network readings as both apps' host cards
 * show them, blank unless `live`. Formatting of Rust facts only; the low-disk decision
 * is never inferred here.
 *
 * @param units - The viewer's Units setting (the Mac's own, or the one the phone got at pairing).
 */
export function hostReadings(
  vitals: HostVitals | null,
  live: boolean,
  units: HostReadingUnits
): { diskWarning: string | null; vitals: HostReading[] } {
  const v = live ? vitals : null;
  const disk =
    v?.disk_used_bytes != null &&
    v.disk_total_bytes != null &&
    v.disk_total_bytes > 0
      ? formatPercent((v.disk_used_bytes / v.disk_total_bytes) * 100)
      : MISSING;
  return {
    diskWarning: v?.disk_low ? `Disk ${disk}` : null,
    vitals: [
      {
        label: "Load",
        value: v?.load_1m == null ? MISSING : fixed(v.load_1m, 2),
        ...(v?.cores == null ? {} : { secondary: `of ${v.cores} cores` }),
      },
      { label: "Mem pressure", value: pressure(v) },
      {
        label: "Disk",
        value: disk,
        ...(v?.disk_free_bytes == null
          ? {}
          : {
              secondary: `${formatBytes(v.disk_free_bytes, { units: units.bytes })} free`,
            }),
      },
      {
        label: "Network",
        value:
          v?.net_rx_bps == null
            ? MISSING
            : `↓ ${formatRate(v.net_rx_bps, { units: units.rate })}`,
        ...(v?.net_tx_bps == null
          ? {}
          : {
              secondary: `↑ ${formatRate(v.net_tx_bps, { units: units.rate })}`,
            }),
      },
    ],
  };
}
