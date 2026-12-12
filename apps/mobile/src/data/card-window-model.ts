/**
 * The per-tick math behind `useCardWindow`: the card's bucket grid, its ring buckets,
 * the stitch onto stored history and the unchanged-values check. Free of React and
 * React Native so the chart benchmark (`scripts/chart-bench.ts`) runs this code.
 */
import { brushBucketMs } from "@core/brush";
import {
  bucketCount,
  MAX_CHART_POINTS,
  mirrorBucketMs,
  plainBucketMs,
} from "@core/chart-buckets";
import { HISTORY_MAX_POINTS } from "@core/generated/types";
import type { historyGrid } from "@core/history-grid";
import { createRingBucketReader, type RingView } from "./ring-bucket-reader";

const MIRROR_BARS = 40;
/** Fixed compact slot count, or the expanded Overview plot type. */
export type CardSlots = number | "area" | "mirror";
type HistoryGrid = ReturnType<typeof historyGrid>;
type Values = (number | null)[];
type BucketBounds = {
  bucketMs: number;
  /** Exclusive end of the newest bucket. */
  tEndMs: number;
  firstRingMs: number | null;
};

/** Use history at the midpoint of each bucket entirely before the ring. */
export function stitchCardWindow(
  key: string,
  ring: Values,
  history: HistoryGrid | null,
  { bucketMs, tEndMs, firstRingMs }: BucketBounds
): Values {
  const stored = history?.values[key];
  if (!history || !stored) return ring;
  const firstStoredMs = history.endMs - (stored.length - 1) * history.bucketMs;
  return ring.map((value, index) => {
    const endMs = tEndMs - (ring.length - 1 - index) * bucketMs;
    if (firstRingMs !== null && endMs > firstRingMs) return value;
    const midpoint = endMs - bucketMs / 2;
    return (
      stored[Math.floor((midpoint - firstStoredMs) / history.bucketMs)] ?? null
    );
  });
}

/** The card's bucket width, bucket count and stored-history column budget. */
export function cardGrid(
  windowMs: number,
  intervalMs: number,
  slots: CardSlots
) {
  if (typeof slots === "number") {
    const bucketMs = Math.max(intervalMs, windowMs / slots);
    const count = Math.min(slots, Math.ceil(windowMs / bucketMs));
    return { bucketMs, count, columns: count };
  }
  const bucketMs =
    slots === "mirror"
      ? mirrorBucketMs(windowMs, intervalMs, MIRROR_BARS)
      : brushBucketMs(
          plainBucketMs(windowMs, intervalMs, MAX_CHART_POINTS),
          intervalMs
        );
  const cap = slots === "mirror" ? MIRROR_BARS : MAX_CHART_POINTS;
  return {
    bucketMs,
    count: bucketCount(windowMs, bucketMs),
    columns: Math.min(cap, HISTORY_MAX_POINTS),
  };
}

/** The card's ring buckets and whether stored history must fill them. */
export interface CardRing {
  values: Record<string, Values>;
  /** Start of the newest bucket, 0 before the first row. */
  newestMs: number;
  hasRows: boolean;
  needsHistory: boolean;
}

/** Reads a card's ring buckets, keeping closed buckets between calls (`createRingBucketReader`). */
export type CardRingReader = (
  ring: RingView | null,
  keys: readonly string[],
  bucketMs: number,
  count: number,
  firstRingMs: number | null
) => CardRing;

/** A reader for one card; history is needed while the ring has no rows or starts after the window. */
export function createCardRingReader(): CardRingReader {
  const read = createRingBucketReader();
  return (ring, keys, bucketMs, count, firstRingMs) => {
    const buckets = read(ring, keys, bucketMs, count);
    const hasRows = keys.some((key) =>
      buckets.values[key]?.some((value) => value !== null)
    );
    const newestMs = buckets.endMs ?? 0;
    const firstStartMs = newestMs - (count - 1) * bucketMs;
    const needsHistory =
      !hasRows ||
      (firstRingMs !== null && firstStartMs + bucketMs <= firstRingMs);
    return { values: buckets.values, newestMs, hasRows, needsHistory };
  };
}

/**
 * Each key's values in key order: the stored grid alone when the ring has no rows,
 * otherwise the ring's buckets with history stitched in before the first ring row.
 */
export function cardWindowValues(
  keys: readonly string[],
  ring: CardRing,
  history: HistoryGrid | null,
  {
    bucketMs,
    count,
    firstRingMs,
  }: Omit<BucketBounds, "tEndMs"> & {
    count: number;
  }
): { values: Values[]; stored: HistoryGrid | null } {
  const stored = ring.hasRows ? null : history;
  const values = keys.map((key) => {
    if (stored) return stored.values[key] ?? [];
    const buckets = ring.values[key] ?? Array<null>(count).fill(null);
    return stitchCardWindow(key, buckets, history, {
      bucketMs,
      tEndMs: ring.newestMs + bucketMs,
      firstRingMs,
    });
  });
  return { values, stored };
}

/** The values a card last drew, with the frame edge they were drawn for. */
export interface DrawnValues {
  edgeMs: number | null;
  values: Values[];
}

/**
 * `previous` when `values` match it sample for sample at the same edge, so a
 * duplicate frame that only changes a headline keeps the chart's arrays; otherwise
 * the new values.
 */
export function stableCardValues(
  previous: DrawnValues,
  edgeMs: number | null,
  values: Values[]
): DrawnValues {
  const changed =
    edgeMs !== previous.edgeMs ||
    values.length !== previous.values.length ||
    values.some((series, i) => {
      const last = previous.values[i];
      return (
        !last ||
        series.length !== last.length ||
        series.some((value, slot) => value !== last[slot])
      );
    });
  return changed ? { edgeMs, values } : previous;
}
