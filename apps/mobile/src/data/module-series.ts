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
import {
  type OverlayBuckets,
  overlayBuckets,
  useSamplesOverlay,
} from "./samples-overlay";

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
const selectNoRow = (): number | null => null;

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
/** History's value for the bucket starting at `startMs`, read at its midpoint. */
function historyAt(
  history: SeriesGrid | null,
  key: string,
  startMs: number,
  bucketMs: number
): number | null {
  const stored = history?.values[key];
  if (!history || !stored) return null;
  const firstStoredMs = history.endMs - (stored.length - 1) * history.bucketMs;
  const midpoint = startMs + bucketMs / 2;
  return (
    stored[Math.floor((midpoint - firstStoredMs) / history.bucketMs)] ?? null
  );
}

/** The ring's head: values per key for the `count` buckets ending with `lastIndex`. */
interface RingHead {
  values: Record<string, (number | null)[]>;
  /** Bucket index (`startMs / bucketMs`) of the newest head bucket, the last one ending at or before the ring's first row. */
  lastIndex: number;
}

/** What a head bucket reads: the 1 Hz overlay first, then history. */
interface HeadSources {
  overlay: OverlayBuckets | null;
  history: SeriesGrid | null;
}

/**
 * Values for the `count` buckets ending with bucket `lastIndex`, as many as a window can
 * show before the ring's first row: the overlay's average where it has a sample,
 * otherwise the history grid's value at the bucket's midpoint, otherwise null.
 */
function ringHead(
  keys: readonly string[],
  { overlay, history }: HeadSources,
  lastIndex: number,
  bucketMs: number,
  count: number
): RingHead {
  const firstIndex = lastIndex - count + 1;
  const values: RingHead["values"] = {};
  for (const key of keys) {
    const measured = overlay?.[key];
    values[key] = Array.from({ length: count }, (_, offset) => {
      const index = firstIndex + offset;
      return (
        measured?.get(index) ??
        historyAt(history, key, index * bucketMs, bucketMs)
      );
    });
  }
  return { values, lastIndex };
}

/**
 * Ring buckets with the head in place of every bucket that ends at or before the ring's
 * first row. Buckets are `[start, start + bucketMs)`, so a bucket ending on the first row
 * holds no ring sample. Only the slice of the head the window shows is copied.
 */
function spliceHead(
  ring: SeriesGrid,
  count: number,
  head: RingHead | null
): SeriesGrid {
  if (head === null) return ring;
  const oldestIndex = ring.endMs / ring.bucketMs - count + 1;
  const headBuckets = Math.min(count, head.lastIndex - oldestIndex + 1);
  if (headBuckets <= 0) return ring;
  const values: SeriesGrid["values"] = {};
  for (const [key, buckets] of Object.entries(ring.values)) {
    const stitched = head.values[key];
    values[key] = stitched
      ? stitched.slice(count - headBuckets).concat(buckets.slice(headBuckets))
      : buckets;
  }
  return { ...ring, values };
}

/**
 * The newest bucket that ends at or before the ring's first row, or null when no bucket
 * of the window does, so the head is neither built nor rebuilt as a full ring's first
 * row moves on every push.
 */
function lastHeadIndex(
  firstRingMs: number | null,
  ringEndMs: number | null,
  bucketMs: number,
  count: number
): number | null {
  if (firstRingMs === null || ringEndMs === null) return null;
  const lastIndex = Math.floor(firstRingMs / bucketMs) - 1;
  const oldestIndex = ringEndMs / bucketMs - count + 1;
  return lastIndex >= oldestIndex ? lastIndex : null;
}

/**
 * The ring's grid with its head stitched in, or null when the ring has no raw rows for
 * the keys and the chart draws history instead. Asks the host for the overlay only
 * while the ring is the source. Subscribes to every tick while enabled; the head is
 * built only when its sources or the ring's first row move.
 */
function useRingGrid(
  series: ModuleSeries,
  windowMs: number,
  enabled: boolean
): SeriesGrid | null {
  const { host, read, range, buckets, grid: history } = series;
  const keys = read.gridKeys;
  // `gridIntervalMs` never returns 0, which the bucket math rejects.
  const intervalMs = useHostLive(host, selectGridInterval);
  const firstRingMs = useHostLive(
    host,
    enabled ? selectFirstRowMs : selectNoRow
  );
  const { bucketMs, count } = ringGridShape(windowMs, intervalMs, buckets);
  const ring = useRingBuckets(host, keys, bucketMs, count, { enabled });
  const ringDraws = ring.endMs !== null && hasRawRows(ring.values, keys);
  const samples = useSamplesOverlay(host, keys, range, {
    enabled: enabled && ringDraws,
    module: read.module,
  });
  const overlay = useMemo(
    () => (samples === null ? null : overlayBuckets(samples, bucketMs)),
    [samples, bucketMs]
  );
  const lastIndex = lastHeadIndex(firstRingMs, ring.endMs, bucketMs, count);
  const head = useMemo(
    () =>
      lastIndex === null || (overlay === null && history === null)
        ? null
        : ringHead(keys, { overlay, history }, lastIndex, bucketMs, count),
    [keys, overlay, history, lastIndex, bucketMs, count]
  );
  return useMemo(() => {
    if (ring.endMs === null || !ringDraws) return null;
    return spliceHead(
      { values: ring.values, endMs: ring.endMs, bucketMs },
      count,
      head
    );
  }, [ring, ringDraws, bucketMs, count, head]);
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
 * before the ring's first row take the host's raw samples (`useSamplesOverlay`, asked
 * once per open, window, host and foreground) where it sent them, and the history
 * head's values elsewhere. History's loading and
 * error belong to the chart only while history is the source.
 *
 * Subscribes to the ring, so call it in the chart's own component, not the page.
 *
 * @throws {RangeError} When `series.range` is empty or reversed.
 */
export function useSeriesView(series: ModuleSeries): SeriesView {
  const { read, range, connected } = series;
  const windowMs = range.toMs - range.fromMs;
  const ringEligible =
    connected &&
    range.rolling &&
    windowMs <= RING_SPAN_MS &&
    read.gridKeys.length > 0;
  const ringGrid = useRingGrid(series, windowMs, ringEligible);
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
