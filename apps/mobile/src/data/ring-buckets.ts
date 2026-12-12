/** Bucket averages from a host's live ring, the phone twin of the desktop's `useRingBuckets`. */
import type { HostId } from "@core/generated/types";
import {
  bucketAverages,
  bucketIndex,
  liveBucketCount,
  type RingState,
} from "@core/series-stats";
import { useMemo } from "react";
import { type PhoneLive, useHostLive } from "./live";

/** Averages per key, oldest first; `endMs` is the newest bucket's start, null before the first row. */
export interface RingBuckets {
  values: Record<string, (number | null)[]>;
  endMs: number | null;
}

/** What the bucket math reads from the store, plus the counters that say when it changed. */
type RingView = RingState & Pick<PhoneLive, "rowsVersion" | "rowsEpoch">;

const NO_BUCKETS: RingBuckets = { values: {}, endMs: null };

const selectRing = (state: PhoneLive): RingView | null => state;
const selectNothing = (): RingView | null => null;

/**
 * Whether two store snapshots hold the same rows on the same grid. Rows only
 * change with `rowsVersion` (appends) or `rowsEpoch` (prepends, restarts); a
 * different `columns` instance is a cleared ring or another host's store.
 * Held readouts and process tables change too, but they don't move a bucket.
 */
function sameRing(a: RingView | null, b: RingView | null): boolean {
  if (a === b) return true;
  if (a === null || b === null) return false;
  return (
    a.columns === b.columns &&
    a.rowsVersion === b.rowsVersion &&
    a.rowsEpoch === b.rowsEpoch &&
    a.status === b.status &&
    a.layouts === b.layouts
  );
}

function requireBucketGrid(bucketMs: number, count: number): void {
  if (!Number.isFinite(bucketMs) || bucketMs <= 0) {
    throw new RangeError(
      `bucketMs must be a positive finite number, got ${bucketMs}`
    );
  }
  if (!Number.isFinite(count) || count < 1) {
    throw new RangeError(`count must be at least 1, got ${count}`);
  }
}

/**
 * Averages per key in `count` wall-clock-aligned buckets of `bucketMs` ending with the
 * one that holds the newest ring row. Closed buckets are computed when a bucket closes
 * (or the ring's epoch changes); the open ones, and those a held sample can still fill
 * (`liveBucketCount`), every tick. With `enabled` false it does no bucket work and
 * returns no values, but keeps its hook order.
 *
 * @throws {RangeError} When `bucketMs` is not a positive finite number or `count` is below 1.
 */
export function useRingBuckets(
  host: HostId,
  keys: readonly string[],
  bucketMs: number,
  count: number,
  { enabled = true }: { enabled?: boolean } = {}
): RingBuckets {
  requireBucketGrid(bucketMs, count);
  const ring = useHostLive(
    host,
    enabled ? selectRing : selectNothing,
    sameRing
  );
  const lastTsMs = ring?.lastTsMs ?? null;
  const last = lastTsMs === null ? null : bucketIndex(lastTsMs, bucketMs);
  const live =
    ring === null || last === null
      ? 0
      : Math.min(count, liveBucketCount(ring, keys, bucketMs));
  const keyList = keys.join("\n");
  const columns = ring?.columns;
  const epoch = ring?.rowsEpoch;

  // Keyed by the newest bucket's index, the ring's identity and epoch and the key
  // list, not the snapshot: closed buckets only change when one of those moves.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `ring` changes every tick; `columns` and `epoch` stand for the rows a closed bucket can read.
  const closed = useMemo(
    () =>
      ring === null || last === null
        ? null
        : bucketAverages(
            ring,
            keyList.split("\n"),
            bucketMs,
            last - count + 1,
            last - live
          ),
    [columns, epoch, keyList, bucketMs, count, last, live]
  );
  if (ring === null || last === null || closed === null) return NO_BUCKETS;
  const open = bucketAverages(ring, keys, bucketMs, last - live + 1, last);
  const values: Record<string, (number | null)[]> = {};
  for (const key of keys) {
    values[key] = [...(closed[key] ?? []), ...(open[key] ?? [])];
  }
  return { values, endMs: last * bucketMs };
}
