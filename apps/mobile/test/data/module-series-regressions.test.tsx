import "react-native-gesture-handler/jestSetup";

import { formatHistoryTime, formatPercent } from "@core/format";
import type {
  HostHistoryPage,
  HostHistoryRequest,
  HostId,
  LiveMsg,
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
  setModuleClock,
  waitForLiveSubscriber,
} from "@test/helpers/module-screen";
import { renderWithProviders } from "@test/render";
import { act, fireEvent, screen } from "@testing-library/react-native";
import { ExpoRoot } from "expo-router";
import { getMockContext } from "expo-router/testing-library";
import { Profiler, useState } from "react";
import { AccessibilityInfo, Pressable, View } from "react-native";
import * as Reanimated from "react-native-reanimated";
import { type ModuleRead, useHistoryRange } from "@/data/history";
import { useHostLiveSubscription } from "@/data/live";
import { type SeriesGrid, useModuleSeries } from "@/data/module-series";
import { useRingBuckets } from "@/data/ring-buckets";
import { ModuleChart } from "@/module/module-chart";
import { SeriesChart } from "@/module/series-chart";
import { motionDurations } from "@/theme.generated";
import { Text } from "@/ui/text";

afterEach(() => {
  jest.useRealTimers();
});

const KEYS = ["cpu.total", "cpu.system"] as const;
const LAYOUT = 42;
const SECOND = 1000;
/** The newest backfilled ring row, on the fake clock's minute. */
const EDGE = MODULE_TEST_NOW;
/** What stored history holds for CPU total and system, distinct from any ring value. */
const STORED = { "cpu.total": 77, "cpu.system": 7 };

type Row = readonly [number | null, number | null];

function push(transport: MockTransport, msg: LiveMsg) {
  return act(() => transport.push(msg));
}

/** A 1 s host whose ring holds `rows` ending at `endMs`; a null row is a gap. */
async function startRing(
  transport: MockTransport,
  rows: readonly Row[],
  endMs = EDGE
) {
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
      series: KEYS.map((metric) => ({ metric, labels: [] })),
      kinds: ["gauge", "gauge"],
    });
    if (rows.length === 0) return;
    transport.push({
      kind: "backfill",
      layout_no: LAYOUT,
      timeline: 0,
      interval_ms: SECOND,
      start_ms: endMs - (rows.length - 1) * SECOND,
      holds_ms: KEYS.map(() => SECOND),
      rows: rows.map((row) => [...row]),
    });
  });
}

/** One tick one second after the last; compact demand sends `held` with no raw `values`. */
async function tick(
  transport: MockTransport,
  tsMs: number,
  row: Row,
  { compact = false } = {}
) {
  await act(() => jest.advanceTimersByTimeAsync(SECOND));
  await push(transport, {
    kind: "frame",
    ts_ms: tsMs,
    layout_no: LAYOUT,
    timeline: 0,
    values: compact ? [null, null] : [...row],
    held: [...row],
  });
}

function rows(count: number, row: Row): Row[] {
  return Array.from({ length: count }, () => row);
}

/** Stored history over the request, one bucket per requested point, at `STORED`. */
function storedReply(request: HostHistoryRequest): HostHistoryPage {
  const toMs = request.to_ms ?? request.from_ms;
  const bucketMs = Math.ceil((toMs - request.from_ms) / request.max_points);
  const starts = Array.from(
    { length: request.max_points },
    (_, i) => request.from_ms + i * bucketMs
  );
  return {
    tier: "live1s",
    bucket_ms: bucketMs,
    complete_to_ms: toMs,
    series: request.series.map((key) => {
      const avg = STORED[key.metric as keyof typeof STORED] ?? 0;
      return {
        key,
        hold_ms: bucketMs,
        points: starts.map((t) => ({ t, avg, min: avg, max: avg })),
      };
    }),
    stats: [],
    events: [],
    gaps: [],
    clamped: [],
  };
}

/** Answer the CPU chart's read from `storedReply`; other reads go to the mock. */
function storeHistory(transport: MockTransport) {
  const original = transport.hostHistory.bind(transport);
  return jest
    .spyOn(transport, "hostHistory")
    .mockImplementation(async (request) =>
      request.events_for === "cpu"
        ? { status: "ok", data: storedReply(request) }
        : original(request)
    );
}

function cpuChart() {
  return screen.getByRole("adjustable", { name: "CPU history" });
}

async function chartAction(actionName: string, times = 1) {
  for (let i = 0; i < times; i++) {
    await fireEvent(cpuChart(), "accessibilityAction", {
      nativeEvent: { actionName },
    });
  }
}

/** What VoiceOver reads at a bucket starting at `tMs`; null is a bucket with no samples. */
function expectReading(
  tMs: number,
  total: number | null,
  system: number | null,
  resolution = "1 s avg"
) {
  const time = formatHistoryTime(tMs, false);
  if (total === null && system === null) {
    expect(cpuChart()).toHaveAccessibilityValue({
      text: `${time}, ${resolution}, No samples`,
    });
    return;
  }
  const figure = (value: number | null) =>
    value === null ? "No samples" : formatPercent(value);
  expect(cpuChart()).toHaveAccessibilityValue({
    text: `${time}, ${resolution}, Total: ${figure(total)}, System: ${figure(system)}`,
  });
}

/** Pin the newest bucket, then step `back` buckets older. */
async function readFromNewest(back = 0) {
  await chartAction("activate");
  await chartAction("decrement", back);
}

async function clearPin() {
  await chartAction("activate");
}

const CPU_READ: ModuleRead = {
  module: "cpu",
  selection: CPU_HERO.keys.map((metric) => ({ metric, labels: [] })),
  gridKeys: CPU_HERO.keys,
};

function cpuLines(grid: SeriesGrid | null) {
  return CPU_HERO.lines(grid?.values ?? {}).map((line) => ({
    ...line,
    label: line.key === "cpu.total" ? "Total" : "System",
  }));
}

/** Which profiled subtrees committed, in order: "stats" (a page sibling) or "chart". */
let commits: string[] = [];
const recordCommit = (id: string) => {
  commits.push(id);
};

/** Stands in for a page's stats: reads only what `useModuleSeries` returns. */
function StatsProbe({ settled }: { settled: boolean }) {
  return (
    <Text variant="body">
      {settled ? "History settled" : "Reading history"}
    </Text>
  );
}

/**
 * A CPU module page reduced to its chart: `useModuleSeries` at page level, the chart
 * drawn through `SeriesChart` with the real `ModuleChart`, and a sibling stats block.
 */
function CpuSeriesPage() {
  useHostLiveSubscription(MOCK_HOST_ID);
  const [windowMs, setWindowMs] = useState(15 * MINUTE_MS);
  const [width, setWidth] = useState<number | null>(null);
  const range = useHistoryRange(windowMs, 0);
  const series = useModuleSeries(MOCK_HOST_ID, CPU_READ, range, width, true);
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="1 hour"
        onPress={() => setWindowMs(HOUR_MS)}
      />
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="7 days"
        onPress={() => setWindowMs(7 * DAY_MS)}
      />
      <Profiler id="stats" onRender={recordCommit}>
        <StatsProbe settled={!series.isPending} />
      </Profiler>
      <View
        testID="history-plot-layout"
        onLayout={({ nativeEvent }) => setWidth(nativeEvent.layout.width)}
      >
        <Profiler id="chart" onRender={recordCommit}>
          <SeriesChart
            series={series}
            hostName="Studio"
            render={(view) => (
              <ModuleChart
                key={windowMs}
                series={cpuLines(view.grid)}
                gaps={series.data?.gaps ?? []}
                ceiling={100}
                format={formatPercent}
                range={view.displayedRange}
                nowMs={Math.max(view.displayedRange.toMs, range.toMs)}
                events={series.events ?? []}
                clockOffsetMs={0}
                height={220}
                accent="cpu"
                module="cpu"
                label="CPU history"
                grid={view.grid}
                loading={view.loading}
              />
            )}
          />
        </Profiler>
      </View>
    </>
  );
}

async function mountCpu(transport: MockTransport, windowButton?: string) {
  commits = [];
  await renderWithProviders(
    <ExpoRoot context={routes(CpuSeriesPage)} location="/" />,
    { transport }
  );
  if (windowButton)
    await fireEvent.press(
      await screen.findByRole("button", { name: windowButton })
    );
  await layoutChart();
}

async function openCpu(transport: MockTransport, windowButton?: string) {
  await mountCpu(transport, windowButton);
  await screen.findByText("History settled");
}

test.each(["stored", "empty", "failed"])(
  "a live hour stays scrubbable while history loads and settles (%s)",
  async (reply) => {
    setModuleClock();
    jest
      .spyOn(AccessibilityInfo, "isReduceMotionEnabled")
      .mockResolvedValue(false);
    const transport = createMockTransport({ autoTick: false, historyRows: 0 });
    const release = Promise.withResolvers<void>();
    jest.spyOn(transport, "hostHistory").mockImplementation(async (request) => {
      await release.promise;
      if (reply === "failed")
        return {
          status: "error",
          error: { kind: "remote_unreachable", message: "Disconnected" },
        };
      const data = storedReply(request);
      if (reply === "empty") data.series = [];
      return { status: "ok", data };
    });
    await mountCpu(transport, "1 hour");
    await layoutChart("history-chart-plot");
    await startRing(transport, [[20, 5]]);
    await act(() => jest.advanceTimersByTimeAsync(motionDurations.sweep));
    await chartAction("decrement");
    expectReading(EDGE, 20, 5, "5 s avg");
    expect(cpuChart()).not.toBeBusy();
    expect(cpuChart()).toBeEnabled();
    if (reply === "failed") await chartAction("activate");
    const decorative = { includeHiddenElements: true };
    expect(screen.getByTestId("chart-sweep", decorative).parent).toHaveStyle({
      width: `${100 * (719 / 720)}%`,
    });
    expect(screen.getByText("Loading history", decorative)).toBeOnTheScreen();
    const timing = jest.spyOn(Reanimated, "withTiming");
    await act(() => release.resolve());
    await screen.findByText("History settled");
    expect(screen.queryByTestId("chart-sweep", decorative)).toBeNull();
    expect(cpuChart()).not.toBeBusy();
    expectReading(EDGE, 20, 5, "5 s avg");
    await chartAction("decrement");
    if (reply === "stored") {
      expectReading(EDGE - 5000, 77, 7, "5 s avg");
      expect(timing).toHaveBeenCalledWith(
        0,
        expect.objectContaining({ duration: motionDurations.wipe })
      );
    } else expectReading(EDGE - 5000, null, null, "5 s avg");
  }
);

test("a 15-minute CPU chart draws 900 one-second ring points after ticks, with history before the ring", async () => {
  setModuleClock();
  const transport = createMockTransport({ autoTick: false, historyRows: 0 });
  const history = storeHistory(transport);
  await openCpu(transport);
  await startRing(transport, rows(300, [20, 5]));
  await tick(transport, EDGE + SECOND, [30, 6]);
  await tick(transport, EDGE + 2 * SECOND, [30, 6]);

  const newest = EDGE + 2 * SECOND;
  await readFromNewest();
  expectReading(newest, 30, 6);
  await chartAction("decrement");
  expectReading(newest - SECOND, 30, 6);
  await clearPin();
  await chartAction("increment");
  expectReading(newest - 899 * SECOND, 77, 7);
  expect(history).toHaveBeenCalledWith(
    expect.objectContaining({ events_for: "cpu", max_points: 500 })
  );
});

test("a one-hour CPU chart averages the ring into 720 five-second buckets", async () => {
  setModuleClock();
  const transport = createMockTransport({ autoTick: false, historyRows: 0 });
  storeHistory(transport);
  await openCpu(transport, "1 hour");
  await startRing(transport, rows(300, [20, 5]));
  for (let i = 1; i <= 4; i++)
    await tick(transport, EDGE + i * SECOND, [40, 5]);

  // The bucket [EDGE, EDGE + 5 s) holds the 20 at EDGE and four 40s.
  await readFromNewest();
  expectReading(EDGE, 36, 5, "5 s avg");
  await chartAction("decrement");
  expectReading(EDGE - 5 * SECOND, 20, 5, "5 s avg");
  await clearPin();
  await chartAction("increment");
  expectReading(EDGE - 719 * 5 * SECOND, 77, 7, "5 s avg");
});

test("a 7-day CPU chart draws stored history even with a full ring", async () => {
  setModuleClock();
  const transport = createMockTransport({ autoTick: false, historyRows: 0 });
  const history = storeHistory(transport);
  await openCpu(transport, "7 days");
  await startRing(transport, rows(300, [20, 5]));
  await tick(transport, EDGE + SECOND, [30, 6]);

  await readFromNewest();
  expect(cpuChart()).toHaveAccessibilityValue({
    text: /Total: 77%, System: 7%$/,
  });
  expect(history).toHaveBeenLastCalledWith(
    expect.objectContaining({ events_for: "cpu", max_points: 500 })
  );
});

test("compact frames draw stored history until full frames bring raw rows", async () => {
  setModuleClock();
  const transport = createMockTransport({ autoTick: false, historyRows: 0 });
  storeHistory(transport);
  await openCpu(transport);
  await startRing(transport, []);
  for (let i = 1; i <= 3; i++)
    await tick(transport, EDGE + i * SECOND, [20, 5], { compact: true });

  await readFromNewest();
  expect(cpuChart()).toHaveAccessibilityValue({
    text: /Total: 77%, System: 7%$/,
  });
  expect(screen.queryByText("No samples in this range")).not.toBeOnTheScreen();
  await clearPin();

  await tick(transport, EDGE + 4 * SECOND, [30, 6]);
  await readFromNewest();
  expectReading(EDGE + 4 * SECOND, 30, 6);
});

test("buckets before the first ring row show history and later ones only the ring, gaps included", async () => {
  setModuleClock();
  const transport = createMockTransport({ autoTick: false, historyRows: 0 });
  storeHistory(transport);
  await openCpu(transport);
  // EDGE - 1 s is a gap: the samples either side are further apart than their hold.
  await startRing(transport, [
    [20, 5],
    [null, null],
    [21, 4],
  ]);

  await readFromNewest();
  expectReading(EDGE, 21, 4);
  await chartAction("decrement");
  expectReading(EDGE - SECOND, null, null);
  await chartAction("decrement");
  expectReading(EDGE - 2 * SECOND, 20, 5);
  await chartAction("decrement");
  expectReading(EDGE - 3 * SECOND, 77, 7);
});

test("a ring one row short of the window leaves only the oldest bucket to history", async () => {
  setModuleClock();
  const transport = createMockTransport({ autoTick: false, historyRows: 0 });
  storeHistory(transport);
  await openCpu(transport);
  await startRing(transport, rows(899, [20, 5]));

  await chartAction("increment");
  expectReading(EDGE - 899 * SECOND, 77, 7);
  await chartAction("increment");
  expectReading(EDGE - 898 * SECOND, 20, 5);
});

test("older ring rows arriving later replace the history head", async () => {
  setModuleClock();
  const transport = createMockTransport({ autoTick: false, historyRows: 0 });
  storeHistory(transport);
  await openCpu(transport);
  await startRing(transport, rows(3, [20, 5]));
  await readFromNewest(11);
  expectReading(EDGE - 11 * SECOND, 77, 7);
  await clearPin();

  await push(transport, {
    kind: "backfill_earlier",
    layout_no: LAYOUT,
    start_ms: EDGE - 12 * SECOND,
    interval_ms: SECOND,
    holds_ms: KEYS.map(() => SECOND),
    rows: [
      [40, 4],
      [40, 4],
      [40, 4],
    ],
  });
  await readFromNewest(11);
  expectReading(EDGE - 11 * SECOND, 40, 4);
});

test("a failed history read keeps drawing the live ring and explains missing history", async () => {
  setModuleClock();
  const transport = createMockTransport({ autoTick: false, historyRows: 0 });
  const original = transport.hostHistory.bind(transport);
  jest.spyOn(transport, "hostHistory").mockImplementation(async (request) =>
    request.events_for === "cpu"
      ? {
          status: "error",
          error: {
            kind: "remote_unsupported",
            message: "History is unsupported",
          },
        }
      : original(request)
  );
  await openCpu(transport);
  await startRing(transport, rows(300, [20, 5]));

  await readFromNewest();
  expectReading(EDGE, 20, 5);
  expect(screen.queryByRole("alert")).not.toBeOnTheScreen();
  expect(
    await screen.findByText("Update StatGlass on Studio to see history")
  ).toBeOnTheScreen();
  expect(screen.queryByText("Loading history…")).not.toBeOnTheScreen();
  expect(screen.queryByText("No samples in this range")).not.toBeOnTheScreen();
});

test("a failed history read is shown under the chart once history is its source", async () => {
  setModuleClock();
  const transport = createMockTransport({ autoTick: false, historyRows: 0 });
  const original = transport.hostHistory.bind(transport);
  jest.spyOn(transport, "hostHistory").mockImplementation(async (request) =>
    request.events_for === "cpu"
      ? {
          status: "error",
          error: {
            kind: "remote_unsupported",
            message: "History is unsupported",
          },
        }
      : original(request)
  );
  await openCpu(transport, "7 days");
  await startRing(transport, rows(300, [20, 5]));

  expect(
    await screen.findByText("Update StatGlass on Studio to see history")
  ).toBeOnTheScreen();
});

test("a live tick re-renders the chart but not the page's other sections", async () => {
  setModuleClock();
  const transport = createMockTransport({ autoTick: false, historyRows: 0 });
  storeHistory(transport);
  await openCpu(transport);
  await startRing(transport, rows(300, [20, 5]));

  commits = [];
  await tick(transport, EDGE + SECOND, [30, 6]);
  expect(commits).toContain("chart");
  expect(commits).not.toContain("stats");
  await readFromNewest();
  expectReading(EDGE + SECOND, 30, 6);
});

test("the ring chart keeps its rows through background and draws new ticks after foreground", async () => {
  jest.useFakeTimers({ now: MODULE_TEST_NOW });
  const setAppState = mockAppState();
  const transport = createMockTransport({ autoTick: false, historyRows: 0 });
  storeHistory(transport);
  await openCpu(transport);
  await startRing(transport, rows(300, [20, 5]));

  await setAppState("background");
  await setAppState("active");
  await readFromNewest();
  expectReading(EDGE, 20, 5);
  await clearPin();

  await waitForLiveSubscriber(transport);
  await tick(transport, EDGE + SECOND, [30, 6]);
  await readFromNewest();
  expectReading(EDGE + SECOND, 30, 6);
});

function routes(index: () => React.JSX.Element) {
  return getMockContext({ index });
}

function EmptyKeys() {
  useHostLiveSubscription(MOCK_HOST_ID);
  const range = useHistoryRange(15 * MINUTE_MS, 0);
  const series = useModuleSeries(
    MOCK_HOST_ID,
    {
      module: "cpu",
      selection: [{ metric: "cpu.total", labels: [] }],
      gridKeys: [],
    },
    range,
    300,
    true
  );
  return (
    <SeriesChart
      series={series}
      render={(view) => (
        <Text variant="body">{`${view.source} ${JSON.stringify(view.grid?.values ?? null)}`}</Text>
      )}
    />
  );
}

test("an empty key list reads history and draws an empty grid", async () => {
  setModuleClock();
  const transport = createMockTransport({ autoTick: false, historyRows: 0 });
  await renderWithProviders(
    <ExpoRoot context={routes(EmptyKeys)} location="/" />,
    { transport }
  );
  await startRing(transport, rows(300, [20, 5]));
  expect(await screen.findByText("history {}")).toBeOnTheScreen();
});

function RingProbe() {
  useHostLiveSubscription(MOCK_HOST_ID);
  const [host, setHost] = useState<HostId>(MOCK_HOST_ID);
  const [enabled, setEnabled] = useState(true);
  const ring = useRingBuckets(host, ["cpu.total"], SECOND, 3, { enabled });
  const drawn =
    ring.endMs === null
      ? "no rows"
      : `${ring.endMs}: ${ring.values["cpu.total"]?.join(",")}`;
  return (
    <>
      <Text variant="body">{drawn}</Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Disable"
        onPress={() => setEnabled(false)}
      />
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Other host"
        onPress={() => setHost("other-host")}
      />
    </>
  );
}

test.each([
  ["disabled", "Disable"],
  ["moved to a host with no rows", "Other host"],
])("ring buckets read nothing once %s", async (_case, button) => {
  setModuleClock();
  const transport = createMockTransport({ autoTick: false, historyRows: 0 });
  await renderWithProviders(
    <ExpoRoot context={routes(RingProbe)} location="/" />,
    { transport }
  );
  await startRing(transport, rows(3, [20, 5]));
  expect(await screen.findByText(`${EDGE}: 20,20,20`)).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole("button", { name: button }));
  expect(await screen.findByText("no rows")).toBeOnTheScreen();
});

function BadGrid({ bucketMs, count }: { bucketMs: number; count: number }) {
  useRingBuckets(MOCK_HOST_ID, ["cpu.total"], bucketMs, count);
  return null;
}

test.each([
  [0, 3],
  [Number.NaN, 3],
  [SECOND, 0],
])("ring buckets of %p ms × %p reject the grid", async (bucketMs, count) => {
  const transport = createMockTransport({ autoTick: false, historyRows: 0 });
  const log = jest.spyOn(console, "error").mockImplementation(() => {});
  try {
    await expect(
      renderWithProviders(<BadGrid bucketMs={bucketMs} count={count} />, {
        transport,
      })
    ).rejects.toThrow(RangeError);
  } finally {
    log.mockRestore();
  }
});
