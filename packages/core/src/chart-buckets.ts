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

function requireDuration(name: string, ms: number): void {
  if (!Number.isFinite(ms) || ms <= 0) {
    throw new RangeError(`${name} must be a positive finite number`);
  }
}

/**
 * The narrowest bucket, a whole multiple of `intervalMs`, that keeps
 * `windowMs` within `cap` points. A window that fits returns `intervalMs`.
 *
 * @throws {RangeError} When `windowMs` or `intervalMs` is not a positive finite number, or `cap` is below 1.
 */
export function plainBucketMs(
  windowMs: number,
  intervalMs: number,
  cap: number = MAX_CHART_POINTS
): number {
  requireDuration("windowMs", windowMs);
  requireDuration("intervalMs", intervalMs);
  if (!Number.isFinite(cap) || cap < 1) {
    throw new RangeError("cap must be a finite number of at least 1");
  }
  return Math.max(1, Math.ceil(windowMs / intervalMs / cap)) * intervalMs;
}

/**
 * Bucket width for a mirrored bar chart over `windowMs`: one bar per sample
 * for short windows, at most `maxBars` bars otherwise.
 *
 * @throws {RangeError} When `windowMs` or `intervalMs` is not a positive finite number, or `maxBars` is below 1.
 */
export function mirrorBucketMs(
  windowMs: number,
  intervalMs: number,
  maxBars: number = MIRROR_MAX_BARS
): number {
  requireDuration("windowMs", windowMs);
  requireDuration("intervalMs", intervalMs);
  if (!Number.isFinite(maxBars) || maxBars < 1) {
    throw new RangeError("maxBars must be a finite number of at least 1");
  }
  const samples = Math.max(1, Math.round(windowMs / intervalMs));
  const per = Math.max(1, Math.ceil(samples / maxBars));
  return per * intervalMs;
}

/**
 * Buckets of `bucketMs` that cover `windowMs`, at least one.
 *
 * @throws {RangeError} When `windowMs` or `bucketMs` is not a positive finite number.
 */
export function bucketCount(windowMs: number, bucketMs: number): number {
  requireDuration("windowMs", windowMs);
  requireDuration("bucketMs", bucketMs);
  return Math.max(1, Math.round(windowMs / bucketMs));
}
