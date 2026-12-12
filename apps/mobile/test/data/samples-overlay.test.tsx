/**
 * The module chart's 1 Hz head (D-165): buckets before the phone's first ring row read the
 * host's recent raw samples, asked once per open, and fall back to history where the host
 * sent none or is too old to send them.
 */
import "react-native-gesture-handler/jestSetup";

import { brushBucketMs } from "@core/brush";
import { MIRROR_MAX_BARS, mirrorBucketMs } from "@core/chart-buckets";
import {
  formatHistoryTime,
  formatPercent,
  formatRate,
  resolutionLabel,
} from "@core/format";
import {
  type HostHistoryPage,
  type HostHistoryRequest,
  type HostId,
  RING_MAX_ROWS,
} from "@core/generated/types";
import { MOCK_HOST_ID } from "@core/mock/fixtures";
import { createMockTransport, type MockTransport } from "@core/mock-transport";
import { CPU_HERO } from "@core/module-hero";
import { DAY_MS, HOUR_MS, MINUTE_MS } from "@core/time-grid";
import { afterEach, expect, jest, test } from "@jest/globals";
import { mockAppState } from "@test/helpers/mock-app-state";
import {
  layoutChart,
  MODULE_TEST_NOW,
  openModule,
  selectMoreRange,
  setModuleClock,
  waitForLiveSubscriber,
} from "@test/helpers/module-screen";
import { renderWithProviders } from "@test/render";
import { act, fireEvent, screen, waitFor } from "@testing-library/react-native";
import { ExpoRoot } from "expo-router";
import { getMockContext } from "expo-router/testing-library";
import { Profiler, useState } from "react";
import { Pressable } from "react-native";
import { type ModuleRead, useHistoryRange } from "@/data/history";
import { useHostLiveSubscription } from "@/data/live";
import { useModuleSeries } from "@/data/module-series";
import { useRingBuckets } from "@/data/ring-buckets";
import {
  overlayBuckets,
  toSamplesOverlay,
  useSamplesOverlay,
} from "@/data/samples-overlay";
import { SeriesChart } from "@/module/series-chart";
import { Text } from "@/ui/text";

afterEach(() => {
  jest.useRealTimers();
});

const SECOND = 1000;
/** The mock ring's newest row: the host has sampled at 1 Hz for nearly 15 minutes before. */
const EDGE = MODULE_TEST_NOW;
const HOST_RING_ROWS = 880;
/** The host ring's oldest row, 20 buckets into a 15-minute window, so a test reaches it in few steps. */
const HOST_OLDEST_ROW = EDGE - (HOST_RING_ROWS - 1) * SECOND;
/** Steps from the window's oldest bucket forward to the host ring's oldest row. */
const OLDEST_TO_HOST_ROW = (HOST_OLDEST_ROW - (EDGE - 899 * SECOND)) / SECOND;
/**
 * The phone's first ring row: its stream backfills the host's last two minutes, and the
 * older ones only after the first frame, which these tests never send unless they tick.
 */
const FIRST_PHONE_ROW = EDGE - 2 * MINUTE_MS;
/** Stored history values, distinct from anything the mock ring measures. */
const STORED: Record<string, number> = {
  "cpu.total": 77,
  "cpu.system": 7,
  "net.rx_total": 9_000_000,
  "net.tx_total": 300_000,
};
const NETWORK_SUBJECT =
  "Network history, upload above the line, download below";

/** Stored history over the request, one bucket per requested point, at `STORED`. */
function storedReply(request: HostHistoryRequest): HostHistoryPage {
  const toMs = request.to_ms ?? request.from_ms;
  const bucketMs = Math.ceil((toMs - request.from_ms) / request.max_points);
  return {
    tier: "live1s",
    bucket_ms: bucketMs,
    complete_to_ms: toMs,
    series: request.series.map((key) => {
      const avg = STORED[key.metric] ?? 0;
      return {
        key,
        hold_ms: bucketMs,
        points: Array.from({ length: request.max_points }, (_, i) => ({
          t: request.from_ms + i * bucketMs,
          avg,
          min: avg,
          max: avg,
        })),
      };
    }),
    stats: [],
    events: [],
    gaps: [],
    clamped: [],
  };
}

/** A host nearly 15 minutes into its ring, its module reads answered from `STORED`. */
function hostWithRing(scenarios: string[] = []) {
  const transport = createMockTransport({
    autoTick: false,
    historyRows: HOST_RING_ROWS,
    scenarios: scenarios as never,
  });
  const original = transport.hostHistory.bind(transport);
  jest
    .spyOn(transport, "hostHistory")
    .mockImplementation(async (request) =>
      request.events_for === "cpu" || request.events_for === "network"
        ? { status: "ok", data: storedReply(request) }
        : original(request)
    );
  return transport;
}

/** What the mock host's ring measured for `metric`, by timestamp, read before the page opens. */
async function hostRingValues(transport: MockTransport, metric: string) {
  const reply = await transport.recentSamples({
    host: MOCK_HOST_ID,
    series: [{ metric, labels: [] }],
    since_ms: 0,
  });
  if (reply.status === "error") throw new Error(reply.error.kind);
  const values = new Map<number, number | null>();
  for (const run of reply.data.series[0]?.runs ?? []) {
    run.values.forEach((value, i) => {
      values.set(run.start_ms + i * run.interval_ms, value);
    });
  }
  return values;
}

function chart(name: string) {
  return screen.getByRole("adjustable", { name });
}

async function chartAction(name: string, actionName: string, times = 1) {
  for (let i = 0; i < times; i++) {
    await fireEvent(chart(name), "accessibilityAction", {
      nativeEvent: { actionName },
    });
  }
}

/** Selects the window's oldest bucket, then steps `forward` buckets newer. */
async function readFromOldest(name: string, forward: number) {
  await chartAction(name, "increment");
  await chartAction(name, "increment", forward);
}

/** Pins the newest bucket, then steps `back` buckets older. */
async function readFromNewest(name: string, back: number) {
  await chartAction(name, "activate");
  await chartAction(name, "decrement", back);
}

function cpuText(tMs: number, total: number, system: number) {
  // These charts draw 1 s ring buckets, so the readout names that width as the desktop hover does.
  return `${formatHistoryTime(tMs, false)}, 1 s avg, Total: ${formatPercent(total)}, System: ${formatPercent(system)}`;
}

/** Opens a module page on the local mock host and waits for its live stream and history. */
async function openPage(transport: MockTransport, module: string) {
  await openModule(transport, module);
  await layoutChart();
  await waitForLiveSubscriber(transport);
  await waitFor(() =>
    expect(transport.hostHistory).toHaveBeenCalledWith(
      expect.objectContaining({ events_for: module })
    )
  );
  await act(() => jest.advanceTimersByTimeAsync(0));
}

/** The window start a request asked from, to within the host clock's sub-second drift. */
function expectSinceNear(sinceMs: number | undefined, expectedMs: number) {
  expect(Math.abs((sinceMs ?? Number.NaN) - expectedMs)).toBeLessThan(SECOND);
}

async function choose1Hour() {
  await fireEvent.press(
    await screen.findByRole("tab", { name: "1h, History range" })
  );
}

async function tick(transport: MockTransport) {
  await act(() => jest.advanceTimersByTimeAsync(SECOND));
  await act(() => transport.tick());
}

test("a 15-minute CPU chart opened 15 minutes into the host's ring draws its 1 s samples before the phone's first row", async () => {
  setModuleClock();
  const transport = hostWithRing();
  const total = await hostRingValues(transport, "cpu.total");
  const system = await hostRingValues(transport, "cpu.system");
  await openPage(transport, "cpu");

  const measuredText = (tMs: number) => {
    const measured = [total.get(tMs), system.get(tMs)];
    expect(measured).toEqual([expect.any(Number), expect.any(Number)]);
    return cpuText(tMs, measured[0] as number, measured[1] as number);
  };

  // The bucket just before the phone's first row is checked without 121 chart steps
  // in "the overlay draws on the chart but never enters the live ring".
  // Before the host's ring began, the head is still stored history.
  await readFromOldest("CPU history", 0);
  expect(chart("CPU history")).toHaveAccessibilityValue({
    text: cpuText(EDGE - 899 * SECOND, 77, 7),
  });
  // The host's oldest row.
  await chartAction("CPU history", "increment", OLDEST_TO_HOST_ROW);
  expect(chart("CPU history")).toHaveAccessibilityValue({
    text: measuredText(HOST_OLDEST_ROW),
  });
});

test("a host too old to send recent samples keeps the history head, with no notice or log", async () => {
  setModuleClock();
  const transport = hostWithRing(["phone-old-host"]);
  const asked = jest.spyOn(transport, "recentSamples");
  const warn = jest.spyOn(console, "warn");
  await openPage(transport, "cpu");

  await readFromOldest("CPU history", OLDEST_TO_HOST_ROW);
  expect(chart("CPU history")).toHaveAccessibilityValue({
    text: cpuText(HOST_OLDEST_ROW, 77, 7),
  });
  expect(asked).toHaveBeenCalledTimes(1);
  expect(await asked.mock.results[0]?.value).toMatchObject({
    status: "error",
    error: { kind: "remote_unsupported" },
  });
  expect(screen.queryByRole("alert")).not.toBeOnTheScreen();
  expect(screen.queryByText(/Update StatGlass/)).not.toBeOnTheScreen();
  expect(
    warn.mock.calls.filter(([line]) => String(line).includes("overlay"))
  ).toEqual([]);
});

test("a failed recent-samples read keeps the history head and is logged with host and module", async () => {
  setModuleClock();
  const transport = hostWithRing();
  jest.spyOn(transport, "recentSamples").mockResolvedValue({
    status: "error",
    error: { kind: "remote_busy", message: "Host is busy" },
  });
  const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
  await openPage(transport, "cpu");

  await readFromOldest("CPU history", OLDEST_TO_HOST_ROW);
  expect(chart("CPU history")).toHaveAccessibilityValue({
    text: cpuText(HOST_OLDEST_ROW, 77, 7),
  });
  expect(screen.queryByRole("alert")).not.toBeOnTheScreen();
  expect(warn).toHaveBeenCalledWith(
    `[samples overlay] cpu on ${MOCK_HOST_ID}: keeping the history head`,
    expect.objectContaining({ message: "remote_busy: Host is busy" })
  );
});

test("the CPU page asks once per open and window, never per tick", async () => {
  setModuleClock();
  const transport = hostWithRing();
  const asked = jest.spyOn(transport, "recentSamples");
  await openPage(transport, "cpu");
  for (let i = 0; i < 3; i++) await tick(transport);

  expect(asked.mock.calls).toEqual([
    [
      {
        host: MOCK_HOST_ID,
        series: CPU_HERO.keys.map((metric) => ({ metric, labels: [] })),
        since_ms: EDGE - 15 * MINUTE_MS,
      },
    ],
  ]);

  const choseAt = Date.now();
  await choose1Hour();
  await tick(transport);
  expect(asked).toHaveBeenCalledTimes(2);
  expectSinceNear(asked.mock.calls[1]?.[0].since_ms, choseAt - HOUR_MS);
});

test("a 7-day CPU chart draws history and never asks for recent samples", async () => {
  setModuleClock();
  const transport = hostWithRing();
  const asked = jest.spyOn(transport, "recentSamples");
  await openPage(transport, "cpu");
  await selectMoreRange("Last 7 days");
  asked.mockClear();
  await tick(transport);
  expect(asked).not.toHaveBeenCalled();
});

test("the Network page's mirror bars before the phone's first row average the host's samples", async () => {
  setModuleClock();
  const transport = hostWithRing();
  const rx = await hostRingValues(transport, "net.rx_total");
  const tx = await hostRingValues(transport, "net.tx_total");
  await openPage(transport, "network");
  const bucketMs = brushBucketMs(
    mirrorBucketMs(15 * MINUTE_MS, SECOND, MIRROR_MAX_BARS),
    SECOND
  );

  const startMs = FIRST_PHONE_ROW - bucketMs;
  const mean = (values: Map<number, number | null>) => {
    const inBar = [...values]
      .filter(([t, v]) => t >= startMs && t < startMs + bucketMs && v !== null)
      .map(([, v]) => v as number);
    // The mock samples network rates less often than once a second.
    expect(inBar.length).toBeGreaterThan(0);
    return inBar.reduce((sum, v) => sum + v, 0) / inBar.length;
  };
  await readFromNewest(NETWORK_SUBJECT, (EDGE - startMs) / bucketMs);
  expect(chart(NETWORK_SUBJECT)).toHaveAccessibilityValue({
    text: `${formatHistoryTime(startMs, false)}, ${resolutionLabel(bucketMs)}, Upload ${formatRate(mean(tx))}, Download ${formatRate(mean(rx))}`,
  });
});

const CPU_READ: ModuleRead = {
  module: "cpu",
  selection: [{ metric: "cpu.total", labels: [] }],
  gridKeys: ["cpu.total"],
};
const HEAD_BUCKET = FIRST_PHONE_ROW - SECOND;

/** A CPU chart beside another reader of the same live ring, which never sees the overlay. */
function ChartBesideRing() {
  useHostLiveSubscription(MOCK_HOST_ID);
  const range = useHistoryRange(15 * MINUTE_MS, 0);
  const series = useModuleSeries(MOCK_HOST_ID, CPU_READ, range, 300, true);
  const ring = useRingBuckets(MOCK_HOST_ID, ["cpu.total"], SECOND, 900);
  const ringRows = ring.values["cpu.total"]?.filter((v) => v !== null).length;
  return (
    <>
      <Text variant="body">{`ring rows ${ringRows ?? 0}`}</Text>
      <SeriesChart
        series={series}
        render={({ grid, source }) => {
          const values = grid?.values["cpu.total"] ?? [];
          const head =
            values[values.length - 1 - (EDGE - HEAD_BUCKET) / SECOND];
          return <Text variant="body">{`${source} head ${head}`}</Text>;
        }}
      />
    </>
  );
}

test("the overlay draws on the chart but never enters the live ring", async () => {
  setModuleClock();
  const transport = hostWithRing();
  const total = await hostRingValues(transport, "cpu.total");
  await renderWithProviders(
    <ExpoRoot
      context={getMockContext({ index: ChartBesideRing })}
      location="/"
    />,
    { transport }
  );

  expect(
    await screen.findByText(`ring head ${total.get(HEAD_BUCKET)}`)
  ).toBeOnTheScreen();
  expect(screen.getByText("ring rows 121")).toBeOnTheScreen();
});

/** Shows what `useSamplesOverlay` holds for a host the test can switch. */
function OverlayProbe() {
  const [host, setHost] = useState<HostId>(MOCK_HOST_ID);
  const range = useHistoryRange(15 * MINUTE_MS, 0);
  const overlay = useSamplesOverlay(host, ["cpu.total"], range, {
    enabled: true,
    module: "cpu",
  });
  const runs = overlay?.["cpu.total"]?.length ?? 0;
  return (
    <>
      <Text variant="body">
        {overlay === null ? "no overlay" : `${host}: ${runs} runs`}
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Other host"
        onPress={() => setHost("other-host")}
      />
    </>
  );
}

test("a host change asks again for the new host, and a return to the foreground asks once more", async () => {
  jest.useFakeTimers({ now: MODULE_TEST_NOW });
  const setAppState = mockAppState();
  const transport = hostWithRing();
  const asked = jest.spyOn(transport, "recentSamples");
  await renderWithProviders(
    <ExpoRoot context={getMockContext({ index: OverlayProbe })} location="/" />,
    { transport }
  );
  expect(await screen.findByText(`${MOCK_HOST_ID}: 1 runs`)).toBeOnTheScreen();

  await fireEvent.press(screen.getByRole("button", { name: "Other host" }));
  expect(await screen.findByText("other-host: 1 runs")).toBeOnTheScreen();
  expect(asked.mock.calls.map(([request]) => request.host)).toEqual([
    MOCK_HOST_ID,
    "other-host",
  ]);

  await setAppState("background");
  await act(() => jest.advanceTimersByTimeAsync(MINUTE_MS));
  await setAppState("active");
  await act(() => jest.advanceTimersByTimeAsync(SECOND));
  expect(asked).toHaveBeenCalledTimes(3);
  expect(asked).toHaveBeenLastCalledWith(
    expect.objectContaining({ host: "other-host" })
  );
  expectSinceNear(
    asked.mock.calls[2]?.[0].since_ms,
    EDGE + MINUTE_MS - 15 * MINUTE_MS
  );
});

const LAYOUT = 42;
let chartCommits = 0;
const countChartCommit = () => {
  chartCommits += 1;
};

/** A 7-day CPU chart, profiled: it draws history, so a live tick has nothing to change. */
function WeekChart() {
  useHostLiveSubscription(MOCK_HOST_ID);
  const range = useHistoryRange(7 * DAY_MS, 0);
  const series = useModuleSeries(MOCK_HOST_ID, CPU_READ, range, 300, true);
  return (
    <Profiler id="chart" onRender={countChartCommit}>
      <SeriesChart
        series={series}
        render={({ source }) => <Text variant="body">{source}</Text>}
      />
    </Profiler>
  );
}

/** A frame one second after `tsMs`'s row, which drops a full ring's oldest row. */
async function pushFrame(transport: MockTransport, tsMs: number) {
  await act(() => jest.advanceTimersByTimeAsync(SECOND));
  await act(() =>
    transport.push({
      kind: "frame",
      ts_ms: tsMs,
      layout_no: LAYOUT,
      timeline: 0,
      values: [20],
      held: [20],
    })
  );
}

test("a 7-day chart does not re-render as a full ring's first row moves on each tick", async () => {
  setModuleClock();
  const transport = createMockTransport({ autoTick: false, historyRows: 0 });
  await renderWithProviders(
    <ExpoRoot context={getMockContext({ index: WeekChart })} location="/" />,
    { transport }
  );
  await waitForLiveSubscriber(transport);
  await act(() => {
    transport.push({
      kind: "status",
      interval_ms: SECOND,
      frame_period_ms: SECOND,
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
      series: [{ metric: "cpu.total", labels: [] }],
      kinds: ["gauge"],
    });
    transport.push({
      kind: "backfill",
      layout_no: LAYOUT,
      timeline: 0,
      interval_ms: SECOND,
      start_ms: EDGE - (RING_MAX_ROWS - 1) * SECOND,
      holds_ms: [SECOND],
      rows: Array.from({ length: RING_MAX_ROWS }, () => [20]),
    });
  });
  expect(await screen.findByText("history")).toBeOnTheScreen();
  await pushFrame(transport, EDGE + SECOND);

  chartCommits = 0;
  for (let i = 2; i <= 4; i++) await pushFrame(transport, EDGE + i * SECOND);
  expect(chartCommits).toBe(0);
});

test("an empty answer leaves the history head", async () => {
  setModuleClock();
  const transport = hostWithRing();
  jest
    .spyOn(transport, "recentSamples")
    .mockResolvedValue({ status: "ok", data: { series: [] } });
  await openPage(transport, "cpu");

  await readFromOldest("CPU history", OLDEST_TO_HOST_ROW);
  expect(chart("CPU history")).toHaveAccessibilityValue({
    text: cpuText(HOST_OLDEST_ROW, 77, 7),
  });
});

test("runs with no usable interval or out of order are skipped, and other series ignored", () => {
  const overlay = toSamplesOverlay(
    {
      series: [
        {
          key: { metric: "cpu.total", labels: [] },
          runs: [
            { start_ms: 10_000, interval_ms: 1000, values: [1, 2] },
            { start_ms: 12_000, interval_ms: 0, values: [50] },
            { start_ms: 11_000, interval_ms: 1000, values: [60] },
            { start_ms: 14_000, interval_ms: -1000, values: [70] },
            { start_ms: 20_000, interval_ms: 2000, values: [3, null] },
          ],
        },
        {
          key: { metric: "cpu.system", labels: [] },
          runs: [{ start_ms: 10_000, interval_ms: 1000, values: [9] }],
        },
      ],
    },
    ["cpu.total"]
  );
  expect(overlay).toEqual({
    "cpu.total": [
      { startMs: 10_000, intervalMs: 1000, values: [1, 2] },
      { startMs: 20_000, intervalMs: 2000, values: [3, null] },
    ],
  });
});

test("bucket averages place each sample at its own run's interval and skip nulls", () => {
  const buckets = overlayBuckets(
    {
      "cpu.total": [
        // 2 s samples at 0, 2, 4, 6, 8 s, then 10 s samples at 10, 20 and 30 s.
        { startMs: 0, intervalMs: 2000, values: [10, 20, null, 30, 40] },
        { startMs: 10_000, intervalMs: 10_000, values: [50, null, 70] },
      ],
    },
    10_000
  );
  expect(buckets).toEqual({
    "cpu.total": new Map([
      [0, 25],
      [1, 50],
      [3, 70],
    ]),
  });
});
