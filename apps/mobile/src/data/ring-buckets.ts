/** Bucket averages from a host's live ring, the phone twin of the desktop's `useRingBuckets`. */
import type { HostId } from "@core/generated/types";
import { useState } from "react";
import { type PhoneLive, useHostLive } from "./live";
import {
  createRingBucketReader,
  type RingBuckets,
  type RingView,
  requireBucketGrid,
} from "./ring-bucket-reader";

export type { RingBuckets, RingView } from "./ring-bucket-reader";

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

/**
 * The host's ring snapshot, re-read only when its rows or grid change; null while
 * `enabled` is false.
 */
export function useRingView(host: HostId, enabled: boolean): RingView | null {
  return useHostLive(host, enabled ? selectRing : selectNothing, sameRing);
}

/**
 * Averages per key in `count` wall-clock-aligned buckets of `bucketMs` ending with the
 * one that holds the newest ring row (`createRingBucketReader`). With `enabled` false
 * it does no bucket work and returns no values, but keeps its hook order.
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
  const ring = useRingView(host, enabled);
  const [read] = useState(createRingBucketReader);
  return read(ring, keys, bucketMs, count);
}
