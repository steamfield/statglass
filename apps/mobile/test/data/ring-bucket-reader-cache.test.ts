import type { HostId, LiveMsg } from "@core/generated/types";
import { type HostLive, initialHostLive, reduceLive } from "@core/live-state";
import { bucketAverages } from "@core/series-stats";
import { expect, test } from "@jest/globals";
import { createRingBucketReader } from "@/data/ring-bucket-reader";

const INTERVAL_MS = 1000;
const START_MS = 1_700_000_000_000;
const KEYS = ["bench.metric0", "bench.metric1"];
const BUCKET_MS = 10_000;
const COUNT = 6;

function setup(startMs: number, rows: number): LiveMsg[] {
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
      layout_no: 1,
      series: KEYS.map((metric) => ({ metric, labels: [] })),
      kinds: KEYS.map(() => "gauge"),
    },
    { kind: "holds", layout_no: 1, holds_ms: KEYS.map(() => INTERVAL_MS) },
    {
      kind: "backfill",
      layout_no: 1,
      start_ms: startMs,
      interval_ms: INTERVAL_MS,
      timeline: 1,
      rows: Array.from({ length: rows }, (_, row) => KEYS.map(() => row)),
      holds_ms: KEYS.map(() => INTERVAL_MS),
    },
  ];
}

function ringFrom(startMs: number, rows: number): HostLive {
  return setup(startMs, rows).reduce(
    reduceLive,
    initialHostLive("cache-host" as HostId)
  );
}

function push(state: HostLive): HostLive {
  const values = KEYS.map(() => 1);
  return reduceLive(state, {
    kind: "frame",
    ts_ms: (state.lastTsMs ?? START_MS) + INTERVAL_MS,
    layout_no: 1,
    timeline: 1,
    values,
    held: values,
  });
}

/** A reader whose closed-bucket averaging is counted. */
function countingReader() {
  let closedComputes = 0;
  const read = createRingBucketReader((...args) => {
    closedComputes += 1;
    return bucketAverages(...args);
  });
  return { read, closedComputes: () => closedComputes };
}

/** 125 rows end at +124 s, mid-bucket, so several pushes stay within one bucket. */
const ROWS = 125;

test("closed buckets are computed once across ticks within a bucket", () => {
  const { read, closedComputes } = countingReader();
  let ring = ringFrom(START_MS, ROWS);
  read(ring, KEYS, BUCKET_MS, COUNT);
  expect(closedComputes()).toBe(1);
  for (let tick = 0; tick < 4; tick++) {
    ring = push(ring);
    read(ring, KEYS, BUCKET_MS, COUNT);
  }
  expect(closedComputes()).toBe(1);
});

test("closed buckets are recomputed when a bucket closes", () => {
  const { read, closedComputes } = countingReader();
  let ring = ringFrom(START_MS, ROWS);
  read(ring, KEYS, BUCKET_MS, COUNT);
  for (let tick = 0; tick < BUCKET_MS / INTERVAL_MS; tick++) {
    ring = push(ring);
    read(ring, KEYS, BUCKET_MS, COUNT);
  }
  expect(closedComputes()).toBe(2);
});

test("closed buckets are recomputed when the window's bucket count changes", () => {
  const { read, closedComputes } = countingReader();
  const ring = ringFrom(START_MS, ROWS);
  read(ring, KEYS, BUCKET_MS, COUNT);
  read(ring, KEYS, BUCKET_MS, COUNT + 1);
  expect(closedComputes()).toBe(2);
});

test("closed buckets are recomputed when bucketMs changes", () => {
  const { read, closedComputes } = countingReader();
  const ring = ringFrom(START_MS, ROWS);
  read(ring, KEYS, BUCKET_MS, COUNT);
  read(ring, KEYS, BUCKET_MS * 2, COUNT);
  expect(closedComputes()).toBe(2);
});

test("closed buckets are recomputed when the ring's first row changes", () => {
  const { read, closedComputes } = countingReader();
  read(ringFrom(START_MS, ROWS), KEYS, BUCKET_MS, COUNT);
  // The same newest row on a ring that starts 30 s later: a different store.
  read(ringFrom(START_MS + 30_000, ROWS - 30), KEYS, BUCKET_MS, COUNT);
  expect(closedComputes()).toBe(2);
});
