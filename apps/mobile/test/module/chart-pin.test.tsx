import "react-native-gesture-handler/jestSetup";

import { eventLabel } from "@core/events";
import { formatClockSeconds, formatPercent } from "@core/format";
import type { SeriesKey } from "@core/generated/types";
import { PAUSE_EXPLANATION } from "@core/history-state";
import { createMockTransport, type MockTransport } from "@core/mock-transport";
import { MINUTE_MS } from "@core/time-grid";
import { afterEach, beforeEach, expect, jest, test } from "@jest/globals";
import { cpuPage } from "@test/helpers/history-replies";
import { statusMessage } from "@test/helpers/live-messages";
import {
  layoutChart,
  MODULE_TEST_NOW,
  MODULE_TEST_NOW as now,
  observeHistory,
  openModule,
  PROCESS_EVENT as record,
  selectMoreRange,
  setModuleClock,
  waitForLiveSubscriber,
  watchHistory,
} from "@test/helpers/module-screen";
import { renderWithProviders } from "@test/render";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react-native";
import * as Haptics from "expo-haptics";
import { AppState, Dimensions } from "react-native";
import { createGestureController } from "react-native-gesture-handler/jest-utils";
import { ModuleChart } from "@/module/module-chart";

beforeEach(() => {
  setModuleClock();
  jest.spyOn(Haptics, "impactAsync").mockResolvedValue(undefined);
});
afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

const CLEAR_PIN = { name: "Clear pin" };

async function openCpuChart() {
  const transport = createMockTransport({ autoTick: false, now: Date.now });
  const history = watchHistory(transport);
  await openModule(transport, "cpu");
  await layoutChart();
  await layoutChart("history-chart-plot");
  await waitFor(() => expect(history.replies.length).toBeGreaterThanOrEqual(1));
  await waitFor(() =>
    expect(
      screen.getByRole("adjustable", { name: "CPU history" })
    ).not.toBeBusy()
  );
  return { ...history, transport };
}

function chartReading() {
  const chart = screen.getByRole("adjustable", { name: "CPU history" });
  return chart.props.accessibilityValue?.text as string | undefined;
}

async function pinAt(x: number) {
  const longPress = createGestureController("history-pin");
  await act(() => {
    longPress.begin({ x });
    longPress.activate({ x });
    longPress.end();
  });
}

/** Let the range hook's minute pass so the module refetches a newer window. */
async function refetchNewerHistory({
  read,
  transport,
}: Awaited<ReturnType<typeof openCpuChart>>) {
  const before = read.mock.calls.length;
  await act(() => jest.advanceTimersByTimeAsync(MINUTE_MS));
  await act(() => transport.tick());
  await waitFor(() => expect(read.mock.calls.length).toBeGreaterThan(before));
}

test("a pinned reading keeps its time and values when newer history arrives", async () => {
  const chart = await openCpuChart();
  await pinAt(300);
  const pinned = chartReading();
  expect(pinned).toMatch(/Total: \d+/);
  expect(screen.getByRole("button", CLEAR_PIN)).toBeOnTheScreen();

  await refetchNewerHistory(chart);

  expect(chartReading()).toBe(pinned);
  expect(screen.getByRole("button", CLEAR_PIN)).toBeOnTheScreen();
});

test("VoiceOver escape releases a pinned chart", async () => {
  await openCpuChart();
  await pinAt(0);
  expect(chartReading()).toBeDefined();
  await fireEvent(
    screen.getByRole("adjustable", { name: "CPU history" }),
    "accessibilityEscape"
  );
  expect(chartReading()).toBeUndefined();
  expect(screen.queryByRole("button", CLEAR_PIN)).not.toBeOnTheScreen();
});

test("clearing the pin draws the newer history", async () => {
  const chart = await openCpuChart();
  await pinAt(0);
  const pinned = chartReading();
  await refetchNewerHistory(chart);
  expect(
    within(screen.getByTestId("history-plot-layout")).getByText("now")
  ).toBeOnTheScreen();

  await fireEvent.press(screen.getByRole("button", CLEAR_PIN));
  expect(screen.queryByRole("button", CLEAR_PIN)).not.toBeOnTheScreen();
  expect(chartReading()).toBeUndefined();

  await pinAt(0);
  expect(chartReading()).not.toBe(pinned);
});

test("changing the range while pinned clears the pin and draws the new range", async () => {
  await openCpuChart();
  await pinAt(0);
  expect(screen.getByText("14:50")).toBeOnTheScreen();

  await selectMoreRange("Last 5 minutes");

  await waitFor(() =>
    expect(screen.queryByRole("button", CLEAR_PIN)).not.toBeOnTheScreen()
  );
  await waitFor(() =>
    expect(
      screen.getByRole("adjustable", { name: "CPU history" })
    ).not.toBeBusy()
  );
  await layoutChart("history-chart-plot");
  expect(screen.getByText("14:58:00")).toBeOnTheScreen();
  expect(screen.getByText("15:00:00")).toBeOnTheScreen();
  expect(screen.queryByText("14:50")).not.toBeOnTheScreen();
});

test("VoiceOver actions step through the frozen buckets while pinned", async () => {
  const chart = await openCpuChart();
  await pinAt(0);
  await refetchNewerHistory(chart);
  const plot = screen.getByRole("adjustable", { name: "CPU history" });
  const pinned = chartReading();

  await fireEvent(plot, "accessibilityAction", {
    nativeEvent: { actionName: "increment" },
  });

  expect(chartReading()).not.toBe(pinned);
  expect(screen.getByRole("button", CLEAR_PIN)).toBeOnTheScreen();
});

// No times disables the long press and leaves nothing to pin to.
test("a long press on a chart whose history failed to load does not pin", async () => {
  const transport = createMockTransport({ autoTick: false });
  const error = {
    kind: "internal",
    message: "History is unavailable.",
  } as const;
  // The history query retries an internal error once; both attempts fail.
  for (let attempt = 0; attempt < 4; attempt++)
    transport.failNext("hostHistory", error);
  await openModule(transport, "cpu");
  // Seven days is past the live ring, so the chart has only history to draw.
  await screen.findByRole("tab", { name: "More, History range" });
  await selectMoreRange("Last 7 days");
  await layoutChart();
  await layoutChart("history-chart-plot");
  await act(() => jest.advanceTimersByTimeAsync(1100));
  await waitFor(() =>
    expect(
      screen.getByRole("adjustable", { name: "CPU history" })
    ).not.toBeBusy()
  );

  await pinAt(0);

  expect(screen.queryByRole("button", CLEAR_PIN)).not.toBeOnTheScreen();
  expect(Haptics.impactAsync).not.toHaveBeenCalled();
});

function ChartAt({ windowMs, endMs }: { windowMs: number; endMs: number }) {
  return (
    <ModuleChart
      series={[{ key: "total", label: "Total", values: [10, 20, 30], step: 1 }]}
      gaps={[]}
      ceiling={100}
      format={formatPercent}
      range={{ fromMs: endMs - windowMs, toMs: endMs, rolling: false }}
      events={[]}
      clockOffsetMs={0}
      height={160}
      grid={{ endMs, bucketMs: windowMs / 2 }}
      nowMs={endMs}
      label="Direct history"
    />
  );
}

test("a window of another length clears the pin and replaces the old axis", async () => {
  const endMs = MODULE_TEST_NOW;
  const { rerender } = await renderWithProviders(
    <ChartAt windowMs={15 * MINUTE_MS} endMs={endMs} />
  );
  await layoutChart("history-chart-plot");
  await pinAt(0);
  expect(screen.getByRole("button", CLEAR_PIN)).toBeOnTheScreen();
  expect(screen.getByText("14:50")).toBeOnTheScreen();

  await rerender(<ChartAt windowMs={5 * MINUTE_MS} endMs={endMs} />);

  expect(screen.queryByRole("button", CLEAR_PIN)).not.toBeOnTheScreen();
  expect(screen.queryByText("14:50")).not.toBeOnTheScreen();
  expect(screen.getByText("14:58:00")).toBeOnTheScreen();
});

const NETWORK_TOTALS = [
  { metric: "net.rx_total", labels: [] },
  { metric: "net.tx_total", labels: [] },
] satisfies SeriesKey[];
const NETWORK_LAYOUT = 7;

/** Feed the open Network page a one-second ring: 900 rows ending now, then live frames. */
async function startNetworkRing(transport: MockTransport) {
  await waitForLiveSubscriber(transport);
  await act(() => {
    transport.push(statusMessage(1000));
    transport.push({
      kind: "layout",
      layout_no: NETWORK_LAYOUT,
      series: NETWORK_TOTALS,
      kinds: ["rate", "rate"],
    });
    transport.push({
      kind: "backfill",
      layout_no: NETWORK_LAYOUT,
      timeline: 0,
      interval_ms: 1000,
      start_ms: MODULE_TEST_NOW - 899 * 1000,
      holds_ms: [1000, 1000],
      rows: Array.from({ length: 900 }, (_, i) => [
        1_000_000 + i * 1000,
        50_000 + i * 100,
      ]),
    });
  });
  return async (second: number) => {
    const rates = [9_000_000 + second, 400_000 + second];
    await act(async () => {
      await jest.advanceTimersByTimeAsync(1000);
      transport.push({
        kind: "frame",
        layout_no: NETWORK_LAYOUT,
        timeline: 0,
        ts_ms: MODULE_TEST_NOW + second * 1000,
        values: rates,
        held: rates,
      });
    });
  };
}

test("a pinned Network bar holds still while the ring moves past a bucket", async () => {
  const transport = createMockTransport({ autoTick: false, historyRows: 0 });
  await openModule(transport, "network");
  await layoutChart();
  const frame = await startNetworkRing(transport);
  await layoutChart("history-chart-plot");
  const chart = () =>
    screen.getByRole("adjustable", {
      name: "Network history, upload above the line, download below",
    });

  // The oldest bar, the first to leave a moving window.
  await pinAt(0);
  const pinned = chart().props.accessibilityValue?.text as string | undefined;
  expect(pinned).toMatch(/Upload .+, Download .+/);
  expect(screen.getByRole("button", CLEAR_PIN)).toBeOnTheScreen();

  // A 15 minute window has 10 s bars, so 31 ticks move it past three of them.
  for (let second = 1; second <= 31; second++) await frame(second);

  expect(chart().props.accessibilityValue?.text).toBe(pinned);
  expect(screen.getByRole("button", CLEAR_PIN)).toBeOnTheScreen();
});

test("inspection retires the teaching hint and marks a pinned reading until cleared", async () => {
  jest
    .spyOn(Dimensions, "get")
    .mockReturnValue({ width: 390, height: 844, scale: 3, fontScale: 1 });
  await openCpuChart();
  expect(screen.getByText(/Drag to inspect/)).toBeOnTheScreen();
  await pinAt(300);
  expect(screen.getByText("Pinned")).toBeOnTheScreen();
  expect(screen.getByTestId("chart-overlay")).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole("button", CLEAR_PIN));
  expect(screen.queryByText("Pinned")).toBeNull();
  expect(screen.queryByText(/Drag to inspect/)).toBeNull();
});

test("empty and pending series refuse a pin even when buckets exist", async () => {
  const view = (loading: boolean) => (
    <ModuleChart
      series={[
        {
          key: "total",
          label: "Total",
          step: 1,
          values: loading ? [1, 2] : [null, null],
        },
      ]}
      gaps={[]}
      ceiling={100}
      format={formatPercent}
      range={{ fromMs: 0, toMs: 60000, rolling: false }}
      events={[]}
      clockOffsetMs={0}
      height={160}
      loading={loading}
      label="Pending"
    />
  );
  const { rerender } = await renderWithProviders(view(true));
  for (const loading of [true, false]) {
    if (!loading) await rerender(view(false));
    const chart = screen.getByRole("adjustable", { name: "Pending" });
    await fireEvent(chart, "accessibilityAction", {
      nativeEvent: { actionName: "activate" },
    });
    expect(screen.queryByRole("button", CLEAR_PIN)).toBeNull();
    expect(Haptics.impactAsync).not.toHaveBeenCalled();
  }
});

test("the measured readout stays beside the selected point at both plot edges", async () => {
  jest
    .spyOn(Dimensions, "get")
    .mockReturnValue({ width: 390, height: 844, scale: 3, fontScale: 1 });
  await renderWithProviders(
    <ChartAt windowMs={15 * MINUTE_MS} endMs={MODULE_TEST_NOW} />
  );
  await layoutChart("history-chart-plot", 300);
  for (const [x, left] of [
    [0, 18],
    [300, 142],
  ] as const) {
    await pinAt(x);
    await layoutChart("chart-overlay", 140, 68);
    expect(screen.getByTestId("chart-overlay")).toHaveStyle({
      transform: [{ translateX: left }],
    });
    await fireEvent.press(screen.getByRole("button", CLEAR_PIN));
  }
});

test("large text reserves the readout before the first selection and keeps it after Escape", async () => {
  jest
    .spyOn(Dimensions, "get")
    .mockReturnValue({ width: 375, height: 667, scale: 2, fontScale: 2 });
  const transport = createMockTransport({ autoTick: false, now: Date.now });
  // Hold the older part open so the left edge has a deterministic readout.
  jest
    .spyOn(transport, "hostHistory")
    .mockImplementation(() => new Promise(() => {}));
  await openModule(transport, "cpu");
  await layoutChart();
  await layoutChart("history-chart-plot");
  await screen.findByRole("adjustable", { name: "CPU history", busy: false });
  expect(screen.getByTestId("reserved-chart-readout")).toBeOnTheScreen();
  await pinAt(0);
  expect(screen.queryByTestId("chart-overlay")).toBeNull();
  expect(
    within(screen.getByTestId("reserved-chart-readout")).getByText(
      "Loading history"
    )
  ).toBeOnTheScreen();
  await fireEvent(
    screen.getByRole("adjustable", { name: "CPU history" }),
    "accessibilityEscape"
  );
  expect(screen.getByTestId("reserved-chart-readout")).toBeOnTheScreen();
  expect(screen.queryByRole("button", CLEAR_PIN)).toBeNull();
});

test("scrubbing reads the selected bucket, a long press pins a gap and plays a haptic", async () => {
  // No live rows, so the 15-minute chart draws the stubbed history.
  const transport = createMockTransport({ autoTick: false, historyRows: 0 });
  const history = observeHistory(transport, async (request) => ({
    status: "ok",
    data: cpuPage(request),
  }));
  const selection = jest
    .spyOn(Haptics, "impactAsync")
    .mockResolvedValue(undefined);
  await openModule(transport, "cpu");
  await layoutChart();
  await waitFor(() =>
    expect(
      screen.getByRole("adjustable", { name: "CPU history" })
    ).not.toBeBusy()
  );
  const chart = screen.getByRole("adjustable", { name: "CPU history" });
  const from = history.charts().at(-1)?.from_ms ?? now - 15 * MINUTE_MS;
  await layoutChart("history-chart-plot");
  expect(
    screen.getByRole("note", { name: PAUSE_EXPLANATION })
  ).toBeOnTheScreen();
  const pan = createGestureController("history-pan");
  await act(() => {
    pan.begin({ x: 0 });
    pan.activate({ x: 0 });
  });
  expect(screen.getByText("Total · 30%")).toBeOnTheScreen();
  expect(screen.getByText(formatClockSeconds(from))).toBeOnTheScreen();
  await act(() => pan.end());
  expect(screen.queryByText("Total · 30%")).not.toBeOnTheScreen();

  const longPress = createGestureController("history-pin");
  await act(() => {
    longPress.begin({ x: 25 });
    longPress.activate({ x: 25 });
    longPress.end();
  });
  expect(selection).toHaveBeenCalledTimes(1);
  expect(selection).toHaveBeenCalledWith(Haptics.ImpactFeedbackStyle.Medium);
  expect(screen.getAllByText(PAUSE_EXPLANATION).length).toBeGreaterThanOrEqual(
    1
  );
  expect(screen.queryByText("Total · —")).not.toBeOnTheScreen();
  expect(
    screen.getByText(formatClockSeconds(from + MINUTE_MS))
  ).toBeOnTheScreen();
  expect(screen.getByText("1 min avg")).toBeOnTheScreen();
  expect(chart).toHaveAccessibilityValue({
    text: `${formatClockSeconds(from + MINUTE_MS)}, 1 min avg, ${PAUSE_EXPLANATION}`,
  });
  await fireEvent.press(screen.getByRole("button", { name: "Clear pin" }));
  expect(
    screen.queryByText(formatClockSeconds(from + MINUTE_MS))
  ).not.toBeOnTheScreen();
});

test("the ceiling sits outside the plot and VoiceOver double-tap pins and clears", async () => {
  // No live rows, so the 15-minute chart draws the stubbed history.
  const transport = createMockTransport({ autoTick: false, historyRows: 0 });
  observeHistory(transport, async (request) => ({
    status: "ok",
    data: cpuPage(request),
  }));
  const selection = jest
    .spyOn(Haptics, "impactAsync")
    .mockResolvedValue(undefined);
  await openModule(transport, "cpu");
  await layoutChart();
  const plot = await screen.findByRole("adjustable", { name: "CPU history" });
  await layoutChart("history-chart-plot");
  for (const tick of ["100%", "50%", "0%", "now"])
    expect(
      within(screen.getByTestId("history-plot-layout")).getByText(tick)
    ).toBeOnTheScreen();
  await waitFor(() =>
    expect(
      screen.getByRole("adjustable", { name: "CPU history" })
    ).not.toBeBusy()
  );
  await fireEvent(plot, "accessibilityAction", {
    nativeEvent: { actionName: "increment" },
  });
  expect(plot).toHaveAccessibilityValue({
    text: /1 min avg, Total: 30%, System: No samples/,
  });
  await fireEvent(plot, "accessibilityAction", {
    nativeEvent: { actionName: "increment" },
  });
  expect(plot).toHaveAccessibilityValue({
    text: new RegExp(`1 min avg, ${PAUSE_EXPLANATION.replace(".", "\\.")}`),
  });
  await fireEvent(plot, "accessibilityTap");
  expect(screen.getByRole("button", { name: "Clear pin" })).toBeOnTheScreen();
  expect(selection).toHaveBeenCalledTimes(1);
  expect(selection).toHaveBeenCalledWith(Haptics.ImpactFeedbackStyle.Medium);
  await fireEvent(plot, "accessibilityTap");
  expect(
    screen.queryByRole("button", { name: "Clear pin" })
  ).not.toBeOnTheScreen();
});

test("the right edge pins the last returned bucket time within the requested window", async () => {
  // No live rows, so the 15-minute chart draws the stubbed history.
  const transport = createMockTransport({ autoTick: false, historyRows: 0 });
  const history = observeHistory(transport, async (request) => ({
    status: "ok",
    data: cpuPage(request),
  }));
  jest.spyOn(Haptics, "impactAsync").mockResolvedValue(undefined);
  await openModule(transport, "cpu");
  await layoutChart();
  const plot = await screen.findByRole("adjustable", { name: "CPU history" });
  await waitFor(() =>
    expect(
      screen.getByRole("adjustable", { name: "CPU history" })
    ).not.toBeBusy()
  );
  const request = history.charts().at(-1);
  if (!request || request.to_ms === null)
    throw new Error("History request did not include an end");
  await layoutChart("history-chart-plot");
  const pin = createGestureController("history-pin");
  await act(() => {
    pin.begin({ x: 300 });
    pin.activate({ x: 300 });
    pin.end();
  });
  expect(plot).toHaveAccessibilityValue({
    text: `${formatClockSeconds(request.to_ms - MINUTE_MS)}, 1 min avg, No samples`,
  });
});

test("a minute refresh keeps plotted samples, event rows, and the pinned reading while the reply is pending", async () => {
  const initialAppState = AppState.currentState;
  AppState.currentState = "active";
  try {
    // No live rows, so the 15-minute chart draws the stubbed history.
    const transport = createMockTransport({ autoTick: false, historyRows: 0 });
    const history = observeHistory(transport, async (request) => ({
      status: "ok",
      data: {
        ...cpuPage(request),
        events: [record],
        series: [
          {
            key: { metric: "cpu.total", labels: [] },
            hold_ms: 0,
            points: [
              {
                t: request.from_ms,
                min: 29,
                avg: 30,
                max: 31,
              },
            ],
          },
        ],
      },
    }));
    jest.spyOn(Haptics, "impactAsync").mockResolvedValue(undefined);
    const view = await openModule(transport, "cpu");
    await layoutChart();
    try {
      expect(await screen.findByText(eventLabel(record))).toBeOnTheScreen();
      await waitFor(() =>
        expect(
          screen.getByRole("adjustable", { name: "CPU history" })
        ).not.toBeBusy()
      );
      const plot = () =>
        screen.getByRole("adjustable", { name: "CPU history" });
      const request = history.charts().at(-1);
      if (!request) throw new Error("History request did not run");
      const value = {
        text: `${formatClockSeconds(request.from_ms)}, 1 min avg, Total: 30%, System: No samples`,
      };
      await layoutChart("history-chart-plot");
      expect(
        within(screen.getByTestId("history-plot-layout")).getByText("now")
      ).toBeOnTheScreen();
      const pin = createGestureController("history-pin");
      await act(() => {
        pin.begin({ x: 0 });
        pin.activate({ x: 0 });
        pin.end();
      });
      expect(plot()).toHaveAccessibilityValue(value);

      history.read.mockImplementation(() => new Promise<never>(() => {}));
      await act(() => jest.advanceTimersByTimeAsync(MINUTE_MS));
      expect(history.charts()).toHaveLength(2);
      // The pin freezes the frame, axis included.
      expect(
        within(screen.getByTestId("history-plot-layout")).getByText("now")
      ).toBeOnTheScreen();
      expect(
        screen.getByRole("adjustable", { name: "CPU history" })
      ).not.toBeBusy();
      expect(screen.getAllByText(eventLabel(record))).toHaveLength(2);
      expect(
        screen.getByRole("button", { name: "Clear pin" })
      ).toBeOnTheScreen();
      expect(plot()).toHaveAccessibilityValue(value);

      await fireEvent.press(
        screen.getByRole("tab", { name: "More, History range" })
      );
      await fireEvent.press(
        screen.getByRole("button", { name: "Last 7 days" })
      );
      // The watchdog replaced the silent subscription during that minute.
      // A pin still describes its original frame, but a new range must start clean.
      expect(screen.queryByRole("button", { name: "Clear pin" })).toBeNull();
      expect(plot()).toBeDisabled();
      expect(plot()).toBeBusy();
      expect(plot().props.accessibilityValue).toBeUndefined();
      expect(screen.queryByText(eventLabel(record))).not.toBeOnTheScreen();
    } finally {
      await view.unmount();
    }
  } finally {
    AppState.currentState = initialAppState;
  }
});
