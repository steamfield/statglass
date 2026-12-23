/**
 * The 1 Hz overlay for a module chart's head (D-165): the host's raw ring rows for the
 * open module's series since the start of the window, asked once per open, window,
 * host and foreground, and averaged into the chart's buckets. It is only ever read
 * beside the ring and history; its rows never enter the live ring or a history reply.
 */
import type {
  HostId,
  HostSamples,
  Module,
  SampleRun,
  SeriesSelector,
} from "@core/generated/types";
import { hostClock } from "@core/host-clock";
import { historyKeys } from "@core/query-keys";
import { seriesKeyString } from "@core/series-key";
import { CommandFailure } from "@core/transport/query";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import type { HistoryRange } from "./history";
import { useAppActive } from "./live";
import { usePhoneTransport } from "./transport-context";

/** Equally spaced samples as the host sent them: `values[i]` is at `startMs + i * intervalMs`. */
export interface OverlayRun {
  startMs: number;
  intervalMs: number;
  values: readonly (number | null)[];
}

/** Per series key, its runs oldest first. A key the host had no rows for is absent. */
export type SamplesOverlay = Record<string, readonly OverlayRun[]>;

/** Per series key, the overlay's average by bucket index (`startMs / bucketMs`). */
export type OverlayBuckets = Record<string, ReadonlyMap<number, number>>;

/** Options for `useSamplesOverlay`. */
export interface SamplesOverlayOptions {
  /** Ask only while true: a ring-sourced chart within `RING_SPAN_MS`. */
  enabled: boolean;
  /** The open module, for the log line when the read fails. */
  module: Module;
}

/** Whether a run can be placed on the time axis: a positive finite interval and start. */
function isPlaceable(run: SampleRun): boolean {
  return (
    Number.isFinite(run.interval_ms) &&
    run.interval_ms > 0 &&
    Number.isFinite(run.start_ms)
  );
}

/**
 * A series' runs as the overlay keeps them. A run with no usable interval, or one that
 * starts before the previous kept run ends (out of order or overlapping), is skipped,
 * so a bucket never counts a sample twice or at the wrong time.
 */
function orderedRuns(runs: readonly SampleRun[]): OverlayRun[] {
  const kept: OverlayRun[] = [];
  let endMs = Number.NEGATIVE_INFINITY;
  for (const run of runs) {
    if (!isPlaceable(run) || run.start_ms < endMs) continue;
    kept.push({
      startMs: run.start_ms,
      intervalMs: run.interval_ms,
      values: run.values,
    });
    endMs = run.start_ms + run.values.length * run.interval_ms;
  }
  return kept;
}

/** The host's answer as an overlay for `keys`; series outside them, or with no usable run, are left out. */
export function toSamplesOverlay(
  answer: HostSamples,
  keys: readonly string[]
): SamplesOverlay {
  const overlay: Record<string, OverlayRun[]> = {};
  for (const series of answer.series) {
    const key = seriesKeyString(series.key);
    if (!keys.includes(key)) continue;
    const runs = orderedRuns(series.runs);
    if (runs.length > 0) overlay[key] = runs;
  }
  return overlay;
}

/** Adds one run's measured samples to per-bucket sums, each at its own interval. */
function addRun(
  sums: Map<number, { total: number; count: number }>,
  run: OverlayRun,
  bucketMs: number
): void {
  run.values.forEach((value, index) => {
    if (value === null || !Number.isFinite(value)) return;
    const bucket = Math.floor(
      (run.startMs + index * run.intervalMs) / bucketMs
    );
    const sum = sums.get(bucket) ?? { total: 0, count: 0 };
    sum.total += value;
    sum.count += 1;
    sums.set(bucket, sum);
  });
}

/**
 * The overlay averaged into wall-clock-aligned buckets of `bucketMs`, the same grid the
 * ring buckets use. A bucket appears only when it holds at least one measured sample.
 */
export function overlayBuckets(
  overlay: SamplesOverlay,
  bucketMs: number
): OverlayBuckets {
  const buckets: Record<string, Map<number, number>> = {};
  for (const [key, runs] of Object.entries(overlay)) {
    const sums = new Map<number, { total: number; count: number }>();
    for (const run of runs) addRun(sums, run, bucketMs);
    const averages = new Map<number, number>();
    for (const [bucket, { total, count }] of sums) {
      averages.set(bucket, total / count);
    }
    buckets[key] = averages;
  }
  return buckets;
}

/** How many times the app has come back to the foreground since this hook mounted. */
function useForegroundCount(): number {
  const active = useAppActive();
  const [seen, setSeen] = useState({ active, count: 0 });
  if (seen.active === active) return seen.count;
  const count = seen.count + (active ? 1 : 0);
  setSeen({ active, count });
  return count;
}

/** The host-clock start of the window, taken once per `identity` so ticks don't move it. */
function useSinceMs(identity: string, range: HistoryRange): number {
  const [anchor, setAnchor] = useState(() => ({
    identity,
    sinceMs: windowStartNow(range),
  }));
  if (anchor.identity === identity) return anchor.sinceMs;
  const sinceMs = windowStartNow(range);
  setAnchor({ identity, sinceMs });
  return sinceMs;
}

/**
 * The window's start on the host's clock now. A rolling range's own bounds move only
 * once a minute and catch up after a return to the foreground, so they can lag here.
 */
function windowStartNow(range: HistoryRange): number {
  const windowMs = range.toMs - range.fromMs;
  if (!range.rolling) return range.fromMs;
  return Math.floor(hostClock(range.offsetMs)()) - windowMs;
}

/** Logs an overlay failure other than an older host's refusal; the chart keeps its head. */
function useLogFailure(error: Error | null, host: HostId, module: Module) {
  useEffect(() => {
    if (error === null) return;
    console.warn(
      `[samples overlay] ${module} on ${host}: keeping the history head`,
      error
    );
  }, [error, host, module]);
}

/**
 * The host's raw ring rows for `keys` since the window's start, for the chart's head.
 * Asked once per mount, window, host and return to the foreground, never per tick.
 * Undefined while the first read is in flight. Null while disabled, when the host is too old
 * (`remote_unsupported`, silent) and when the read fails (logged with host and module);
 * the chart then keeps the history head. `keys` are asked as unlabelled metric
 * selectors, as every module page's grid keys are.
 *
 * @throws Outside PhoneTransportProvider, or before a transport is chosen.
 */
export function useSamplesOverlay(
  host: HostId,
  keys: readonly string[],
  range: HistoryRange,
  { enabled, module }: SamplesOverlayOptions
): SamplesOverlay | null | undefined {
  const transport = usePhoneTransport();
  const active = useAppActive();
  const foregrounds = useForegroundCount();
  const windowMs = range.toMs - range.fromMs;
  const keyList = keys.join("\n");
  const sinceMs = useSinceMs(
    `${host}\n${windowMs}\n${foregrounds}\n${keyList}`,
    range
  );
  const series = useMemo<SeriesSelector[]>(
    () => keyList.split("\n").map((metric) => ({ metric, labels: [] })),
    [keyList]
  );
  const query = useQuery({
    queryKey: historyKeys.recentSamples(host, series, sinceMs),
    enabled: enabled && active && keys.length > 0,
    staleTime: Number.POSITIVE_INFINITY,
    // A remount takes a new window start, so a reply left behind is never read again.
    gcTime: 0,
    retry: false,
    queryFn: async () => {
      const result = await transport.recentSamples({
        host,
        series,
        since_ms: sinceMs,
      });
      if (result.status === "ok") return toSamplesOverlay(result.data, keys);
      // An older host has no overlay to send; that is an answer, not a failure.
      if (result.error.kind === "remote_unsupported") return null;
      throw new CommandFailure(result.error);
    },
  });
  useLogFailure(query.error, host, module);
  if (!enabled) return null;
  return active && query.isLoading ? undefined : (query.data ?? null);
}
