/** The Network page's chart source: the live ring on the desktop's mirror buckets, stored history otherwise. */
import "react-native-gesture-handler/jestSetup";

import { brushBucketMs } from "@core/brush";
import {
  bucketCount,
  MIRROR_MAX_BARS,
  mirrorBucketMs,
} from "@core/chart-buckets";
import { RANGE_PRESETS } from "@core/chart-range";
import { formatHistoryTime, formatRate, resolutionLabel } from "@core/format";
import type {
  HostHistoryPage,
  HostHistoryRequest,
  LiveStatus,
  SeriesKey,
} from "@core/generated/types";
import { PAUSE_EXPLANATION } from "@core/history-state";
import { createMockTransport, type MockTransport } from "@core/mock-transport";
import { HOUR_MS, MINUTE_MS } from "@core/time-grid";
import { afterEach, beforeEach, expect, jest, test } from "@jest/globals";
import {
  layoutChart,
  MODULE_TEST_NOW,
  openModule,
  selectMoreRange,
  setModuleClock,
  waitForLiveSubscriber,
} from "@test/helpers/module-screen";
import { act, fireEvent, screen, waitFor } from "@testing-library/react-native";
import { AccessibilityInfo } from "react-native";

beforeEach(setModuleClock);
afterEach(() => {
  jest.useRealTimers();
});

const SECOND = 1000;
const LAYOUT = 7;
/** The newest backfilled ring row, on the fake clock's minute (and every bucket edge). */
const EDGE = MODULE_TEST_NOW;
const SUBJECT = "Network history, upload above the line, download below";
/** Ring rates, bytes/s: download (rx) and upload (tx) totals. */
const RING = { rx: 2_000_000, tx: 100_000 };
/** Stored rates, distinct from any ring value. */
const STORED = { rx: 9_000_000, tx: 300_000 };
const TOTALS: SeriesKey[] = [
  { metric: "net.rx_total", labels: [] },
  { metric: "net.tx_total", labels: [] },
];
const iface = (metric: string, name: string): SeriesKey => ({
  metric,
  labels: [["iface", name]],
});

type Status = Pick<LiveStatus, "interval_ms" | "frame_period_ms">;
const ONE_SECOND_STATUS: Status = {
  interval_ms: SECOND,
  frame_period_ms: SECOND,
};

/**
 * A host whose ring holds `count` one-second rows ending at `EDGE`: the totals at `RING`,
 * and every extra series (per-interface rates) at 1 B/s so a sum of them would show.
 */
async function startRing(
  transport: MockTransport,
  count: number,
  { extra = [] as SeriesKey[], status = ONE_SECOND_STATUS } = {}
) {
  const series = [...TOTALS, ...extra];
  await waitForLiveSubscriber(transport);
  await act(() => {
    transport.push({
      kind: "status",
      ...status,
      paused: false,
      display_idle: false,
      on_battery: false,
      performance: "off",
      power_source: "adapter",
      primary_iface: null,
    });
    transport.push({
      kind: "layout",
      layout_no: LAYOUT,
      series,
      kinds: series.map(() => "rate"),
    });
    if (count === 0) return;
    transport.push({
      kind: "backfill",
      layout_no: LAYOUT,
      timeline: 0,
      interval_ms: SECOND,
      start_ms: EDGE - (count - 1) * SECOND,
      holds_ms: series.map(() => SECOND),
      rows: Array.from({ length: count }, () => [
        RING.rx,
        RING.tx,
        ...extra.map(() => 1),
      ]),
    });
  });
}

/** Stored history over the request, one bucket per requested point, at `STORED`. */
function storedReply(request: HostHistoryRequest): HostHistoryPage {
  const toMs = request.to_ms ?? request.from_ms;
  const bucketMs = Math.ceil((toMs - request.from_ms) / request.max_points);
  return {
    tier: "live1s",
    bucket_ms: bucketMs,
    complete_to_ms: toMs,
    series: request.series.map((key) => {
      const avg = key.metric === "net.tx_total" ? STORED.tx : STORED.rx;
      return {
        key,
        hold_ms: bucketMs,
        points: Array.from({ length: request.max_points }, (_, i) => {
          const t = request.from_ms + i * bucketMs;
          return { t, avg, min: avg, max: avg };
        }),
      };
    }),
    stats: [],
    events: [],
    gaps: [],
    clamped: [],
  };
}

/** Answer the Network chart's reads from `storedReply`; other reads go to the mock. */
function storeHistory(transport: MockTransport) {
  const original = transport.hostHistory.bind(transport);
  return jest
    .spyOn(transport, "hostHistory")
    .mockImplementation(async (request) =>
      request.events_for === "network"
        ? { status: "ok", data: storedReply(request) }
        : original(request)
    );
}

function networkChart() {
  return screen.getByRole("adjustable", { name: SUBJECT });
}

async function chartAction(actionName: string, times = 1) {
  for (let i = 0; i < times; i++) {
    await fireEvent(networkChart(), "accessibilityAction", {
      nativeEvent: { actionName },
    });
  }
}

/** What VoiceOver reads at the bar starting at `tMs` with these rates. */
function reading(
  tMs: number,
  rates: { rx: number; tx: number },
  bucketMs: number
) {
  return `${formatHistoryTime(tMs, false)}, ${resolutionLabel(bucketMs)}, Upload ${formatRate(rates.tx)}, Download ${formatRate(rates.rx)}`;
}

/** The time VoiceOver reads for the selected bar. */
function readTime(): string {
  const text = networkChart().props.accessibilityValue?.text ?? "";
  return text.split(", ")[0] ?? "";
}

/** The desktop's module mirror chart over `windowMs` (`live-mirror-chart.tsx`, brush on). */
function desktopMirror(windowMs: number, intervalMs: number) {
  const bucketMs = brushBucketMs(
    mirrorBucketMs(windowMs, intervalMs, MIRROR_MAX_BARS),
    intervalMs
  );
  return { bucketMs, count: bucketCount(windowMs, bucketMs) };
}

async function chooseRange(windowMs: number) {
  if (windowMs === 15 * MINUTE_MS) return;
  if (windowMs === HOUR_MS) {
    await fireEvent.press(
      await screen.findByRole("tab", { name: "1h, History range" })
    );
    return;
  }
  const preset = RANGE_PRESETS.find(({ ms }) => ms === windowMs);
  if (!preset) throw new Error(`No range preset of ${windowMs} ms`);
  await screen.findByRole("tab", { name: "More, History range" });
  await selectMoreRange(preset.label);
}

async function openNetwork(transport: MockTransport, windowMs: number) {
  await openModule(transport, "network");
  await chooseRange(windowMs);
  await layoutChart();
}

test.each([
  ["5 minutes", 5 * MINUTE_MS],
  ["15 minutes", 15 * MINUTE_MS],
  ["1 hour", HOUR_MS],
])(
  "a %s Network chart draws the desktop's mirror bars from the ring",
  async (_name, windowMs) => {
    const transport = createMockTransport({ autoTick: false, historyRows: 0 });
    const history = storeHistory(transport);
    await openNetwork(transport, windowMs);
    await startRing(transport, 900);
    const { bucketMs, count } = desktopMirror(windowMs, SECOND);
    expect(count).toBeLessThanOrEqual(MIRROR_MAX_BARS);

    // The newest bar starts at EDGE and holds only ring rows.
    await chartAction("activate");
    expect(networkChart()).toHaveAccessibilityValue({
      text: reading(EDGE, RING, bucketMs),
    });
    await chartAction("decrement");
    expect(readTime()).toBe(formatHistoryTime(EDGE - bucketMs, false));
    await chartAction("activate");
    await chartAction("increment");
    expect(readTime()).toBe(
      formatHistoryTime(EDGE - (count - 1) * bucketMs, false)
    );
    // Stats, gaps and events still come from history, at the mirror chart's cap.
    expect(history).toHaveBeenLastCalledWith(
      expect.objectContaining({ events_for: "network", max_points: 120 })
    );
  }
);

test("a 7-day Network chart reads 120 stored bars even with a full ring", async () => {
  const transport = createMockTransport({ autoTick: false, historyRows: 0 });
  const history = storeHistory(transport);
  await openNetwork(transport, 7 * 24 * HOUR_MS);
  await startRing(transport, 900);
  await waitFor(() => expect(networkChart()).not.toBeBusy());

  await chartAction("activate");
  expect(networkChart()).toHaveAccessibilityValue({
    text: new RegExp(
      `, Upload ${formatRate(STORED.tx)}, Download ${formatRate(STORED.rx)}$`
    ),
  });
  expect(history).toHaveBeenLastCalledWith(
    expect.objectContaining({ events_for: "network", max_points: 120 })
  );
});

test("compact frames draw stored Network history, since the ring has no raw rows", async () => {
  const transport = createMockTransport({ autoTick: false, historyRows: 0 });
  storeHistory(transport);
  await openNetwork(transport, 15 * MINUTE_MS);
  await startRing(transport, 0);
  await act(() => jest.advanceTimersByTimeAsync(SECOND));
  await act(() =>
    transport.push({
      kind: "frame",
      ts_ms: EDGE + SECOND,
      layout_no: LAYOUT,
      timeline: 0,
      values: [null, null],
      held: [RING.rx, RING.tx],
    })
  );

  await chartAction("activate");
  expect(networkChart()).toHaveAccessibilityValue({
    text: new RegExp(
      `, Upload ${formatRate(STORED.tx)}, Download ${formatRate(STORED.rx)}$`
    ),
  });
});

test.each([
  ["one interface", [iface("net.rx", "en0"), iface("net.tx", "en0")]],
  [
    "several interfaces",
    [
      iface("net.rx", "en0"),
      iface("net.tx", "en0"),
      iface("net.rx", "en1"),
      iface("net.tx", "en1"),
    ],
  ],
])(
  "a host with %s draws Rust's totals, not a sum of its interfaces",
  async (_name, extra) => {
    const transport = createMockTransport({ autoTick: false, historyRows: 0 });
    storeHistory(transport);
    await openNetwork(transport, 15 * MINUTE_MS);
    await startRing(transport, 900, { extra });
    const { bucketMs } = desktopMirror(15 * MINUTE_MS, SECOND);

    await chartAction("activate");
    expect(networkChart()).toHaveAccessibilityValue({
      text: reading(EDGE, RING, bucketMs),
    });
  }
);

test("a status with a zero interval still draws the ring on the 1 s grid", async () => {
  const transport = createMockTransport({ autoTick: false, historyRows: 0 });
  storeHistory(transport);
  await openNetwork(transport, 15 * MINUTE_MS);
  await startRing(transport, 900, {
    status: { interval_ms: 0, frame_period_ms: 0 },
  });
  const { bucketMs } = desktopMirror(15 * MINUTE_MS, SECOND);

  await chartAction("activate");
  expect(networkChart()).toHaveAccessibilityValue({
    text: reading(EDGE, RING, bucketMs),
  });
  await chartAction("decrement");
  expect(readTime()).toBe(formatHistoryTime(EDGE - bucketMs, false));
});

test("a recorded pause splits the pending Network head until the overlay is refused", async () => {
  jest
    .spyOn(AccessibilityInfo, "isReduceMotionEnabled")
    .mockResolvedValue(false);
  const transport = createMockTransport({ autoTick: false, historyRows: 0 });
  const overlay =
    Promise.withResolvers<
      Awaited<ReturnType<MockTransport["recentSamples"]>>
    >();
  jest.spyOn(transport, "recentSamples").mockReturnValue(overlay.promise);
  jest.spyOn(transport, "hostHistory").mockImplementation(async (request) => ({
    status: "ok",
    data: {
      ...storedReply(request),
      series: [],
      gaps: [
        {
          reason: "paused",
          module: "network",
          start_ms: EDGE - 30 * MINUTE_MS,
          end_ms: EDGE - 20 * MINUTE_MS,
        },
      ],
    },
  }));
  await openNetwork(transport, HOUR_MS);
  await layoutChart("history-chart-plot");
  await startRing(transport, 1);
  await screen.findByRole("note", { name: PAUSE_EXPLANATION });
  await chartAction("decrement");
  expect(networkChart()).toHaveAccessibilityValue({
    text: reading(EDGE, RING, 30_000),
  });
  const sweeps = () =>
    screen.queryAllByTestId("chart-sweep", { includeHiddenElements: true });
  expect(sweeps()).toHaveLength(2);
  expect(sweeps()[0]?.parent).toHaveStyle({ width: `${100 * (59 / 120)}%` });
  expect(sweeps()[1]?.parent).toHaveStyle({ left: `${100 * (79 / 120)}%` });
  await act(() =>
    overlay.resolve({
      status: "error",
      error: { kind: "remote_unsupported", message: "No overlay" },
    })
  );
  await waitFor(() => expect(sweeps()).toHaveLength(0));
  expect(
    screen.getByRole("note", { name: PAUSE_EXPLANATION })
  ).toBeOnTheScreen();
});

test("a stored bar half inside a gap keeps its measured rate beside the gap band", async () => {
  const transport = createMockTransport({ autoTick: false, historyRows: 0 });
  const first = MODULE_TEST_NOW - 15 * MINUTE_MS;
  const partial = first + MINUTE_MS;
  jest.spyOn(transport, "hostHistory").mockResolvedValue({
    status: "ok",
    data: {
      tier: "m1",
      bucket_ms: MINUTE_MS,
      complete_to_ms: MODULE_TEST_NOW,
      series: TOTALS.map((key) => {
        const avg = key.metric === "net.tx_total" ? STORED.tx : STORED.rx;
        return {
          key,
          hold_ms: 0,
          points: [first, partial].map((t) => ({ t, avg, min: avg, max: avg })),
        };
      }),
      // The gap covers the second half of the `partial` bar and the one after it.
      gaps: [
        {
          start_ms: partial + 30 * SECOND,
          end_ms: partial + 2 * MINUTE_MS,
          module: "network",
          reason: "paused",
        },
      ],
      events: [],
      stats: [],
      clamped: [],
    },
  });
  await openNetwork(transport, 15 * MINUTE_MS);
  // The gap band draws only once the plot has a width.
  await layoutChart("history-chart-plot", 270);
  expect(
    await screen.findByRole("note", { name: /paused/i })
  ).toBeOnTheScreen();

  await chartAction("increment", 2);
  expect(networkChart()).toHaveAccessibilityValue({
    text: reading(partial, STORED, MINUTE_MS),
  });
  await chartAction("increment");
  expect(networkChart()).toHaveAccessibilityValue({
    text: `${formatHistoryTime(partial + MINUTE_MS, false)}, 1 min avg, ${PAUSE_EXPLANATION}`,
  });
});

test("the Network chart is 193 points tall and its scrub time keeps fixed-width digits", async () => {
  const transport = createMockTransport({ autoTick: false, historyRows: 0 });
  storeHistory(transport);
  await openNetwork(transport, 15 * MINUTE_MS);
  await startRing(transport, 900);

  expect(networkChart()).toHaveStyle({ height: 193 });
  await chartAction("activate");
  expect(screen.getByText(formatHistoryTime(EDGE, false))).toHaveStyle({
    fontVariant: ["tabular-nums"],
  });
});
