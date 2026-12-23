import "react-native-gesture-handler/jestSetup";

import type { MockTransport } from "@core/mock-transport";

import { createMockTransport } from "@core/mock-transport";
import { DAY_MS, HOUR_MS, MINUTE_MS } from "@core/time-grid";
import { afterEach, beforeEach, expect, jest, test } from "@jest/globals";
import { cpuPage, emptyPage } from "@test/helpers/history-replies";
import { mockAppState } from "@test/helpers/mock-app-state";
import {
  layoutChart,
  observeHistory,
  openModule,
  selectMoreRange,
  setModuleClock,
} from "@test/helpers/module-screen";
import { act, fireEvent, screen, waitFor } from "@testing-library/react-native";

type Read = MockTransport["hostHistory"];

beforeEach(setModuleClock);

afterEach(() => {
  jest.useRealTimers();
});

test("a pending range keeps the old axes inert until the newest empty reply wins", async () => {
  const transport = createMockTransport({ autoTick: false, historyRows: 0 });
  const hour = Promise.withResolvers<Awaited<ReturnType<Read>>>();
  const week = Promise.withResolvers<Awaited<ReturnType<Read>>>();
  const history = observeHistory(transport, async (request) => {
    const span = (request.to_ms ?? 0) - request.from_ms;
    if (span === HOUR_MS) return hour.promise;
    if (span === 7 * DAY_MS) return week.promise;
    return { status: "ok", data: cpuPage(request) };
  });
  await openModule(transport, "cpu");
  await layoutChart();
  await layoutChart("history-chart-plot");
  const plot = () => screen.getByRole("adjustable", { name: "CPU history" });
  await waitFor(() => expect(plot()).toBeEnabled());
  expect(screen.getByText("14:50")).toBeOnTheScreen();
  expect(screen.getByText("Avg · 15m")).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole("tab", { name: "1h, History range" }));
  expect(screen.getByText("Showing 15m · loading 1h")).toBeOnTheScreen();
  expect(screen.getByText("Avg · 1h")).toBeOnTheScreen();
  expect(screen.getByText("14:50")).toBeOnTheScreen();
  await fireEvent(plot(), "accessibilityAction", {
    nativeEvent: { actionName: "activate" },
  });
  expect(screen.queryByRole("button", { name: "Clear pin" })).toBeNull();
  await selectMoreRange("Last 7 days");
  expect(screen.getByText("Showing 15m · loading 7d")).toBeOnTheScreen();
  const request = history.charts().at(-1);
  if (!request) throw new Error("Expected a week request");
  await act(() => week.resolve({ status: "ok", data: emptyPage(request) }));
  await screen.findByText("No samples in this range");
  await act(() => hour.resolve({ status: "ok", data: cpuPage(request) }));
  expect(screen.queryByText(/Showing 15m/)).toBeNull();
  expect(screen.queryByText("14:50")).toBeNull();
  expect(plot()).toBeDisabled();
  expect(screen.getByText("No events in this range")).toBeOnTheScreen();
});

test("backgrounding invalidates a pending chart preview, even on return", async () => {
  const change = mockAppState();
  const transport = createMockTransport({ autoTick: false, historyRows: 0 });
  const history = observeHistory(transport, async (request) => ({
    status: "ok",
    data: cpuPage(request),
  }));
  await openModule(transport, "cpu");
  await layoutChart();
  await layoutChart("history-chart-plot");
  await waitFor(() =>
    expect(
      screen.getByRole("adjustable", { name: "CPU history" })
    ).toBeEnabled()
  );
  history.read.mockImplementation(() => new Promise<never>(() => {}));
  await selectMoreRange("Last 7 days");
  expect(screen.getByText("Showing 15m · loading 7d")).toBeOnTheScreen();
  await change("background");
  await change("active");
  expect(screen.queryByText(/Showing 15m/)).toBeNull();
  expect(screen.getByRole("adjustable", { name: "CPU history" })).toBeBusy();
});

test("resizing the measured plot abandons an incompatible preview", async () => {
  const transport = createMockTransport({ autoTick: false, historyRows: 0 });
  const history = observeHistory(transport, async (request) => ({
    status: "ok",
    data: cpuPage(request),
  }));
  await openModule(transport, "cpu");
  await layoutChart();
  const chart = () => screen.getByRole("adjustable", { name: "CPU history" });
  await waitFor(() => expect(chart()).toBeEnabled());
  history.read.mockImplementation(() => new Promise<never>(() => {}));
  await selectMoreRange("Last 7 days");
  expect(screen.getByText("Showing 15m · loading 7d")).toBeOnTheScreen();
  await layoutChart("history-plot-layout", 460);
  expect(screen.queryByText(/Showing 15m/)).toBeNull();
  expect(screen.getByRole("adjustable", { name: "CPU history" })).toBeBusy();
});

test("a cached return stays interactive through a failed refresh and a late abandoned reply", async () => {
  const transport = createMockTransport({ autoTick: false, historyRows: 0 });
  const hour = Promise.withResolvers<Awaited<ReturnType<Read>>>();
  const refresh = Promise.withResolvers<Awaited<ReturnType<Read>>>();
  const history = observeHistory(transport, async (request) => ({
    status: "ok",
    data: cpuPage(request),
  }));
  await openModule(transport, "cpu");
  await layoutChart();
  await layoutChart("history-chart-plot");
  const chart = () => screen.getByRole("adjustable", { name: "CPU history" });
  await waitFor(() => expect(chart()).toBeEnabled());
  history.read.mockImplementation((request) =>
    (request.to_ms ?? 0) - request.from_ms === HOUR_MS
      ? hour.promise
      : refresh.promise
  );
  await fireEvent.press(screen.getByRole("tab", { name: "1h, History range" }));
  expect(screen.getByText("Showing 15m · loading 1h")).toBeOnTheScreen();
  await fireEvent.press(
    screen.getByRole("tab", { name: "15m, History range" })
  );
  expect(screen.queryByText(/Showing 15m/)).toBeNull();
  expect(chart()).toBeEnabled();
  await fireEvent(chart(), "accessibilityAction", {
    nativeEvent: { actionName: "increment" },
  });
  const reading = chart().props.accessibilityValue;
  expect(reading.text).toMatch(/Total: 30%/);
  await act(() =>
    refresh.resolve({
      status: "error",
      error: { kind: "remote_unsupported", message: "Unsupported" },
    })
  );
  await screen.findByText(
    "Couldn’t refresh history. Update StatGlass on MacBook Pro to see history"
  );
  const request = history.charts().at(-1);
  if (!request) throw new Error("Missing chart request");
  await act(() => hour.resolve({ status: "ok", data: emptyPage(request) }));
  expect(chart()).toHaveAccessibilityValue(reading);
  expect(screen.getByText("14:50")).toBeOnTheScreen();
  expect(screen.queryByText("No samples in this range")).toBeNull();
});

test("a foreground module refreshes both history and events as time advances", async () => {
  const changeAppState = mockAppState();
  const transport = createMockTransport({ autoTick: false, historyRows: 2 });
  const history = observeHistory(transport);
  const view = await openModule(transport, "cpu");
  await layoutChart();
  await waitFor(() => expect(history.charts()).toHaveLength(1));
  const end = history.charts().at(-1)?.to_ms ?? 0;
  await changeAppState("background");
  await act(() => jest.advanceTimersByTimeAsync(2 * MINUTE_MS));
  expect(history.charts()).toHaveLength(1);
  await changeAppState("active");
  await waitFor(() => expect(history.charts()).toHaveLength(2));
  expect(history.charts().at(-1)?.to_ms).toBeGreaterThanOrEqual(
    end + 2 * MINUTE_MS
  );
  expect(history.charts().at(-1)?.events_for).toBe("cpu");
  await act(() => jest.advanceTimersByTimeAsync(MINUTE_MS));
  expect(history.charts()).toHaveLength(3);
  await view.unmount();
});
