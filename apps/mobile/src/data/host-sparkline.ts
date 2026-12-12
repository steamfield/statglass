/**
 * The hosts-list row's data: one history read over the chart window at the
 * row's bucket count, compact summaries folded into the open bucket while the
 * row is visible, and a refetch each time a bucket closes (RFC 4.4).
 */
import { commandError } from "@core/command-error";
import type { HostId, LiveMsg } from "@core/generated/types";
import { hostClock } from "@core/host-clock";
import { liveWindowTicks } from "@core/live-window";
import { hostKeys } from "@core/query-keys";
import { bucketIndex } from "@core/series-stats";
import { HOUR_MS } from "@core/time-grid";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useIsFocused } from "expo-router";
import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { RowCharts, RowLatest } from "@/hosts/row-model";
import { QUERY_DEFAULTS } from "@/lib/query-client";
import { RowVisibility, useFocusDemand } from "./demand";
import { type HistoryRange, useHostHistory } from "./history";
import { ROW_METRICS, ROW_SERIES, sparklineKey, useHostStatus } from "./hosts";
import { useFocusedAppEffect } from "./live";
import { usePhoneSettings } from "./phone-settings";
import type { PhoneTransport } from "./seam";
import {
  appendSummary,
  cpuSparkline,
  emptyCpuSparkline,
  loadingCpuSparkline,
  rowBucketCount,
  rowBucketMs,
  rowCpuWindow,
  rowGapBands,
  SUMMARY_MS,
  type Summary,
} from "./sparkline-model";
import { usePhoneTransport } from "./transport-context";

/** What the summary stream reports back to the row's state. */
interface SummaryHandlers {
  onSummary: (summary: Summary) => void;
  onStatus: (periodMs: number, paused: boolean) => void;
  onStale: (stale: boolean) => void;
  onFailure: (reason: unknown) => void;
  onSubscribed: () => void;
}

/**
 * Subscribes to the row's compact summaries, retrying as queries do, and
 * flags the row stale after three missed periods. Returns the stop function.
 */
function streamSummaries(
  transport: PhoneTransport,
  id: HostId,
  handlers: SummaryHandlers
): () => void {
  let stopped = false;
  let unsubscribe: (() => void) | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let staleTimer: ReturnType<typeof setTimeout> | undefined;
  let periodMs = SUMMARY_MS;
  let expecting = true;
  let layout: number | undefined;
  let indices: number[] = [];
  const expectSummary = () => {
    clearTimeout(staleTimer);
    if (expecting)
      staleTimer = setTimeout(() => handlers.onStale(true), 3 * periodMs);
  };
  const onMessage = (message: LiveMsg) => {
    if (stopped) return;
    if (message.kind === "status") {
      periodMs = Math.max(SUMMARY_MS, message.frame_period_ms);
      expecting = !message.paused && message.frame_period_ms > 0;
      handlers.onStatus(periodMs, message.paused);
      if (!expecting) handlers.onStale(false);
      expectSummary();
    } else if (message.kind === "layout") {
      layout = message.layout_no;
      indices = ROW_METRICS.map((metric) =>
        message.series.findIndex(
          (key) => key.metric === metric && !key.labels.length
        )
      );
    } else if (message.kind === "frame" && message.layout_no === layout) {
      handlers.onStale(false);
      expectSummary();
      const { ts_ms: ts, held, timeline } = message;
      const values = indices.map((i) => held[i] ?? null);
      handlers.onSummary({ ts, timeline, intervalMs: periodMs, values });
    }
  };
  const start = async (attempt: number): Promise<void> => {
    try {
      const subscription = await transport.subscribeLive(id, onMessage, {
        series: ROW_SERIES,
        backfillMs: 0,
        minPeriodMs: SUMMARY_MS,
      });
      if (stopped || subscription.info.status === "error") {
        subscription.unsubscribe();
        if (subscription.info.status === "error") throw subscription.info.error;
        return;
      }
      unsubscribe = subscription.unsubscribe;
      handlers.onSubscribed();
    } catch (reason) {
      if (stopped) return;
      if (QUERY_DEFAULTS.queries.retry(attempt, reason)) {
        retry = setTimeout(() => void start(attempt + 1), 1_000);
      } else handlers.onFailure(reason);
    }
  };
  expectSummary();
  void start(0);
  return () => {
    stopped = true;
    clearTimeout(retry);
    clearTimeout(staleTimer);
    unsubscribe?.();
  };
}

/**
 * Where a summary lands: the chart window, the end of the last history read,
 * and whether the host has no history to fill closed buckets.
 */
interface SummaryPlacement {
  windowMs: number;
  coveredToMs: number;
  historyless: boolean;
}

/**
 * The summaries not yet in history and the stream's state while the row is
 * visible and connected. The stream outlives range changes and history reads,
 * so it reads `placement` when each summary lands.
 */
function useRowSummaries(
  id: HostId,
  live: boolean,
  refresh: number,
  placement: { readonly current: SummaryPlacement }
) {
  const transport = usePhoneTransport();
  const [summaries, setSummaries] = useState<Summary[]>([]);
  const [periodMs, setPeriodMs] = useState(SUMMARY_MS);
  const [stale, setStale] = useState(false);
  const [paused, setPaused] = useState(false);
  const [failure, setFailure] = useState<{
    refresh: number;
    reason: unknown;
  } | null>(null);
  useFocusedAppEffect(
    useCallback(() => {
      if (!live) return;
      const stop = streamSummaries(transport, id, {
        onSummary: (summary) => {
          const { windowMs, coveredToMs, historyless } = placement.current;
          const bucketMs = rowBucketMs(windowMs, summary.intervalMs);
          setSummaries((previous) =>
            appendSummary(
              previous,
              summary,
              bucketMs,
              coveredToMs,
              historyless ? rowBucketCount(windowMs, bucketMs) : null
            )
          );
        },
        onStatus: (period, isPaused) => {
          setPeriodMs(period);
          setPaused(isPaused);
        },
        onStale: setStale,
        onFailure: (reason) => setFailure({ refresh, reason }),
        onSubscribed: () => setFailure(null),
      });
      return () => {
        stop();
        setSummaries([]);
        setStale(false);
        setPaused(false);
        setFailure(null);
      };
    }, [id, live, placement, refresh, transport])
  );
  const error = failure?.refresh === refresh ? failure.reason : null;
  return { summaries, periodMs, stale, paused, error };
}

/** Whether the row's host can be read, its clock offset and memory capacity. */
function useRowHost(id: HostId, visible: boolean, allowed: boolean) {
  const transport = usePhoneTransport();
  const focused = useIsFocused();
  const status = useHostStatus(id);
  const record = useQuery({
    queryKey: hostKeys.list(),
    queryFn: () => transport.listHosts(),
    select: (hosts) => hosts.find((host) => host.id === id) ?? null,
    enabled: visible && focused && status.isSuccess && status.data === null,
    // The visible hosts query and registry events already keep this cache fresh.
    staleTime: Infinity,
  });
  const remote = status.data?.status;
  const offsetMs = record.data?.is_local
    ? 0
    : remote?.state === "connected"
      ? remote.clock_offset_ms
      : null;
  return {
    connected: allowed && status.isSuccess && offsetMs !== null,
    offline: remote !== undefined && remote.state !== "connected",
    offsetMs,
    memoryBytes: record.data?.info.mem_total_bytes ?? 0,
  };
}

/**
 * Drops the row's history when it leaves view at windows of an hour or less,
 * so it comes back with what it missed; longer windows keep their cached reply
 * rather than reread days over SSH. An offline host's reply is dropped too.
 */
function useDropRowHistory(
  key: ReturnType<typeof sparklineKey>,
  windowMs: number,
  live: boolean,
  offline: boolean
) {
  const cache = useQueryClient();
  useFocusedAppEffect(
    useCallback(() => {
      if (!live || windowMs > HOUR_MS) return;
      return () => cache.removeQueries({ queryKey: key, exact: true });
    }, [cache, key, live, windowMs])
  );
  useEffect(() => {
    if (offline) void cache.resetQueries({ queryKey: key, exact: true });
  }, [cache, key, offline]);
}

/** Rereads history once when a summary opens a bucket past the reply's last one. */
function useRefetchOnBucketClose(
  latestMs: number | undefined,
  historyToMs: number | undefined,
  bucketMs: number,
  refetch: () => Promise<unknown>
) {
  const requested = useRef<number | null>(null);
  useEffect(() => {
    if (latestMs === undefined || historyToMs === undefined) return;
    const open = bucketIndex(latestMs, bucketMs);
    if (open <= bucketIndex(historyToMs, bucketMs)) return;
    if (requested.current === open) return;
    requested.current = open;
    void refetch();
  }, [bucketMs, historyToMs, latestMs, refetch]);
}

function latestReadings(
  summary: Summary | undefined,
  memoryBytes: number
): RowLatest | undefined {
  if (!summary) return undefined;
  const [cpu = null, bytes = null, rx = null, tx = null] = summary.values;
  return {
    cpu_pct: cpu,
    memory_pct:
      bytes === null || memoryBytes <= 0 ? null : (bytes / memoryBytes) * 100,
    net_rx_bps: rx,
    net_tx_bps: tx,
  };
}

/**
 * The row's CPU history over the phone's chart window and its latest summary.
 * @throws {Error} Outside PhoneTransportProvider or PhoneSettingsProvider.
 */
export function useHostSparkline(id: HostId, allowed = true): RowCharts {
  const row = useContext(RowVisibility);
  const visible = row?.visible ?? true;
  useFocusDemand(visible && allowed ? id : null, "compact");
  const windowMs = usePhoneSettings((settings) => settings.chartWindowMs);
  const host = useRowHost(id, visible, allowed);
  const live = visible && host.connected;
  const placement = useRef<SummaryPlacement>({
    windowMs,
    coveredToMs: -Infinity,
    historyless: false,
  });
  const stream = useRowSummaries(id, live, row?.refresh ?? 0, placement);
  const bucketMs = rowBucketMs(windowMs, stream.periodMs);
  const columns = rowBucketCount(windowMs, bucketMs);
  const range = useMemo<HistoryRange>(() => {
    const toMs = Math.floor(hostClock(host.offsetMs ?? 0)());
    return {
      rolling: true,
      offsetMs: host.offsetMs ?? 0,
      fromMs: toMs - windowMs,
      toMs,
    };
  }, [host.offsetMs, windowMs]);
  const history = useHostHistory(
    id,
    ROW_SERIES,
    range,
    { columns },
    {
      connected: live,
      refresh: false,
      ...(windowMs > HOUR_MS ? { cacheMs: HOUR_MS } : {}),
    }
  );
  const historyKey = useMemo(
    () => sparklineKey(id, windowMs, columns),
    [columns, id, windowMs]
  );
  useDropRowHistory(historyKey, windowMs, live, host.offline);
  const { data: answer, refetch } = history;
  // An older host answers remote_unsupported: summaries are all its row has.
  const historyless =
    commandError(history.error)?.kind === "remote_unsupported";
  useEffect(() => {
    placement.current = {
      windowMs,
      coveredToMs: answer?.range.toMs ?? -Infinity,
      historyless,
    };
  }, [answer, historyless, windowMs]);
  const latest = stream.summaries.at(-1);
  useRefetchOnBucketClose(latest?.ts, answer?.range.toMs, bucketMs, refetch);
  const cpu = useMemo(() => {
    if (history.isLoading) return loadingCpuSparkline(windowMs);
    const reply = answer
      ? { page: answer.page, toMs: answer.range.toMs }
      : null;
    const plotted = rowCpuWindow(reply, stream.summaries, windowMs, bucketMs);
    // Before the read starts (a query not yet enabled) the plot is still loading.
    if (!plotted)
      return history.isPending
        ? loadingCpuSparkline(windowMs)
        : emptyCpuSparkline(windowMs);
    const gaps = answer ? rowGapBands(answer.page, plotted.timing) : [];
    return cpuSparkline(plotted.values, plotted.timing, gaps);
  }, [
    answer,
    bucketMs,
    history.isLoading,
    history.isPending,
    stream.summaries,
    windowMs,
  ]);
  return {
    cpu,
    cpuTicks: liveWindowTicks(windowMs),
    latest: latestReadings(latest, host.memoryBytes),
    pending: history.isLoading,
    stale: stream.stale,
    paused: stream.paused,
    summaryError: stream.error,
    error: historyless ? null : history.error,
  };
}
