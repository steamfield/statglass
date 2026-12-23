import "react-native-gesture-handler/jestSetup";

import { formatPercent } from "@core/format";
import type { SeriesKey } from "@core/generated/types";
import { createMockTransport, type MockTransport } from "@core/mock-transport";
import { MINUTE_MS } from "@core/time-grid";
import { afterEach, beforeEach, expect, jest, test } from "@jest/globals";
import {
  layoutChart,
  MODULE_TEST_NOW,
  openModule,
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
import { Dimensions } from "react-native";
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
    transport.push({
      kind: "status",
      interval_ms: 1000,
      frame_period_ms: 1000,
      paused: false,
      display_idle: false,
      on_battery: false,
      performance: "off",
      power_source: "adapter",
      primary_iface: null,
    });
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
