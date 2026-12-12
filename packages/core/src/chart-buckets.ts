/**
 * Bucket widths for live and history charts, shared by the desktop and the
 * phone so a chart over the same window draws the same number of points on
 * both. Brush snapping stays in each app's composition (`@core/brush`).
 */

/**
 * At most this many points per series: two per pixel of a chart about 600 px
 * wide (plan 4.7: 15m and 1h are downsampled to 2 points per pixel).
 */
export const MAX_CHART_POINTS = 1200;

/** Bars across a mirrored chart: one per sample up to this, then wider buckets. */
export const MIRROR_MAX_BARS = 120;

/**
 * The narrowest bucket, a whole multiple of `intervalMs`, that keeps
 * `windowMs` within `cap` points. A window that fits returns `intervalMs`.
 *
 * @throws {RangeError} When `windowMs` or `intervalMs` is not a positive finite number, or `cap` is below 1.
 */
export function plainBucketMs(
  _windowMs: number,
  _intervalMs: number,
  _cap: number = MAX_CHART_POINTS
): number {
  throw new Error("not implemented");
}

/**
 * Bucket width for a mirrored bar chart over `windowMs`: one bar per sample
 * for short windows, at most `maxBars` bars otherwise.
 *
 * @throws {RangeError} When `windowMs` or `intervalMs` is not a positive finite number, or `maxBars` is below 1.
 */
export function mirrorBucketMs(
  _windowMs: number,
  _intervalMs: number,
  _maxBars: number = MIRROR_MAX_BARS
): number {
  throw new Error("not implemented");
}

/** Buckets of `bucketMs` that cover `windowMs`, at least one. */
export function bucketCount(_windowMs: number, _bucketMs: number): number {
  throw new Error("not implemented");
}
