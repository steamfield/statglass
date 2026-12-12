/**
 * What the Network history chart reads out for the scrubbed bar: the module chart's
 * readout model over the upload and download series, plus the network's spoken wording.
 */
import type { gapBands } from "@core/history-state";
import { NETWORK_HERO } from "@core/module-hero";
import type { SeriesGrid } from "@/data/module-series";
import { buildChartReadout } from "@/module/chart-readout-model";
import type { ChartFigure, ChartSeries } from "@/module/chart-types";

const { upKey, downKey, upLabel, downLabel } = NETWORK_HERO.chart;

/** The scrubbed bar's readout; `time` is null while nothing is scrubbed. */
export interface NetworkReadoutModel {
  time: string | null;
  resolution: string | null;
  /** Upload then download, as `ChartReadout` draws them. */
  values: ChartFigure[];
  gapNote: string | null;
  accessibilityValue: { text: string } | undefined;
}

/** Where the scrub is and what the chart holds there. */
export interface NetworkReadoutInput {
  /** The scrubbed bar's index, or -1 with nothing scrubbed. */
  slot: number;
  /** Start of the first bar, ms. */
  firstMs: number;
  intervalMs: number;
  /** The plotted window's length, ms; a day or longer shows dates. */
  span: number;
  grid: SeriesGrid | null;
  count: number;
  up: ChartSeries["values"];
  down: ChartSeries["values"];
  gapSpecs: ReturnType<typeof gapBands>;
  /** Formats a rate in bytes per second, in the viewer's network unit. */
  format: (bytesPerSecond: number) => string;
}

/** "Upload 4.0 Mb/s": the network's VoiceOver wording, with "No samples" for a missing rate. */
function spokenFigure({ label, figure, missing }: ChartFigure): string {
  return `${label} ${missing ? "No samples" : figure}`;
}

/**
 * The readout for the bar at `slot`: its time and resolution, both rates, or the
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
  const { time, resolution, values, gapNote } = buildChartReadout({
    selection: slot < 0 ? null : firstMs + slot * intervalMs,
    slot,
    series: [
      { key: upKey, label: upLabel, step: 2, values: up },
      { key: downKey, label: downLabel, step: 1, values: down },
    ],
    grid,
    gapSpecs,
    count,
    span,
    // The mirrored bars draw no scrub markers, so marker geometry is never read.
    yMax: 0,
    height: 0,
    drawSeries: false,
    format,
  });
  if (time === null)
    return { time, resolution, values, gapNote, accessibilityValue: undefined };
  const header = resolution ? [time, resolution] : [time];
  const detail = gapNote !== null ? [gapNote] : values.map(spokenFigure);
  return {
    time,
    resolution,
    values,
    gapNote,
    accessibilityValue: { text: [...header, ...detail].join(", ") },
  };
}
