/** Bounded history reads for dashboard host cards, on each host's clock. */
import { bucketCount } from "@core/chart-buckets";
import { HISTORY_TIERS, type HistoryPage } from "@core/generated/types";
import { historyGrid } from "@core/history-grid";
import { gapBands } from "@core/history-state";
import { CLOCK_STEP_THRESHOLD_MS, hostClock } from "@core/host-clock";
import { historyKeys } from "@core/query-keys";
import { unwrap } from "@core/transport";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import {
  type ChartWindowState,
  useChartWindow,
} from "~/hooks/use-chart-window";
import { useCopyingHistory } from "~/hooks/use-remote-hosts";
import { useHostSelection } from "~/lib/host-selection";
import { copyPollMs, copyStaleMs } from "~/lib/queries/copying";
import { HISTORY_STALE_MS } from "~/lib/queries/timing";
import { useTransport } from "~/lib/transport-context";

const KEYS = ["cpu.total", "mem.used"];
const SELECTORS = KEYS.map((metric) => ({ metric, labels: [] }));
const CARD_BUCKETS = 60;

function cardRange(hostId: string, range: ChartWindowState | null) {
  const windowMs = range?.windowMs ?? 0;
  const endMs = range?.endMs ?? null;
  const bucketMs = Math.max(
    HISTORY_TIERS[0].bucket_ms,
    Math.ceil(windowMs / CARD_BUCKETS)
  );
  const points = range ? bucketCount(windowMs, bucketMs) : 0;
  const queryKey =
    endMs === null
      ? historyKeys.recent(hostId, windowMs)
      : historyKeys.hostHistory(
          hostId,
          SELECTORS,
          { fromMs: endMs - windowMs, toMs: endMs },
          points
        );
  return { windowMs, endMs, bucketMs, points, queryKey };
}

function useCardClock(
  hostId: string,
  offsetMs: number,
  rollingMs: number | null
) {
  const cache = useQueryClient();
  const selected = useHostSelection()?.selected;
  const clock = useRef(hostClock(offsetMs));
  const previousClock = useRef({ hostId, offsetMs });
  useLayoutEffect(() => {
    clock.current = hostClock(offsetMs);
  }, [offsetMs]);
  useEffect(() => {
    const previous = previousClock.current;
    previousClock.current = { hostId, offsetMs };
    // LocalHost invalidates the selected host's history on a clock step.
    if (
      rollingMs !== null &&
      hostId !== selected &&
      previous.hostId === hostId &&
      Math.abs(previous.offsetMs - offsetMs) >= CLOCK_STEP_THRESHOLD_MS
    )
      void cache.invalidateQueries(
        { queryKey: historyKeys.recent(hostId, rollingMs) },
        { cancelRefetch: false }
      );
  }, [cache, hostId, offsetMs, selected, rollingMs]);
  return clock;
}

function cardHistory(
  {
    page,
    fromMs,
    toMs,
  }: {
    page: HistoryPage;
    fromMs: number;
    toMs: number;
  },
  agent: boolean,
  copying: boolean
) {
  const grid = historyGrid(page, KEYS, fromMs, toMs);
  const gaps = (module: "cpu" | "memory") =>
    gapBands(page.gaps, fromMs, toMs, {
      module,
      agent,
      unsynced: page.unsynced,
      copying,
    }).map((gap) => ({
      ...gap,
      showCaption: false,
    }));
  return { ...grid, toMs, cpuGaps: gaps("cpu"), memoryGaps: gaps("memory") };
}

/**
 * Read the dashboard range from the host's mirror without opening a detail subscription.
 * A fixed range is read once, or every minute while part of it is still to be copied.
 *
 * @param offsetMs - The host's clock minus this Mac's.
 * @param agent - The host records with the headless agent (Linux), for its gap labels.
 */
export function useHostRecentHistory(
  hostId: string,
  offsetMs = 0,
  agent = false
) {
  const transport = useTransport();
  const copying = useCopyingHistory(hostId);
  const range = useChartWindow();
  const { windowMs, endMs, bucketMs, points, queryKey } = cardRange(
    hostId,
    range
  );
  const clock = useCardClock(
    hostId,
    offsetMs,
    range && endMs === null ? windowMs : null
  );
  const query = useQuery({
    enabled: range !== null,
    queryKey,
    queryFn: async () => {
      const toMs = endMs ?? Math.floor(clock.current());
      const fromMs = toMs - windowMs;
      const page = await unwrap(
        transport.queryHistory({
          host: hostId,
          selectors: SELECTORS,
          from_ms: fromMs,
          to_ms: toMs,
          tier: "auto",
          max_points: points,
        })
      );
      return { page, fromMs, toMs };
    },
    refetchInterval: ({ state }) => {
      const poll = copyPollMs(state.data?.page, copying);
      if (endMs !== null || (poll !== false && copying)) return poll;
      return bucketMs - (Math.floor(clock.current()) % bucketMs);
    },
    staleTime: ({ state }) =>
      copyStaleMs(
        state.data?.page,
        endMs === null ? HISTORY_STALE_MS : "static"
      ),
  });
  const history = useMemo(
    () => (query.data ? cardHistory(query.data, agent, copying) : null),
    [query.data, agent, copying]
  );
  return { history, query, window: range?.window ?? null };
}
