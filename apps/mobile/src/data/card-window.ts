/** Select the live or stored grid for each host card and fill its history head. */
import { type HostId, RING_SPAN_MS } from "@core/generated/types";
import { historyGrid } from "@core/history-grid";
import { gridIntervalMs, ringLoading } from "@core/live-state";
import { useMemo, useRef, useState } from "react";
import { shallow } from "zustand/shallow";
import {
  type CardSlots,
  cardGrid,
  cardWindowValues,
  createCardRingReader,
  type DrawnValues,
  stableCardValues,
} from "./card-window-model";
import { type HistoryRange, useHistoryRange, useHostHistory } from "./history";
import { useHostStatus } from "./hosts";
import {
  awaitingFirstData,
  type PhoneLive,
  subscribing,
  useHostLive,
} from "./live";
import { firstValueMs } from "./pending-head";
import { useRingView } from "./ring-buckets";

export { stitchCardWindow } from "./card-window-model";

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
  const ring = useRingView(host, windowMs <= RING_SPAN_MS);
  const [read] = useState(createCardRingReader);
  return read(ring, keys, bucketMs, count, firstRingMs);
}

function useCardHistory(
  host: HostId,
  keys: readonly string[],
  windowMs: number,
  columns: number,
  status: ReturnType<typeof cardStatus>,
  needed: boolean,
  breakAtGaps: boolean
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
        ? historyGrid(
            answer.page,
            keys,
            answer.range.fromMs,
            answer.range.toMs,
            breakAtGaps
          )
        : null,
    [answer, keys, breakAtGaps]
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
function useStableValues(edgeMs: number | null, values: DrawnValues["values"]) {
  const previous = useRef<DrawnValues>({ edgeMs, values });
  previous.current = stableCardValues(previous.current, edgeMs, values);
  return previous.current.values;
}

/**
 * Prepare the host card's series in key order, with tEndMs at the newest bucket's start.
 * @param slots - Fixed compact slot count or the expanded Overview plot type.
 * @param mirror - Whether the card draws mirror bars, which read history with Rust's
 *   average beside a gap instead of breaking at it. Defaults to `slots === "mirror"`;
 *   pass true for a compact mirror card, whose slots are a number.
 * @throws {RangeError} When the window or slot count is invalid.
 * @throws {Error} When no phone transport is available.
 */
export function useCardWindow(
  host: HostId,
  keys: readonly string[],
  windowMs: number,
  slots: CardSlots,
  mirror: boolean = slots === "mirror"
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
    ring.needsHistory,
    // Mirror bars show Rust's average of measured time beside a gap, as the
    // desktop Overview's Network chart does; lines break at the gap instead.
    !mirror
  );
  const { values, stored } = cardWindowValues(keys, ring, grid, {
    bucketMs,
    count,
    firstRingMs,
  });
  const waiting = status.loading || loading;
  return {
    values: useStableValues(edgeMs, values),
    bucketMs: stored?.bucketMs ?? bucketMs,
    intervalMs,
    edgeMs,
    tEndMs: stored?.endMs ?? ring.newestMs,
    loading: waiting && !ring.hasRows,
    pendingUntil:
      waiting && ring.hasRows
        ? firstValueMs(values, ring.newestMs, bucketMs)
        : null,
    /** The failed first history read to show a notice for, else null. */
    historyFailure: failure,
  };
}
