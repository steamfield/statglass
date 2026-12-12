/** Bucket averages from a host's live ring, the phone twin of the desktop's `useRingBuckets`. */
import type { HostId } from "@core/generated/types";

/** Averages per key, oldest first; `endMs` is the newest bucket's start, null before the first row. */
export interface RingBuckets {
  values: Record<string, (number | null)[]>;
  endMs: number | null;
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
  _host: HostId,
  _keys: readonly string[],
  _bucketMs: number,
  _count: number,
  _options: { enabled?: boolean } = {}
): RingBuckets {
  throw new Error("not implemented");
}
