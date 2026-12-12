/**
 * The bucket math behind `useRingBuckets`, free of React and React Native so the
 * chart benchmark (`scripts/chart-bench.ts`) runs the same code under Node.
 */
import type { HostLive } from "@core/live-state";
import {
  bucketAverages,
  bucketIndex,
  liveBucketCount,
  type RingState,
} from "@core/series-stats";

/** Averages per key, oldest first; `endMs` is the newest bucket's start, null before the first row. */
export interface RingBuckets {
  values: Record<string, (number | null)[]>;
  endMs: number | null;
}

/** What the bucket math reads from the store, plus the counters that say when it changed. */
export type RingView = RingState & Pick<HostLive, "rowsVersion" | "rowsEpoch">;

/** Reads `count` buckets of `bucketMs` per key from a ring snapshot, or none for no ring. */
export type RingBucketReader = (
  ring: RingView | null,
  keys: readonly string[],
  bucketMs: number,
  count: number
) => RingBuckets;

const NO_BUCKETS: RingBuckets = { values: {}, endMs: null };

/** @throws {RangeError} When `bucketMs` is not a positive finite number or `count` is below 1. */
export function requireBucketGrid(bucketMs: number, count: number): void {
  if (!Number.isFinite(bucketMs) || bucketMs <= 0) {
    throw new RangeError(
      `bucketMs must be a positive finite number, got ${bucketMs}`
    );
  }
  if (!Number.isFinite(count) || count < 1) {
    throw new RangeError(`count must be at least 1, got ${count}`);
  }
}

/** The inputs a closed bucket depends on; any change means recomputing them. */
interface ClosedKey {
  columns: RingView["columns"];
  epoch: number;
  keyList: string;
  bucketMs: number;
  count: number;
  last: number;
  live: number;
}

function sameClosedKey(a: ClosedKey, b: ClosedKey): boolean {
  return (
    a.columns === b.columns &&
    a.epoch === b.epoch &&
    a.keyList === b.keyList &&
    a.bucketMs === b.bucketMs &&
    a.count === b.count &&
    a.last === b.last &&
    a.live === b.live
  );
}

/**
 * A reader that keeps one ring's closed buckets between calls. Averages per key in
 * `count` wall-clock-aligned buckets of `bucketMs` ending with the one that holds the
 * newest ring row. Closed buckets are recomputed when a bucket closes (or the ring's
 * identity or epoch changes); the open ones, and those a held sample can still fill
 * (`liveBucketCount`), on every call. `computeClosed` is the closed buckets' averaging,
 * a seam so a test can count how often they are recomputed.
 */
export function createRingBucketReader(
  computeClosed: typeof bucketAverages = bucketAverages
): RingBucketReader {
  let cached: { key: ClosedKey; closed: RingBuckets["values"] } | null = null;
  return (ring, keys, bucketMs, count) => {
    requireBucketGrid(bucketMs, count);
    const lastTsMs = ring?.lastTsMs ?? null;
    if (ring === null || lastTsMs === null) return NO_BUCKETS;
    const last = bucketIndex(lastTsMs, bucketMs);
    const live = Math.min(count, liveBucketCount(ring, keys, bucketMs));
    const key: ClosedKey = {
      columns: ring.columns,
      epoch: ring.rowsEpoch,
      keyList: keys.join("\n"),
      bucketMs,
      count,
      last,
      live,
    };
    if (cached === null || !sameClosedKey(cached.key, key)) {
      const closed = computeClosed(
        ring,
        keys,
        bucketMs,
        last - count + 1,
        last - live
      );
      cached = { key, closed };
    }
    const open = bucketAverages(ring, keys, bucketMs, last - live + 1, last);
    const values: RingBuckets["values"] = {};
    for (const series of keys) {
      values[series] = [
        ...(cached.closed[series] ?? []),
        ...(open[series] ?? []),
      ];
    }
    return { values, endMs: last * bucketMs };
  };
}
