/** Select the live or stored grid for each host card and fill its history head. */
import { brushBucketMs } from "@core/brush";
import {
  bucketCount,
  MAX_CHART_POINTS,
  mirrorBucketMs,
  plainBucketMs,
} from "@core/chart-buckets";
import {
  HISTORY_MAX_POINTS,
  type HostId,
  RING_SPAN_MS,
} from "@core/generated/types";
import { historyGrid } from "@core/history-grid";
import { gridIntervalMs, ringLoading } from "@core/live-state";
import { useMemo, useRef } from "react";
import { shallow } from "zustand/shallow";
import { type HistoryRange, useHistoryRange, useHostHistory } from "./history";
import { useHostStatus } from "./hosts";
import {
  awaitingFirstData,
  type PhoneLive,
  subscribing,
  useHostLive,
} from "./live";
import { useRingBuckets } from "./ring-buckets";

const MIRROR_BARS = 40;
type CardSlots = number | "area" | "mirror";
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

function cardGrid(windowMs: number, intervalMs: number, slots: CardSlots) {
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

function cardStatus(state: PhoneLive, windowMs: number) {
  const subscribed = subscribing(state);
  const paused =
    state.status?.paused === true || state.status?.display_idle === true;
  return {
    intervalMs: gridIntervalMs(state.status),
    edgeMs: state.lastTsMs,
    firstRingMs: state.columns.firstTsMs(),
    paused,
    connected:
      subscribed &&
      state.stream !== null &&
      !state.stale &&
      (state.connection === "live" || paused),
    loading:
      (subscribed && ringLoading(state, windowMs)) || awaitingFirstData(state),
  };
}

function useCardRing(
  host: HostId,
  keys: readonly string[],
  windowMs: number,
  bucketMs: number,
  count: number,
  firstRingMs: number | null
) {
  const ring = useRingBuckets(host, keys, bucketMs, count, {
    enabled: windowMs <= RING_SPAN_MS,
  });
  const hasRows = keys.some((key) =>
    ring.values[key]?.some((value) => value !== null)
  );
  const newestMs = ring.endMs ?? 0;
  const firstStartMs = newestMs - (count - 1) * bucketMs;
  const needsHistory =
    !hasRows ||
    (firstRingMs !== null && firstStartMs + bucketMs <= firstRingMs);
  return { values: ring.values, newestMs, hasRows, needsHistory };
}

function useCardHistory(
  host: HostId,
  keys: readonly string[],
  windowMs: number,
  columns: number,
  status: ReturnType<typeof cardStatus>,
  needed: boolean
) {
  const ready = needed && status.connected && !status.loading;
  const { data: remote, isLoading: readingStatus } = useHostStatus(host, ready);
  const rolling = useHistoryRange(
    windowMs,
    remote?.status.clock_offset_ms ?? 0
  );
  const { paused, edgeMs } = status;
  const range: HistoryRange =
    paused && edgeMs !== null
      ? { fromMs: edgeMs - windowMs, toMs: edgeMs, rolling: false }
      : rolling;
  const selection = useMemo(
    () => keys.map((metric) => ({ metric, labels: [] })),
    [keys]
  );
  const connected =
    ready && (remote === null || remote?.status.state === "connected");
  const query = useHostHistory(
    host,
    selection,
    range,
    { columns },
    { connected }
  );
  // A failed refresh keeps the last good reply; a failed first read has none.
  const answer = needed ? query.data : undefined;
  const grid = useMemo(
    () =>
      answer
        ? historyGrid(answer.page, keys, answer.range.fromMs, answer.range.toMs)
        : null,
    [answer, keys]
  );
  // Only a first read that failed leaves nothing to stitch; a failed refresh
  // keeps its last good reply and the plot stays as it was.
  const failure = needed && !query.data && query.isError ? query : null;
  return {
    grid,
    loading: ready && (readingStatus || query.isLoading),
    failure,
  };
}

/** The history read state `HistoryNotice` draws from. */
export type CardHistoryQuery = Pick<
  ReturnType<typeof useHostHistory>,
  | "error"
  | "failureReason"
  | "isFetching"
  | "isPending"
  | "isError"
  | "isSuccess"
  | "refetch"
>;

/** A duplicate frame can change a headline without moving any chart samples. */
function useStableValues(edgeMs: number | null, values: Values[]) {
  const previous = useRef({ edgeMs, values });
  const cached = previous.current;
  if (
    edgeMs !== cached.edgeMs ||
    values.length !== cached.values.length ||
    values.some((series, i) => {
      const last = cached.values[i];
      return (
        !last ||
        series.length !== last.length ||
        series.some((value, slot) => value !== last[slot])
      );
    })
  ) {
    previous.current = { edgeMs, values };
  }
  return previous.current.values;
}

/**
 * Prepare the host card's series in key order, with tEndMs at the newest bucket's start.
 * @param slots - Fixed compact slot count or the expanded Overview plot type.
 * @throws {RangeError} When the window or slot count is invalid.
 * @throws {Error} When no phone transport is available.
 */
export function useCardWindow(
  host: HostId,
  keys: readonly string[],
  windowMs: number,
  slots: CardSlots
) {
  const status = useHostLive(
    host,
    (state) => cardStatus(state, windowMs),
    shallow
  );
  const { intervalMs, edgeMs, firstRingMs } = status;
  const { bucketMs, count, columns } = cardGrid(windowMs, intervalMs, slots);
  const ring = useCardRing(host, keys, windowMs, bucketMs, count, firstRingMs);
  const { grid, loading, failure } = useCardHistory(
    host,
    keys,
    windowMs,
    columns,
    status,
    ring.needsHistory
  );
  const stored = ring.hasRows ? null : grid;
  const values = keys.map((key) => {
    if (stored) return stored.values[key] ?? [];
    const buckets = ring.values[key] ?? Array<null>(count).fill(null);
    return stitchCardWindow(key, buckets, grid, {
      bucketMs,
      tEndMs: ring.newestMs + bucketMs,
      firstRingMs,
    });
  });
  return {
    values: useStableValues(edgeMs, values),
    bucketMs: stored?.bucketMs ?? bucketMs,
    intervalMs,
    edgeMs,
    tEndMs: stored?.endMs ?? ring.newestMs,
    loading: status.loading || loading,
    /** The failed first history read to show a notice for, else null. */
    historyFailure: failure,
  };
}
