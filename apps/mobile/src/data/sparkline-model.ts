/**
 * The hosts-list row's CPU history on the RFC 4.4 bucket model: buckets of
 * `max(window / 60, 10 s, summary period)` aligned to wall-clock multiples,
 * the host's stored averages for closed buckets, and the open bucket as the
 * stored partial value merged with the compact summaries that arrived since.
 * Pure functions; the row's hook owns the reads and the clock.
 */
import { bucketCount } from "@core/chart-buckets";
import type { Gap, HostHistoryPage } from "@core/generated/types";
import { HISTORY_TIERS } from "@core/generated/types";
import { gapBands } from "@core/history-state";
import { spanWords } from "@core/live-window";
import { bucketIndex } from "@core/series-stats";
import type { GapSpan } from "@core/widget-models/gap-band";
import type { StreamAreaData } from "@core/widget-models/stream-area";
import { ROW_CPU_HEIGHT } from "@/hosts/row-model";
import { chartBands, firstValueMs } from "./pending-head";

/** The shortest summary period the row asks the host for. */
export const SUMMARY_MS = 5_000;
/** Buckets across the row's plot when the window is long enough to fill them. */
export const ROW_BUCKETS = 60;
/** The narrowest bucket: the host's finest stored tier, so no slot is finer than the data. */
export const ROW_MIN_BUCKET_MS = HISTORY_TIERS[0].bucket_ms;

const CPU_METRIC = "cpu.total";

/** One compact summary: `values` follow `ROW_METRICS`, CPU first. */
export type Summary = {
  ts: number;
  timeline: number;
  intervalMs: number;
  values: (number | null)[];
};

/** A bucket's duration-weighted average; `weightMs` 0 means nothing measured. */
export interface BucketAverage {
  avg: number | null;
  weightMs: number;
}

/**
 * The row's bucket width for a window and the host's summary period.
 * A summary lands in every bucket, and no bucket is finer than 10 s.
 */
export function rowBucketMs(windowMs: number, summaryPeriodMs: number) {
  return Math.ceil(
    Math.max(windowMs / ROW_BUCKETS, ROW_MIN_BUCKET_MS, summaryPeriodMs)
  );
}

/**
 * How many buckets cover the window: 60, or fewer when the 10 s floor or a
 * slow summary period widens them.
 *
 * @throws {RangeError} When either duration is not a positive finite number.
 */
export function rowBucketCount(windowMs: number, bucketMs: number) {
  return bucketCount(windowMs, bucketMs);
}

/**
 * Adds a summary, keeping the open bucket's summaries plus the just-closed
 * bucket's until a history read covers them (`coveredToMs`, the end of the
 * last read): closed buckets are drawn from history, so the retained list
 * never outgrows two buckets. A host without history (`windowBuckets` set to
 * the window's bucket count) keeps every bucket in the window instead, each
 * closed one merged into a single summary. A new timeline (the host
 * restarted) starts over.
 */
export function appendSummary(
  previous: readonly Summary[],
  next: Summary,
  bucketMs: number,
  coveredToMs: number,
  windowBuckets: number | null = null
): Summary[] {
  const open = bucketIndex(next.ts, bucketMs);
  const current = previous.filter(
    (summary) => summary.timeline === next.timeline && summary.ts < next.ts
  );
  if (windowBuckets !== null)
    return [
      ...closedBuckets(current, bucketMs, open - windowBuckets + 1, open),
      next,
    ];
  const retained = current.filter(
    (summary) =>
      bucketIndex(summary.ts, bucketMs) === open ||
      (summary.ts > coveredToMs &&
        bucketIndex(summary.ts, bucketMs) === open - 1)
  );
  return [...retained, next];
}

/**
 * The summaries from bucket `first` on, each bucket before `open` merged into
 * one, so a window's worth stays bounded by its bucket count.
 */
function closedBuckets(
  summaries: readonly Summary[],
  bucketMs: number,
  first: number,
  open: number
): Summary[] {
  const kept: Summary[] = [];
  for (const summary of summaries) {
    const index = bucketIndex(summary.ts, bucketMs);
    if (index < first) continue;
    const last = kept.at(-1);
    if (last && index < open && bucketIndex(last.ts, bucketMs) === index)
      kept[kept.length - 1] = mergeSummaries(last, summary);
    else kept.push(summary);
  }
  return kept;
}

/** Two summaries of one bucket as one, each value weighted by its period. */
function mergeSummaries(a: Summary, b: Summary): Summary {
  const weigh = (x: number | null | undefined, y: number | null | undefined) =>
    x == null
      ? (y ?? null)
      : y == null
        ? x
        : (x * a.intervalMs + y * b.intervalMs) / (a.intervalMs + b.intervalMs);
  return {
    ts: a.ts,
    timeline: a.timeline,
    intervalMs: a.intervalMs + b.intervalMs,
    values: a.values.map((value, i) => weigh(value, b.values[i])),
  };
}

function cpuGaps(gaps: readonly Gap[]) {
  return gaps.filter(({ module }) => module === null || module === "cpu");
}

/** Running sums for a row of buckets, `firstIndex` being the first bucket's wall-clock index. */
interface BucketSums {
  firstIndex: number;
  bucketMs: number;
  sums: number[];
  weights: number[];
}

/** Spreads one stored value over the row buckets its span [startMs, endMs) overlaps. */
function addSpan(
  acc: BucketSums,
  value: number,
  startMs: number,
  endMs: number
) {
  const { firstIndex, bucketMs, sums, weights } = acc;
  const first = Math.max(0, bucketIndex(startMs, bucketMs) - firstIndex);
  const last = Math.min(
    sums.length - 1,
    bucketIndex(endMs - 1, bucketMs) - firstIndex
  );
  for (let i = first; i <= last; i++) {
    const bucketStart = (firstIndex + i) * bucketMs;
    const overlap =
      Math.min(endMs, bucketStart + bucketMs) - Math.max(startMs, bucketStart);
    sums[i] = (sums[i] ?? 0) + value * overlap;
    weights[i] = (weights[i] ?? 0) + overlap;
  }
}

/**
 * Lays the reply's CPU averages on the row's buckets, `count` of them from
 * `firstIndex`, weighting each stored bucket by the time it overlaps a row
 * bucket. The reply's buckets can be finer or coarser than the row's. A stored
 * bucket under a gap is left out, as `historyGrid` does, and nothing past
 * `toMs` (the end of the read) counts.
 */
export function historyBuckets(
  page: HostHistoryPage,
  firstIndex: number,
  count: number,
  bucketMs: number,
  toMs: number
): BucketAverage[] {
  const acc: BucketSums = {
    firstIndex,
    bucketMs,
    sums: new Array<number>(count).fill(0),
    weights: new Array<number>(count).fill(0),
  };
  const gaps = cpuGaps(page.gaps);
  const cpu = page.series.find(
    ({ key }) => key.metric === CPU_METRIC && key.labels.length === 0
  );
  for (const { t, avg } of cpu?.points ?? []) {
    const end = Math.min(t + page.bucket_ms, toMs);
    if (avg === null || end <= t) continue;
    if (gaps.some((gap) => gap.start_ms < end && (gap.end_ms ?? end) > t))
      continue;
    addSpan(acc, avg, t, end);
  }
  return acc.weights.map((weightMs, i) => ({
    avg: weightMs > 0 ? (acc.sums[i] ?? 0) / weightMs : null,
    weightMs,
  }));
}

/**
 * Folds each summary newer than the history read (`afterMs`) into its bucket
 * as a running average that starts from the bucket's stored partial value,
 * each summary weighted by the period it stands for. Returns the averages.
 */
export function foldSummaries(
  buckets: readonly BucketAverage[],
  summaries: readonly Summary[],
  firstIndex: number,
  bucketMs: number,
  afterMs: number
): (number | null)[] {
  const folded = buckets.map((bucket) => ({ ...bucket }));
  for (const { ts, intervalMs, values } of summaries) {
    const value = values[0];
    const bucket = folded[bucketIndex(ts, bucketMs) - firstIndex];
    if (ts <= afterMs || value == null || !bucket) continue;
    bucket.weightMs += intervalMs;
    const avg = bucket.avg ?? value;
    bucket.avg = avg + ((value - avg) * intervalMs) / bucket.weightMs;
  }
  return folded.map(({ avg }) => avg);
}

/** A history reply and the end of the window it was read for. */
export interface RowHistory {
  page: HostHistoryPage;
  toMs: number;
}

/** Where the plotted buckets sit in time, and the window they cover. */
export interface RowTiming {
  /** Start of the open (last) bucket. */
  tEndMs: number;
  bucketMs: number;
  windowMs: number;
}

/**
 * The row's CPU buckets: stored averages, with the summaries newer than the
 * read folded into theirs, and the open bucket last. The open bucket is the one holding the newer of the read's
 * end and the latest summary. Null before either has arrived.
 */
export function rowCpuWindow(
  history: RowHistory | null,
  summaries: readonly Summary[],
  windowMs: number,
  bucketMs: number
): { values: (number | null)[]; timing: RowTiming } | null {
  const latest = summaries.at(-1)?.ts ?? -Infinity;
  const nowMs = Math.max(history?.toMs ?? -Infinity, latest);
  if (!Number.isFinite(nowMs)) return null;
  const count = rowBucketCount(windowMs, bucketMs);
  const openIndex = bucketIndex(nowMs, bucketMs);
  const firstIndex = openIndex - count + 1;
  const buckets = history
    ? historyBuckets(history.page, firstIndex, count, bucketMs, history.toMs)
    : Array.from({ length: count }, () => ({ avg: null, weightMs: 0 }));
  const values = foldSummaries(
    buckets,
    summaries,
    firstIndex,
    bucketMs,
    history?.toMs ?? -Infinity
  );
  return {
    values,
    timing: { tEndMs: openIndex * bucketMs, bucketMs, windowMs },
  };
}

/**
 * The reply's CPU and whole-host gaps over the plotted buckets, without captions (the row is too short).
 * @param agent - The headless agent records the host (Linux).
 */
export function rowGapBands(
  page: HostHistoryPage,
  { tEndMs, bucketMs, windowMs }: RowTiming,
  agent: boolean
): GapSpan[] {
  const count = rowBucketCount(windowMs, bucketMs);
  return gapBands(
    page.gaps,
    tEndMs - (count - 1) * bucketMs,
    tEndMs + bucketMs,
    { module: "cpu", agent }
  ).map((band) => ({ ...band, showCaption: false }));
}

/** The CPU plot's fixed scale, as on the Mac card: 0 to 100 %, a gridline at the middle. */
const CPU_SCALE_MAX = 100;

/**
 * The row's CPU plot from its bucket averages. A window with no value still
 * plots, with its gap bands, so the lane keeps its height. Its accessible name
 * says the window in words ("last 15 minutes").
 */
export function cpuSparkline(
  values: (number | null)[],
  { tEndMs, bucketMs, windowMs }: RowTiming,
  gaps: readonly GapSpan[],
  pending = false
): StreamAreaData {
  const measured = values.some((value) => value !== null);
  if (pending && !measured) return loadingCpuSparkline(windowMs);
  const note = pending
    ? ", loading"
    : !measured
      ? ", no readings"
      : values.includes(null)
        ? ", gaps in history"
        : "";
  return {
    accent: "cpu",
    height: ROW_CPU_HEIGHT,
    tEndMs,
    intervalMs: bucketMs,
    yMax: CPU_SCALE_MAX,
    gridlines: [CPU_SCALE_MAX / 2],
    gaps: pending
      ? chartBands(
          tEndMs - (values.length - 1) * bucketMs,
          tEndMs,
          firstValueMs([values], tEndMs, bucketMs)
        )
      : gaps,
    series: [{ key: CPU_METRIC, values, step: 1 }],
    ariaLabel: `${cpuHistoryLabel(windowMs)}${note}`,
  };
}

function cpuHistoryLabel(windowMs: number) {
  return `CPU history over the ${spanWords(windowMs, null)}`;
}

/** The plot's frame with no values, at the plot's height so the row keeps its size. */
function framePlot(windowMs: number, note: string): StreamAreaData {
  return {
    accent: "cpu",
    height: ROW_CPU_HEIGHT,
    yMax: CPU_SCALE_MAX,
    gridlines: [CPU_SCALE_MAX / 2],
    tEndMs: 0,
    intervalMs: ROW_MIN_BUCKET_MS,
    series: [{ key: CPU_METRIC, values: [], step: 1 }],
    ariaLabel: `${cpuHistoryLabel(windowMs)}, ${note}`,
  };
}

/** The CPU plot while the row's history is on its way: the frame and the loading mark. */
export function loadingCpuSparkline(windowMs: number): StreamAreaData {
  return { ...framePlot(windowMs, "loading"), loading: true };
}

/** The CPU plot of a host with neither history nor a summary yet: the frame, no values. */
export function emptyCpuSparkline(windowMs: number): StreamAreaData {
  return framePlot(windowMs, "no readings");
}
