/**
 * Benchmark of the per-tick chart math the phone runs on its JS thread.
 *
 * Builds one synthetic ring (a 40-series layout, an hour of 1 s rows) through
 * `reduceLive`, then for each scenario pushes one frame per tick, does that
 * scenario's work, and records the time. Prints one JSON object
 * `{ <scenario>: { msPerTick, ticks } }` with the median over the measured
 * ticks, after a warmup that is not counted.
 *
 * These are Node numbers on the dev machine: a proxy for JS-thread cost, not
 * device numbers. Run with `bun apps/mobile/scripts/chart-bench.ts`; it takes
 * no arguments and exits non-zero if a scenario throws.
 */
import { brushBucketMs } from "@core/brush";
import {
  bucketCount,
  MAX_CHART_POINTS,
  mirrorBucketMs,
  plainBucketMs,
} from "@core/chart-buckets";
import type {
  HistoryPage,
  HostId,
  LiveMsg,
  SeriesKey,
} from "@core/generated/types";
import { historyGrid } from "@core/history-grid";
import {
  gridIntervalMs,
  type HostLive,
  initialHostLive,
  reduceLive,
  seriesWindow,
  visitWindow,
  windowSlots,
} from "@core/live-state";
import {
  bucketAverages,
  bucketIndex,
  liveBucketCount,
} from "@core/series-stats";

const SECOND_MS = 1000;
const MINUTE_MS = 60 * SECOND_MS;
const HOUR_MS = 60 * MINUTE_MS;

const HOST: HostId = "bench-host";
const SERIES_COUNT = 40;
const TRACKED_KEYS = 4;
const INTERVAL_MS = SECOND_MS;
const RING_ROWS = HOUR_MS / INTERVAL_MS;
const START_MS = 1_700_000_000_000;
const TIMELINE = 1;
const LAYOUT_NO = 1;

const WARMUP_TICKS = 30;
const MEASURED_TICKS = 300;

const CARD_WINDOW_MS = 15 * MINUTE_MS;
const CARD_SLOTS = 60;
const MIRROR_BARS = 40;
const MODULE_WINDOW_MS = 15 * MINUTE_MS;
const BUCKET_MS = 3 * SECOND_MS;
const HISTORY_POINTS = 90;

type Scenario = (ring: Ring) => void;

/** A host's live state, advanced one frame at a time. */
interface Ring {
  state: HostLive;
  keys: string[];
}

function seriesKeys(): SeriesKey[] {
  return Array.from({ length: SERIES_COUNT }, (_, i) => ({
    metric: `bench.metric${i}`,
    labels: [],
  }));
}

/** A smooth, deterministic value for series `column` at row `row`. */
function sampleValue(column: number, row: number): number {
  return 50 + 40 * Math.sin((row + column * 7) / 30);
}

function rowAt(row: number): number[] {
  return Array.from({ length: SERIES_COUNT }, (_, column) =>
    sampleValue(column, row)
  );
}

function holdsMs(): number[] {
  return new Array<number>(SERIES_COUNT).fill(INTERVAL_MS);
}

/** Status, layout, holds and an hour of backfill, as the host sends them. */
function setupMessages(): LiveMsg[] {
  return [
    {
      kind: "status",
      interval_ms: INTERVAL_MS,
      frame_period_ms: INTERVAL_MS,
      paused: false,
      display_idle: false,
      on_battery: false,
      performance: "off",
      power_source: "adapter",
      primary_iface: null,
    },
    {
      kind: "layout",
      layout_no: LAYOUT_NO,
      series: seriesKeys(),
      // Half the series are means, so the span-fill path is measured too.
      kinds: Array.from({ length: SERIES_COUNT }, (_, i) =>
        i % 2 === 0 ? "gauge" : "mean"
      ),
    },
    { kind: "holds", layout_no: LAYOUT_NO, holds_ms: holdsMs() },
    {
      kind: "backfill",
      layout_no: LAYOUT_NO,
      start_ms: START_MS,
      interval_ms: INTERVAL_MS,
      timeline: TIMELINE,
      rows: Array.from({ length: RING_ROWS }, (_, row) => rowAt(row)),
      holds_ms: holdsMs(),
    },
  ];
}

function buildRing(): Ring {
  const state = setupMessages().reduce(reduceLive, initialHostLive(HOST));
  return {
    state,
    keys: state.layouts[LAYOUT_NO]?.keys.slice(0, TRACKED_KEYS) ?? [],
  };
}

/** Append the next row, one interval after the newest. */
function pushFrame(ring: Ring): void {
  const row = ring.state.columns.length;
  const values = rowAt(row);
  ring.state = reduceLive(ring.state, {
    kind: "frame",
    ts_ms: (ring.state.lastTsMs ?? START_MS) + INTERVAL_MS,
    layout_no: LAYOUT_NO,
    timeline: TIMELINE,
    values,
    held: values,
  });
}

/** The end of the fixed bucket holding `edgeMs`, for the original 60-slot baseline. */
function bucketEnd(edgeMs: number, bucketMs: number): number {
  return Math.ceil(edgeMs / bucketMs) * bucketMs;
}

/**
 * Original host card baseline: one key’s window averaged into
 * fixed buckets by `visitWindow`.
 */
function ringBuckets(state: HostLive, key: string): (number | null)[] {
  const intervalMs = gridIntervalMs(state.status);
  const bucketMs = Math.max(intervalMs, CARD_WINDOW_MS / CARD_SLOTS);
  const edgeMs = state.lastTsMs ?? 0;
  const tEndMs = bucketEnd(edgeMs, bucketMs);
  const sums = new Float64Array(CARD_SLOTS);
  const counts = new Uint32Array(CARD_SLOTS);
  const spanMs = CARD_WINDOW_MS + bucketMs;
  const sourceLast = windowSlots(spanMs, intervalMs) - 1;
  visitWindow(state, key, spanMs, {
    put(slot, value) {
      const tMs = edgeMs - (sourceLast - slot) * intervalMs;
      const bucket = CARD_SLOTS - 1 - Math.floor((tEndMs - tMs) / bucketMs);
      if (bucket < 0) return;
      sums[bucket] = (sums[bucket] ?? 0) + value;
      counts[bucket] = (counts[bucket] ?? 0) + 1;
    },
  });
  return Array.from(counts, (count, index) =>
    count ? (sums[index] ?? 0) / count : null
  );
}

function hostCardsRecompute(): Scenario {
  return (ring) => {
    for (const key of ring.keys) ringBuckets(ring.state, key);
  };
}

/** Mirror useRingBuckets for a fixed grid and a single uninterrupted ring epoch. */
function cachedCard(keys: string[], bucketMs: number): Scenario {
  const count = bucketCount(CARD_WINDOW_MS, bucketMs);
  let previousLast: number | undefined;
  let previousLive: number | undefined;
  let closed: ReturnType<typeof bucketAverages> = {};
  return ({ state }) => {
    const last = bucketIndex(state.lastTsMs ?? START_MS, bucketMs);
    const live = Math.min(count, liveBucketCount(state, keys, bucketMs));
    if (last !== previousLast || live !== previousLive) {
      closed = bucketAverages(
        state,
        keys,
        bucketMs,
        last - count + 1,
        last - live
      );
      previousLast = last;
      previousLive = live;
    }
    const open = bucketAverages(state, keys, bucketMs, last - live + 1, last);
    for (const key of keys) {
      const values = [...(closed[key] ?? []), ...(open[key] ?? [])];
      if (!values.some((value) => value !== null))
        throw new Error(`No raw rows for ${key} on the full benchmark ring`);
    }
  };
}

/** Host page at 15 minutes: CPU and GPU areas plus both Network directions. */
function hostCardsOverview(ring: Ring): Scenario {
  const interval = gridIntervalMs(ring.state.status);
  const area = brushBucketMs(
    plainBucketMs(CARD_WINDOW_MS, interval, MAX_CHART_POINTS),
    interval
  );
  const mirror = mirrorBucketMs(CARD_WINDOW_MS, interval, MIRROR_BARS);
  const cpu = cachedCard(ring.keys.slice(0, 1), area);
  const gpu = cachedCard(ring.keys.slice(1, 2), area);
  const network = cachedCard(ring.keys.slice(2), mirror);
  return (tick) => {
    cpu(tick);
    gpu(tick);
    network(tick);
  };
}

function moduleRawWindow15m(): Scenario {
  return (ring) => {
    seriesWindow(ring.state, ring.keys[0] as string, MODULE_WINDOW_MS);
  };
}

/** Closed buckets are computed once up front; each tick recomputes the open ones. */
function bucketAveragesClosed1h(ring: Ring): Scenario {
  const lastBucket = bucketIndex(ring.state.lastTsMs ?? START_MS, BUCKET_MS);
  const firstBucket = bucketIndex(
    (ring.state.lastTsMs ?? START_MS) - HOUR_MS,
    BUCKET_MS
  );
  const openAtStart = liveBucketCount(ring.state, ring.keys, BUCKET_MS);
  bucketAverages(
    ring.state,
    ring.keys,
    BUCKET_MS,
    firstBucket,
    lastBucket - openAtStart
  );
  return ({ state, keys }) => {
    const open = liveBucketCount(state, keys, BUCKET_MS);
    const last = bucketIndex(state.lastTsMs ?? START_MS, BUCKET_MS);
    bucketAverages(state, keys, BUCKET_MS, last - open + 1, last);
  };
}

/** A stored page of `HISTORY_POINTS` averages per tracked key over one hour. */
function historyPage(keys: readonly string[]): HistoryPage {
  const bucketMs = HOUR_MS / HISTORY_POINTS;
  return {
    tier: "s10",
    bucket_ms: bucketMs,
    series: keys.map((_, column) => ({
      key: { metric: `bench.metric${column}`, labels: [] },
      hold_ms: bucketMs,
      points: Array.from({ length: HISTORY_POINTS }, (_, i) => {
        const avg = sampleValue(column, i);
        return { t: START_MS + i * bucketMs, min: avg - 5, max: avg + 5, avg };
      }),
    })),
    gaps: [],
  };
}

function historyGrid90(ring: Ring): Scenario {
  const page = historyPage(ring.keys);
  const fromMs = START_MS;
  const toMs = START_MS + HOUR_MS;
  return ({ keys }) => {
    historyGrid(page, keys, fromMs, toMs);
  };
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] as number;
}

/** Median milliseconds of the scenario's work per tick; the frame push is not timed. */
function measure(makeScenario: (ring: Ring) => Scenario): {
  msPerTick: number;
  ticks: number;
} {
  const ring = buildRing();
  const run = makeScenario(ring);
  const samples: number[] = [];
  for (let tick = 0; tick < WARMUP_TICKS + MEASURED_TICKS; tick++) {
    pushFrame(ring);
    const startedAt = performance.now();
    run(ring);
    const elapsed = performance.now() - startedAt;
    if (tick >= WARMUP_TICKS) samples.push(elapsed);
  }
  return { msPerTick: median(samples), ticks: MEASURED_TICKS };
}

function main(): void {
  const results = {
    hostCardsRecompute: measure(hostCardsRecompute),
    moduleRawWindow15m: measure(moduleRawWindow15m),
    bucketAveragesClosed1h: measure(bucketAveragesClosed1h),
    historyGrid90: measure(historyGrid90),
    hostCardsOverview: measure(hostCardsOverview),
  };
  console.log(JSON.stringify(results, null, 2));
}

try {
  main();
} catch (error) {
  console.error("chart-bench failed:", error);
  process.exitCode = 1;
}
