import "react-native-gesture-handler/jestSetup";

import { formatPercent } from "@core/format";
import { createMockTransport } from "@core/mock-transport";
import { MINUTE_MS } from "@core/time-grid";
import { afterEach, beforeEach, expect, jest, test } from "@jest/globals";
import {
  layoutChart,
  MODULE_TEST_NOW,
  openModule,
  selectMoreRange,
  setModuleClock,
  watchHistory,
} from "@test/helpers/module-screen";
import { renderWithProviders } from "@test/render";
import { act, fireEvent, screen, waitFor } from "@testing-library/react-native";
import * as Haptics from "expo-haptics";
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
    expect(screen.queryByText("Loading history…")).not.toBeOnTheScreen()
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

test("clearing the pin draws the newer history", async () => {
  const chart = await openCpuChart();
  await pinAt(0);
  const pinned = chartReading();
  await refetchNewerHistory(chart);
  expect(screen.getByText("now")).toBeOnTheScreen();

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
    expect(screen.queryByText("Loading history…")).not.toBeOnTheScreen()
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
    expect(screen.queryByText("Loading history…")).not.toBeOnTheScreen()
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
