/** The scrub readout's values: figures, time, resolution, gap note, spoken text and markers. */
import { formatHistoryTime, MISSING } from "@core/format";
import type { gapBands } from "@core/history-state";
import { DAY_MS } from "@core/time-grid";
import { scrubGapNote, scrubMarkers, scrubResolution } from "./chart-scrub";
import type { ChartFigure, ChartGrid, ChartSeries } from "./chart-types";

/** The figure each series shows at `slot`, or none when nothing is scrubbed. */
export function chartFigures(
  series: readonly ChartSeries[],
  slot: number,
  count: number,
  format: (v: number) => string
): ChartFigure[] {
  if (slot < 0) return [];
  return series.map(({ key, label, step, values, readings = values }) => {
    const value = readings[slot - (count - readings.length)];
    return {
      key,
      label,
      step,
      figure: value == null ? MISSING : format(value),
      missing: value == null,
    };
  });
}

function spokenReading(
  time: string | null,
  resolution: string | null,
  figures: readonly ChartFigure[],
  gapNote: string | null
) {
  if (time === null) return undefined;
  const header = resolution ? [time, resolution] : [time];
  if (gapNote !== null) return { text: [...header, gapNote].join(", ") };
  const values = figures.map(
    ({ label, figure, missing }) =>
      `${label}: ${missing ? "No samples" : figure}`
  );
  return { text: [...header, ...values].join(", ") };
}

/** Everything the readout, the accessibility value and the markers need for one scrub position. */
export function buildChartReadout({
  selection,
  slot,
  series,
  grid,
  gapSpecs,
  count,
  span,
  yMax,
  height,
  drawSeries,
  format,
}: {
  selection: number | null;
  slot: number;
  series: readonly ChartSeries[];
  grid: ChartGrid;
  gapSpecs: ReturnType<typeof gapBands>;
  count: number;
  span: number;
  yMax: number;
  height: number;
  drawSeries: boolean;
  format: (v: number) => string;
}) {
  const time =
    selection === null ? null : formatHistoryTime(selection, span >= DAY_MS);
  const resolution = scrubResolution(grid, count);
  const values = chartFigures(series, slot, count, format);
  const gapNote =
    selection !== null && values.every(({ missing }) => missing)
      ? scrubGapNote(gapSpecs, selection, grid?.bucketMs ?? 0)
      : null;
  const reading = spokenReading(time, resolution, values, gapNote);
  const markers =
    drawSeries && slot >= 0
      ? scrubMarkers(series, slot, count, yMax, height)
      : [];
  return { time, resolution, values, gapNote, reading, markers };
}
