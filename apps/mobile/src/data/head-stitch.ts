/** The ring's head: buckets older than the ring's first row, filled from the overlay and history. */
import type { OverlayBuckets } from "./samples-overlay";

/** Points on one grid, the shape `historyGrid` returns. `endMs` is the newest bucket's start. */
export interface SeriesGrid {
  values: Record<string, (number | null)[]>;
  /** An initial history or raw-sample read can still fill the older buckets. */
  headPending?: boolean;
  endMs: number;
  bucketMs: number;
}

/** History's value for the bucket starting at `startMs`, read at its midpoint. */
export function historyAt(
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
export interface RingHead {
  values: Record<string, (number | null)[]>;
  /** Bucket index (`startMs / bucketMs`) of the newest head bucket, the last one ending at or before the ring's first row. */
  lastIndex: number;
}

/** What a head bucket reads: the 1 Hz overlay first, then history. */
export interface HeadSources {
  overlay: OverlayBuckets | null;
  history: SeriesGrid | null;
}

/**
 * Values for the `count` buckets ending with bucket `lastIndex`, as many as a window can
 * show before the ring's first row: the overlay's average where it has a sample,
 * otherwise the history grid's value at the bucket's midpoint, otherwise null.
 */
export function ringHead(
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
export function spliceHead(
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
export function lastHeadIndex(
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
