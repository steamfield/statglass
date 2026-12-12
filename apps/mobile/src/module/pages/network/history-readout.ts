/** What the Network history chart reads out for the scrubbed bucket: shown text and VoiceOver value. */
import { formatHistoryTime, MISSING } from "@core/format";
import type { gapBands } from "@core/history-state";
import { NETWORK_HERO } from "@core/module-hero";
import { DAY_MS } from "@core/time-grid";
import type { SeriesGrid } from "@/data/module-series";
import { scrubGapNote, scrubResolution } from "@/module/chart-scrub";

const { upLabel, downLabel } = NETWORK_HERO.chart;

/** The scrubbed bucket's readout; `time` is null while nothing is scrubbed. */
export interface NetworkReadoutModel {
  time: string | null;
  resolution: string | null;
  upload: string;
  download: string;
  gapNote: string | null;
  accessibilityValue: { text: string } | undefined;
}

/** Where the scrub is and what the chart holds there. */
export interface NetworkReadoutInput {
  /** The scrubbed bucket's index, or -1 with nothing scrubbed. */
  slot: number;
  /** Start of the first bucket, ms. */
  firstMs: number;
  intervalMs: number;
  /** The plotted window's length, ms; a day or longer shows dates. */
  span: number;
  grid: SeriesGrid | null;
  count: number;
  up: readonly (number | null)[];
  down: readonly (number | null)[];
  gapSpecs: ReturnType<typeof gapBands>;
  /** Formats a rate in bytes per second, in the viewer's network unit. */
  format: (bytesPerSecond: number | null) => string;
}

const NOTHING_SCRUBBED: NetworkReadoutModel = {
  time: null,
  resolution: null,
  upload: MISSING,
  download: MISSING,
  gapNote: null,
  accessibilityValue: undefined,
};

/** VoiceOver reads a missing rate as "No samples" rather than a dash. */
function spokenRate(rate: string): string {
  return rate === MISSING ? "No samples" : rate;
}

/**
 * The readout for the bucket at `slot`: its time and resolution, both rates, or the
 * gap's note when neither direction has a sample there.
 */
export function networkReadout({
  slot,
  firstMs,
  intervalMs,
  span,
  grid,
  count,
  up,
  down,
  gapSpecs,
  format,
}: NetworkReadoutInput): NetworkReadoutModel {
  if (slot < 0) return NOTHING_SCRUBBED;
  const bucketStartMs = firstMs + slot * intervalMs;
  const time = formatHistoryTime(bucketStartMs, span >= DAY_MS);
  const resolution = scrubResolution(grid, count);
  const upValue = up[slot] ?? null;
  const downValue = down[slot] ?? null;
  const upload = format(upValue);
  const download = format(downValue);
  const gapNote =
    upValue === null && downValue === null
      ? scrubGapNote(gapSpecs, bucketStartMs, grid?.bucketMs ?? 0)
      : null;
  const header = resolution ? [time, resolution] : [time];
  const detail =
    gapNote !== null
      ? [gapNote]
      : [
          `${upLabel} ${spokenRate(upload)}`,
          `${downLabel} ${spokenRate(download)}`,
        ];
  return {
    time,
    resolution,
    upload,
    download,
    gapNote,
    accessibilityValue: { text: [...header, ...detail].join(", ") },
  };
}
