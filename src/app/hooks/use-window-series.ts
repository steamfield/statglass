import { brushBucketMs } from "@core/brush";
import { MAX_CHART_POINTS, plainBucketMs } from "@core/chart-buckets";
import { gridIntervalMs, seriesWindow } from "@core/live-state";
import { useHostStore } from "~/stores/host-store";
import { useRingBuckets, useRingLoading } from "./use-ring";

/** Chart series on a common time grid, with their loading and error state. */
export interface WindowSeries {
  /** Per key, oldest first, `intervalMs` apart; `null` is a gap. */
  values: Record<string, (number | null)[]>;
  tEndMs: number;
  intervalMs: number;
  /** The ring is still filling this window; the values are not all there yet. */
  ringLoading: boolean;
  loading?: boolean;
  error?: boolean;
}

/**
 * Several series over the last `windowMs` of the ring for one live chart.
 * Up to `MAX_CHART_POINTS` slots it is the raw interval grid, read from the
 * typed series columns; beyond that the slots are averaged into buckets
 * aligned to wall-clock multiples, so a bucket keeps its value as the window
 * slides and the chart scrolls one bucket at a time. Buckets that can no
 * longer change are computed once, when the newest bucket moves; each tick
 * recomputes the open one and those a later sample can still fill back into
 * within its hold (`liveBucketCount`). Re-renders once per tick.
 *
 * With `brush` (D-089) the points are a width that divides 10 s or is a
 * multiple of it (3 s at 1h becomes 5 s), so a selection snapped to 10 s
 * buckets lines up with them.
 *
 * @throws {RangeError} When `windowMs` or the grid interval is not a positive finite number.
 */
export function useWindowSeries(
  keys: readonly string[],
  windowMs: number,
  { brush = false, enabled = true }: { brush?: boolean; enabled?: boolean } = {}
): WindowSeries {
  const store = useHostStore();
  const interval = gridIntervalMs(store.getState().status);
  const plainMs = plainBucketMs(windowMs, interval, MAX_CHART_POINTS);
  const bucketMs = brush ? brushBucketMs(plainMs, interval) : plainMs;
  const factor = bucketMs / interval;
  const ringLoading = useRingLoading(
    windowMs,
    factor > 1 ? bucketMs : undefined,
    enabled
  );
  const count = Math.ceil(windowMs / bucketMs);
  // Subscribes to the tick; the bucket work is skipped on the raw grid.
  const buckets = useRingBuckets(keys, bucketMs, count, {
    enabled: factor > 1 && enabled,
    subscribe: enabled,
  });
  const state = store.getState();

  if (!enabled)
    return { values: {}, tEndMs: 0, intervalMs: bucketMs, ringLoading: false };
  if (factor <= 1) {
    const values: Record<string, (number | null)[]> = {};
    for (const k of keys) values[k] = seriesWindow(state, k, windowMs).values;
    return {
      values,
      tEndMs: state.lastTsMs ?? 0,
      intervalMs: interval,
      ringLoading,
    };
  }

  if (buckets.endMs === null) {
    const values: Record<string, (number | null)[]> = {};
    for (const k of keys) values[k] = new Array(count).fill(null);
    return { values, tEndMs: 0, intervalMs: bucketMs, ringLoading };
  }
  return {
    ringLoading,
    values: buckets.values,
    tEndMs: buckets.endMs,
    intervalMs: bucketMs,
  };
}
