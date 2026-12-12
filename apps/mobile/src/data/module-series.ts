/** The series a phone module chart draws: the live ring or stored history, as the desktop picks. */
import type { HostId } from "@core/generated/types";
import type {
  HistoryRange,
  ModuleRead,
  PlotWidth,
  useModuleHistory,
} from "./history";

/** Where a chart's points came from. */
export type SeriesSource = "ring" | "history";

/** Points on one grid, the shape `historyGrid` returns. `endMs` is the newest bucket's start. */
export interface SeriesGrid {
  values: Record<string, (number | null)[]>;
  endMs: number;
  bucketMs: number;
}

/**
 * The module's history read (stats, gaps, events, notices) with `grid` replaced by the
 * points to draw and `source` naming where they came from.
 */
export type ModuleSeries = Omit<ReturnType<typeof useModuleHistory>, "grid"> & {
  grid: SeriesGrid | null;
  source: SeriesSource;
};

/**
 * Module chart points for `read.gridKeys` over `range`.
 *
 * The ring when the range is rolling, no longer than `RING_SPAN_MS`, and the ring holds
 * raw rows for the keys; stored history otherwise (fixed ranges, longer windows, compact
 * demand). Ring points use `plainBucketMs(window, gridInterval, MAX_CHART_POINTS)` snapped
 * with `brushBucketMs`, the desktop's ladder; buckets wholly before the ring's first row
 * take the history head's values. History is asked for `min(MAX_CHART_POINTS,
 * HISTORY_MAX_POINTS)` points. History still loads on ring windows for stats, gaps and
 * events, and its error is not the chart's error while the ring covers the window.
 *
 * @throws Outside PhoneTransportProvider, or before a transport is chosen.
 */
export function useModuleSeries(
  _host: HostId,
  _read: ModuleRead,
  _range: HistoryRange,
  _width: PlotWidth,
  _connected: boolean
): ModuleSeries {
  throw new Error("not implemented");
}
