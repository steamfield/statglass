import "react-native-gesture-handler/jestSetup";

import { MOCK_HOST_ID } from "@core/mock/fixtures";
import { createMockTransport } from "@core/mock-transport";
import { MINUTE_MS } from "@core/time-grid";
import { afterEach, expect, jest, test } from "@jest/globals";
import {
  chartAction,
  clearPin,
  commits,
  cpuChart,
  EDGE,
  expectReading,
  KEYS,
  LAYOUT,
  mountCpu,
  openCpu,
  push,
  readFromNewest,
  routes,
  rows,
  SECOND,
  STORED,
  startRing,
  storeHistory,
  tick,
} from "@test/helpers/cpu-series";
import { storedReply } from "@test/helpers/history-replies";
import { mockAppState } from "@test/helpers/mock-app-state";
import {
  layoutChart,
  MODULE_TEST_NOW,
  setModuleClock,
  waitForLiveSubscriber,
} from "@test/helpers/module-screen";
import { renderWithProviders } from "@test/render";
import { act, screen } from "@testing-library/react-native";
import { ExpoRoot } from "expo-router";
import { AccessibilityInfo } from "react-native";
import * as Reanimated from "react-native-reanimated";
import { useHistoryRange } from "@/data/history";
import { useHostLiveSubscription } from "@/data/live";
import { useModuleSeries } from "@/data/module-series";
import { SeriesChart } from "@/module/series-chart";
import { motionDurations } from "@/theme.generated";
import { Text } from "@/ui/text";

afterEach(() => {
  jest.useRealTimers();
});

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
      const data = storedReply(request, STORED);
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

test("a live tick re-renders the chart but not the page's other sections", async () => {
  setModuleClock();
  const transport = createMockTransport({ autoTick: false, historyRows: 0 });
  storeHistory(transport);
  await openCpu(transport);
  await startRing(transport, rows(300, [20, 5]));

  commits.length = 0;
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
