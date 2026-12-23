import {
  type HistoryPage,
  type Module,
  RING_SPAN_MS,
} from "@core/generated/types";
import { probeHistory } from "@core/history-probe";
import { type GapBandSpec, gapBands } from "@core/history-state";
import { historyKeys, sameRingGaps } from "@core/query-keys";
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { useHostRecord } from "~/hooks/use-host-record";
import { useCopyingHistory } from "~/hooks/use-remote-hosts";
import { copyPollMs, copyStaleMs } from "~/lib/queries/copying";
import { holdWhile } from "~/lib/queries/hold";
import { MINUTE_POLL_MS } from "~/lib/queries/timing";
import { useTransport } from "~/lib/transport-context";
import { useModuleRange } from "~/stores/chart-range";
import { useHost, useHostId, useHostStore } from "~/stores/host-store";

/** Refetch period: a gap that closed shows its end within this long. */
const REFRESH_MS = MINUTE_POLL_MS;

/** The parts of a ring's range with no samples: recorded gaps, and history still to be copied. */
type MissingSpans = Pick<HistoryPage, "gaps" | "unsynced">;
const NOTHING_MISSING: MissingSpans = { gaps: [], unsynced: [] };
const missingSpans = ({ gaps, unsynced }: HistoryPage): MissingSpans => ({
  gaps,
  unsynced,
});

/**
 * Gaps over the last hour, one `query_history` shared by every live chart
 * on the page (plan 4.17). Gaps are whole-host rows, so the selector only
 * has to be valid and `max_points: 1` keeps the points cheap. Fetched on
 * mount, every minute, and again when the stream pauses or
 * resumes, so an open "Paused" gap does not stay over the samples that
 * follow it. A sleep's band shows within a minute of waking; until then the
 * line already breaks there. A fixed range is read once, or every minute while
 * part of it is still to be copied. History unavailable means no bands.
 */
function useRingGaps(
  windowMs: number,
  endMs: number | null,
  copying: boolean
): MissingSpans {
  const transport = useTransport();
  const hostId = useHostId();
  const store = useHostStore();
  const paused = useHost((s) => s.status?.paused ?? false);
  const started = useHost((s) => s.lastTsMs !== null);
  const queryKey = historyKeys.ringGaps(hostId, paused, windowMs, endMs);
  const { data } = useQuery({
    queryKey,
    queryFn: () => {
      // The ring's clock: gaps and chart axes are both host time.
      const now = endMs ?? store.getState().lastTsMs ?? 0;
      return probeHistory(transport, {
        host: hostId,
        metric: "cpu.total",
        // Exactly the chart's range: an earlier start could be answered from a
        // coarser tier, which has other spans still to be copied.
        fromMs: now - windowMs,
        toMs: now,
        maxPoints: 1,
      });
    },
    select: missingSpans,
    // Charts have no axis before the first row, and the query needs its time.
    enabled: started || endMs !== null,
    staleTime: ({ state }) => copyStaleMs(state.data, REFRESH_MS),
    refetchInterval: ({ state }) =>
      copyPollMs(state.data, copying) || (endMs === null ? REFRESH_MS : false),
    placeholderData: holdWhile(queryKey, sameRingGaps),
  });
  return data ?? NOTHING_MISSING;
}

/**
 * Labelled gap bands for a module page chart: whole-host gaps plus this
 * module's own (`module_disabled`), with clock-time labels ("Asleep
 * 11:02–11:31 · not interpolated"), and "Not synced yet" over history this Mac
 * has still to copy from a remote host. Bands are not clipped here; an open gap
 * runs to `Number.MAX_SAFE_INTEGER` and each chart clips to its own x range.
 * Recomputed only when the gaps change, not every tick.
 */
export function useGapBands(
  module: Module,
  override?: { windowMs: number; endMs: number | null } | null
): GapBandSpec[] {
  const context = useModuleRange();
  const range = override ?? context;
  const agent = useHostRecord()?.info.os === "linux";
  const copying = useCopyingHistory(useHostId());
  const { gaps, unsynced } = useRingGaps(
    range?.windowMs ?? RING_SPAN_MS,
    range?.endMs ?? null,
    copying
  );
  return useMemo(
    () =>
      gapBands(gaps, 0, Number.MAX_SAFE_INTEGER, {
        module,
        agent,
        unsynced,
        copying,
      }),
    [gaps, unsynced, agent, module, copying]
  );
}
