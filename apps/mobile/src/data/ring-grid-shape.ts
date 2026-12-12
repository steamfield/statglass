/**
 * The bucket grid a ring chart draws on, shared by module charts and Overview cards.
 * Free of React so the chart benchmark (`scripts/chart-bench.ts`) runs the same code.
 */
import { brushBucketMs } from "@core/brush";
import {
  bucketCount,
  MAX_CHART_POINTS,
  mirrorBucketMs,
  plainBucketMs,
} from "@core/chart-buckets";

/** `area` is the desktop's line and area ladder, `mirror` its mirrored bar ladder. */
export type GridLadder = "area" | "mirror";

/**
 * Bucket width and count for `windowMs` on a ladder: the narrowest bucket that keeps the
 * window within `cap` points (`plainBucketMs` for areas, `mirrorBucketMs` for bars),
 * snapped to the brush widths when `brush` is set, as `live-mirror-chart.tsx` and
 * `use-window-series.ts` do.
 *
 * @throws {RangeError} When `windowMs` or `intervalMs` is not a positive finite number, or `cap` is below 1.
 */
export function ringGridShape(
  windowMs: number,
  intervalMs: number,
  ladder: GridLadder,
  cap: number = MAX_CHART_POINTS,
  brush = true
) {
  const plainMs =
    ladder === "mirror"
      ? mirrorBucketMs(windowMs, intervalMs, cap)
      : plainBucketMs(windowMs, intervalMs, cap);
  const bucketMs = brush ? brushBucketMs(plainMs, intervalMs) : plainMs;
  return { bucketMs, count: bucketCount(windowMs, bucketMs) };
}
