/** The series a phone module chart draws: the live ring or stored history, as the desktop picks. */
import { brushBucketMs } from "@core/brush";
import {
  bucketCount,
  MAX_CHART_POINTS,
  MIRROR_MAX_BARS,
  mirrorBucketMs,
  plainBucketMs,
} from "@core/chart-buckets";
import {
  HISTORY_MAX_POINTS,
  type HostId,
  RING_SPAN_MS,
} from "@core/generated/types";
import { gridIntervalMs } from "@core/live-state";
import { useMemo } from "react";
import {
  type HistoryRange,
  type ModuleRead,
  type PlotWidth,
  useModuleHistory,
} from "./history";
import { type PhoneLive, useHostLive } from "./live";
import { useRingBuckets } from "./ring-buckets";

/** Where a chart's points came from. */
export type SeriesSource = "ring" | "history";

/** Points on one grid, the shape `historyGrid` returns. `endMs` is the newest bucket's start. */
export interface SeriesGrid {
  values: Record<string, (number | null)[]>;
  endMs: number;
  bucketMs: number;
}

/**
 * How a chart groups its points: `area` is the desktop's line and area ladder (up to
 * `MAX_CHART_POINTS`), `mirror` its mirrored bar charts (up to `MIRROR_MAX_BARS`).
 */
export type BucketLadder = "area" | "mirror";

/** Options for `useModuleSeries`. */
export interface ModuleSeriesOptions {
  /** Bucket ladder for the chart; `area` when absent. */
  buckets?: BucketLadder;
}

/**
 * A module page's series: the history read (stats, gaps, events, the stored `grid` and
 * its `displayedRange`) and what `useSeriesView` needs to pick the chart's points.
 * Nothing in it changes on a live tick.
 */
export type ModuleSeries = ReturnType<typeof useModuleHistory> & {
  host: HostId;
  read: ModuleRead;
  range: HistoryRange;
  connected: boolean;
  buckets: BucketLadder;
};

/** A failed history read, as `HistoryNotice` explains it. */
export type HistoryNoticeError = NonNullable<ModuleSeries["error"]>;

/** The points a module chart draws on this tick and where they came from. */
export interface SeriesView {
  grid: SeriesGrid | null;
  displayedRange: HistoryRange;
  source: SeriesSource;
  /** True only while history is the source and its first read is pending. */
  loading: boolean;
  /** The history read's error, only while history is the source. */
  error: HistoryNoticeError | null;
}

/** Points per series a module's history read asks for: the desktop cap, within the remote's. */
const HISTORY_POINTS: Record<BucketLadder, number> = {
  area: Math.min(MAX_CHART_POINTS, HISTORY_MAX_POINTS),
  mirror: Math.min(MIRROR_MAX_BARS, HISTORY_MAX_POINTS),
};

const selectGridInterval = (state: PhoneLive) => gridIntervalMs(state.status);
const selectFirstRowMs = (state: PhoneLive) => state.columns.firstTsMs();

/**
 * The fixed history budget once the plot has been measured, so the read still waits
 * for layout but no longer scales with the plot's width.
 */
function moduleHistoryWidth(width: PlotWidth, points: number): PlotWidth {
  const measured = typeof width === "number" ? width : (width?.columns ?? 0);
  return Number.isFinite(measured) && measured >= 1
    ? { columns: points }
    : null;
}

/**
 * The desktop's ring buckets for a ladder: the narrowest bucket that keeps the window
 * within the ladder's cap (`plainBucketMs` for areas, `mirrorBucketMs` for bars),
 * snapped to the brush widths as `live-mirror-chart.tsx` and `use-window-series.ts` do.
 *
 * @throws {RangeError} When `windowMs` or `intervalMs` is not a positive finite number.
 */
function ringGridShape(
  windowMs: number,
  intervalMs: number,
  buckets: BucketLadder
) {
  const plainMs =
    buckets === "mirror"
      ? mirrorBucketMs(windowMs, intervalMs, MIRROR_MAX_BARS)
      : plainBucketMs(windowMs, intervalMs, MAX_CHART_POINTS);
  const bucketMs = brushBucketMs(plainMs, intervalMs);
  return { bucketMs, count: bucketCount(windowMs, bucketMs) };
}

/** Whether any key has a measured bucket; compact frames leave every one empty. */
function hasRawRows(
  values: Record<string, (number | null)[]>,
  keys: readonly string[]
): boolean {
  return keys.some((key) => values[key]?.some((value) => value !== null));
}

/**
 * Ring buckets with the history grid's value at the midpoint of every bucket that
 * ends at or before the ring's first row. Buckets are `[start, start + bucketMs)`, so a
 * bucket ending on the first row holds no ring sample. Missing history stays null.
 */
function stitchHistoryHead(
  ring: SeriesGrid,
  count: number,
  history: SeriesGrid | null,
  firstRingMs: number | null
): SeriesGrid {
  if (history === null || firstRingMs === null) return ring;
  const { bucketMs, endMs } = ring;
  // Once the ring reaches back past the oldest bucket, no bucket needs history.
  const oldestStartMs = endMs - (count - 1) * bucketMs;
  if (oldestStartMs + bucketMs > firstRingMs) return ring;
  const values: SeriesGrid["values"] = {};
  for (const [key, buckets] of Object.entries(ring.values)) {
    const stored = history.values[key];
    const firstStoredMs =
      history.endMs - ((stored?.length ?? 0) - 1) * history.bucketMs;
    values[key] = buckets.map((value, index) => {
      const startMs = endMs - (buckets.length - 1 - index) * bucketMs;
      if (!stored || startMs + bucketMs > firstRingMs) return value;
      const midpoint = startMs + bucketMs / 2;
      return (
        stored[Math.floor((midpoint - firstStoredMs) / history.bucketMs)] ??
        null
      );
    });
  }
  return { values, endMs, bucketMs };
}

/**
 * The ring's grid with the history head stitched in, or null when the ring has no
 * raw rows for the keys and the chart draws history instead. Subscribes to every tick.
 */
function useRingGrid(
  host: HostId,
  keys: readonly string[],
  windowMs: number,
  buckets: BucketLadder,
  history: SeriesGrid | null,
  enabled: boolean
): SeriesGrid | null {
  // `gridIntervalMs` never returns 0, which the bucket math rejects.
  const intervalMs = useHostLive(host, selectGridInterval);
  const firstRingMs = useHostLive(host, selectFirstRowMs);
  const { bucketMs, count } = ringGridShape(windowMs, intervalMs, buckets);
  const ring = useRingBuckets(host, keys, bucketMs, count, { enabled });
  return useMemo(() => {
    if (ring.endMs === null || !hasRawRows(ring.values, keys)) return null;
    return stitchHistoryHead(
      { values: ring.values, endMs: ring.endMs, bucketMs },
      count,
      history,
      firstRingMs
    );
  }, [ring, keys, bucketMs, count, history, firstRingMs]);
}

/** The rolling window ending at the newest ring bucket, so the plot follows the ring. */
function useRingRange(
  range: HistoryRange,
  grid: SeriesGrid | null
): HistoryRange | null {
  const windowMs = range.toMs - range.fromMs;
  const edgeMs = grid === null ? null : grid.endMs + grid.bucketMs;
  return useMemo(
    () =>
      edgeMs === null
        ? null
        : { ...range, fromMs: edgeMs - windowMs, toMs: edgeMs },
    [range, edgeMs, windowMs]
  );
}

/**
 * A module page's history read for `read.selection` over `range`, at the ladder's
 * history cap within `HISTORY_MAX_POINTS` (500 points for areas, 120 for mirror bars).
 * It does not read the live ring, so a page calling it doesn't re-render per tick;
 * the chart picks its points below the page with `useSeriesView` (or `SeriesChart`).
 *
 * @throws Outside PhoneTransportProvider, or before a transport is chosen.
 */
export function useModuleSeries(
  host: HostId,
  read: ModuleRead,
  range: HistoryRange,
  width: PlotWidth,
  connected: boolean,
  { buckets = "area" }: ModuleSeriesOptions = {}
): ModuleSeries {
  const history = useModuleHistory(
    host,
    read,
    range,
    moduleHistoryWidth(width, HISTORY_POINTS[buckets]),
    connected
  );
  return { ...history, host, read, range, connected, buckets };
}

/**
 * The points a module chart draws now, as the desktop picks them.
 *
 * The ring when the range is rolling, no longer than `RING_SPAN_MS`, and the ring holds
 * raw rows for the keys; stored history otherwise (fixed ranges, longer windows, compact
 * demand). Ring points use the desktop's ladder snapped with `brushBucketMs`:
 * `plainBucketMs(window, gridInterval, MAX_CHART_POINTS)` for areas, or
 * `mirrorBucketMs(window, gridInterval, MIRROR_MAX_BARS)` for mirror bars. Buckets wholly
 * before the ring's first row take the history head's values. History's loading and
 * error belong to the chart only while history is the source.
 *
 * Subscribes to the ring, so call it in the chart's own component, not the page.
 *
 * @throws {RangeError} When `series.range` is empty or reversed.
 */
export function useSeriesView(series: ModuleSeries): SeriesView {
  const { host, read, range, connected, buckets } = series;
  const windowMs = range.toMs - range.fromMs;
  const ringEligible =
    connected &&
    range.rolling &&
    windowMs <= RING_SPAN_MS &&
    read.gridKeys.length > 0;
  const ringGrid = useRingGrid(
    host,
    read.gridKeys,
    windowMs,
    buckets,
    series.grid,
    ringEligible
  );
  const ringRange = useRingRange(range, ringGrid);
  if (ringGrid === null || ringRange === null) {
    return {
      grid: series.grid,
      displayedRange: series.displayedRange,
      source: "history",
      loading: series.isPending,
      error: series.error,
    };
  }
  return {
    grid: ringGrid,
    displayedRange: ringRange,
    source: "ring",
    loading: false,
    error: null,
  };
}
