import "react-native-gesture-handler/jestSetup";

import { MOCK_HOST_ID } from "@core/mock/fixtures";
import { createMockTransport, type MockTransport } from "@core/mock-transport";
import { historyKeys } from "@core/query-keys";
import { DAY_MS, HOUR_MS, MINUTE_MS } from "@core/time-grid";
import { afterEach, beforeEach, expect, jest, test } from "@jest/globals";
import {
  EDGE,
  expectReading,
  openCpu,
  readFromNewest,
  rows,
  startRing,
} from "@test/helpers/cpu-series";
import { emptyPage } from "@test/helpers/history-replies";
import { mockAppState } from "@test/helpers/mock-app-state";
import {
  layoutChart,
  observeHistory,
  openModule,
  setModuleClock,
} from "@test/helpers/module-screen";
import { renderWithProviders } from "@test/render";
import { act, fireEvent, screen, waitFor } from "@testing-library/react-native";
import { ExpoRoot, Stack } from "expo-router";
import { getMockContext } from "expo-router/build/testing-library/mock-config";
import { View } from "react-native";
import { useHostHistory } from "@/data/history";
import { ModuleScreen } from "@/module";
import { Text } from "@/ui/text";

function CoreHistory() {
  const query = useHostHistory(
    MOCK_HOST_ID,
    [
      { metric: "cpu.load", labels: [["core", "0"]] },
      { metric: "cpu.load", labels: [["core", "1"]] },
    ],
    { fromMs: now - HOUR_MS, toMs: now, rolling: false },
    { columns: 24 }
  );
  return (
    <Text variant="body">
      {query.data ? "Core history loaded" : "Loading cores…"}
    </Text>
  );
}

function EventFilters() {
  const series = [{ metric: "cpu.total", labels: [] }];
  const range = { fromMs: now - HOUR_MS, toMs: now, rolling: false } as const;
  const chart = useHostHistory(MOCK_HOST_ID, series, range, 300);
  const power = useHostHistory(MOCK_HOST_ID, series, range, 300, {
    eventsFor: "power",
  });
  return (
    <>
      {chart.data && (
        <Text variant="body">Chart events {chart.data.page.events.length}</Text>
      )}
      {power.data && (
        <Text variant="body">Power events {power.data.page.events.length}</Text>
      )}
    </>
  );
}

function HourCached() {
  const series = [{ metric: "cpu.total", labels: [] }];
  const range = { fromMs: now - DAY_MS, toMs: now, rolling: false } as const;
  const query = useHostHistory(MOCK_HOST_ID, series, range, 300, {
    cacheMs: HOUR_MS,
  });
  return (
    <Text variant="body">
      {query.data ? "Day history loaded" : "Loading day…"}
    </Text>
  );
}

const context = getMockContext({
  _layout: () => <Stack />,
  "[host]/[module]": ModuleScreen,
  "[host]/heatmap": CoreHistory,
  "[host]/event-filters": EventFilters,
  "[host]/hour-cached": HourCached,
});
const now = Date.UTC(2026, 10, 25, 15);

function modulePage(host = MOCK_HOST_ID, module = "cpu") {
  return (
    <ExpoRoot
      context={context}
      location={new URL(`statglass:///${host}/${module}`)}
    />
  );
}

async function layout(width: number) {
  await fireEvent(await screen.findByTestId("history-plot-layout"), "layout", {
    nativeEvent: { layout: { width } },
  });
}

async function selectWeek() {
  await fireEvent.press(
    screen.getByRole("tab", { name: "More, History range" })
  );
  await fireEvent.press(screen.getByRole("button", { name: "Last 7 days" }));
}

async function advanceWithFrames(transport: MockTransport, ms: number) {
  await act(async () => {
    for (let elapsed = 0; elapsed < ms; elapsed += 1000) {
      await jest.advanceTimersByTimeAsync(Math.min(1000, ms - elapsed));
      transport.tick();
    }
  });
}

const warnings: unknown[][] = [];
beforeEach(() => {
  jest.useFakeTimers({ now });
  mockAppState();
  warnings.length = 0;
  jest.spyOn(console, "warn").mockImplementation((...args) => {
    warnings.push(args);
  });
});
afterEach(() => {
  jest.useRealTimers();
  expect(warnings).toEqual([]);
});

test("waits for chart layout, asks for the module point budget, and asks once per range", async () => {
  const transport = createMockTransport({ autoTick: false });
  const read = jest
    .spyOn(transport, "hostHistory")
    .mockImplementation(async (request) => ({
      status: "ok",
      data: emptyPage(request),
    }));
  await renderWithProviders(modulePage(), { transport });
  await screen.findByRole("tab", { name: "15m, History range" });
  expect(read).not.toHaveBeenCalled();
  // Module reads ask for min(MAX_CHART_POINTS, HISTORY_MAX_POINTS) at any measured width.
  for (const width of [50, 306, 650]) {
    await layout(width);
    expect(read).toHaveBeenLastCalledWith(
      expect.objectContaining({ max_points: 500 })
    );
  }
  await layout(651);
  expect(read).toHaveBeenCalledTimes(1);
  await selectWeek();
  expect(read).toHaveBeenCalledTimes(2);
  const request = read.mock.calls.at(-1)?.[0];
  expect(request).toMatchObject({
    host: MOCK_HOST_ID,
    max_points: 500,
    events_for: "cpu",
    series: [
      { metric: "cpu.total", labels: [] },
      { metric: "cpu.system", labels: [] },
    ],
  });
  expect((request?.to_ms ?? 0) - (request?.from_ms ?? 0)).toBe(7 * DAY_MS);
});

test("per-core history asks for one point per heatmap column", async () => {
  const transport = createMockTransport({ autoTick: false });
  const read = jest.spyOn(transport, "hostHistory");
  await renderWithProviders(modulePage(MOCK_HOST_ID, "heatmap"), { transport });
  expect(await screen.findByText("Core history loaded")).toBeOnTheScreen();
  expect(read).toHaveBeenCalledTimes(1);
  expect(read).toHaveBeenCalledWith({
    host: MOCK_HOST_ID,
    series: [
      { metric: "cpu.load", labels: [["core", "0"]] },
      { metric: "cpu.load", labels: [["core", "1"]] },
    ],
    from_ms: now - HOUR_MS,
    to_ms: now,
    max_points: 24,
    events_for: null,
  });
});

test("charts sharing series and bounds receive the events they each requested", async () => {
  const transport = createMockTransport({ autoTick: false });
  const read = jest.spyOn(transport, "hostHistory");
  await renderWithProviders(modulePage(MOCK_HOST_ID, "event-filters"), {
    transport,
  });
  expect(await screen.findByText("Chart events 0")).toBeOnTheScreen();
  expect(await screen.findByText("Power events 1")).toBeOnTheScreen();
  expect(read.mock.calls.map(([request]) => request.events_for)).toEqual([
    null,
    "power",
  ]);
});

test("a module remount reuses its reply for 30 seconds after it arrives and releases it after leaving", async () => {
  const transport = createMockTransport({ autoTick: false, latencyMs: 6_000 });
  const read = jest.spyOn(transport, "hostHistory");
  const view = await renderWithProviders(modulePage(), { transport });
  await screen.findByRole("tab", { name: "15m, History range" });
  await layout(300);
  await advanceWithFrames(transport, 12_500);
  await screen.findByText("No events in this range");
  expect(read).toHaveBeenCalledTimes(1);

  await view.rerender(<View />);
  await act(() => jest.advanceTimersByTimeAsync(20_000));
  await view.rerender(modulePage());
  await screen.findByRole("tab", { name: "15m, History range" });
  await layout(300);
  expect(screen.getByText("No events in this range")).toBeOnTheScreen();
  expect(read).toHaveBeenCalledTimes(1);

  await view.rerender(<View />);
  await act(() => jest.advanceTimersByTimeAsync(30_000));
  expect(
    view.client.getQueryCache().findAll({ queryKey: historyKeys.all })
  ).toEqual([]);
});

test("a longer cacheMs keeps a reply for a remount after the default 30 seconds", async () => {
  const transport = createMockTransport({ autoTick: false });
  const read = jest.spyOn(transport, "hostHistory");
  const view = await renderWithProviders(
    modulePage(MOCK_HOST_ID, "hour-cached"),
    { transport }
  );
  await screen.findByText("Day history loaded");
  expect(read).toHaveBeenCalledTimes(1);

  await view.rerender(<View />);
  await act(() => jest.advanceTimersByTimeAsync(10 * MINUTE_MS));
  await view.rerender(modulePage(MOCK_HOST_ID, "hour-cached"));
  expect(screen.getByText("Day history loaded")).toBeOnTheScreen();
  await act(() => jest.advanceTimersByTimeAsync(1_000));
  expect(read).toHaveBeenCalledTimes(1);
});

test("an in-flight reply cannot extend cache lifetime after the module leaves", async () => {
  const transport = createMockTransport({ autoTick: false, latencyMs: 10_000 });
  const read = jest.spyOn(transport, "hostHistory");
  const view = await renderWithProviders(modulePage(), { transport });
  await screen.findByRole("tab", { name: "15m, History range" });
  await layout(300);
  expect(read).toHaveBeenCalledTimes(1);
  await view.rerender(<View />);
  await act(() => jest.advanceTimersByTimeAsync(30_000));
  expect(
    view.client.getQueryCache().findAll({ queryKey: historyKeys.all })
  ).toEqual([]);
});

test("three busy replies keep loading until Retry can start a fresh round", async () => {
  const transport = createMockTransport({ autoTick: false, historyRows: 0 });
  const read = jest.spyOn(transport, "hostHistory");
  for (let attempt = 0; attempt < 6; attempt++) {
    transport.failNext("hostHistory", { kind: "remote_busy", message: "busy" });
  }
  const [host] = await transport.listHosts();
  await renderWithProviders(modulePage(), { transport });
  await screen.findByRole("tab", { name: "15m, History range" });
  await layout(300);
  expect(read).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("adjustable", { name: "CPU history" })).toBeBusy();
  await act(() => jest.advanceTimersByTimeAsync(999));
  expect(read).toHaveBeenCalledTimes(1);
  await act(() => jest.advanceTimersByTimeAsync(1));
  expect(read).toHaveBeenCalledTimes(2);
  expect(screen.getByRole("adjustable", { name: "CPU history" })).toBeBusy();
  await act(() => jest.advanceTimersByTimeAsync(1000));
  expect(read).toHaveBeenCalledTimes(3);
  expect(
    await screen.findByText(`StatGlass on ${host?.display_name} is busy`)
  ).toBeOnTheScreen();
  expect(
    screen.getByRole("adjustable", { name: "CPU history" })
  ).not.toBeBusy();
  await fireEvent.press(screen.getByRole("button", { name: "Retry" }));
  expect(read).toHaveBeenCalledTimes(4);
  expect(
    await screen.findByRole("adjustable", { name: "CPU history", busy: true })
  ).toBeOnTheScreen();
  await act(() => jest.advanceTimersByTimeAsync(1000));
  expect(read).toHaveBeenCalledTimes(5);
  expect(screen.getByRole("adjustable", { name: "CPU history" })).toBeBusy();
  await act(() => jest.advanceTimersByTimeAsync(1000));
  expect(
    await screen.findByText(`StatGlass on ${host?.display_name} is busy`)
  ).toBeOnTheScreen();
  expect(read).toHaveBeenCalledTimes(6);
  expect(screen.getByRole("button", { name: "Retry" })).toBeOnTheScreen();
});

test("a Busy reply schedules no history reads while the app is backgrounded", async () => {
  const setAppState = mockAppState();
  const transport = createMockTransport({ autoTick: false });
  const read = jest.spyOn(transport, "hostHistory");
  transport.failNext("hostHistory", { kind: "remote_busy", message: "busy" });
  await renderWithProviders(modulePage(), { transport });
  await screen.findByRole("tab", { name: "15m, History range" });
  await layout(300);
  expect(read).toHaveBeenCalledTimes(1);
  await setAppState("background");
  await act(() => jest.advanceTimersByTimeAsync(2000));
  expect(read).toHaveBeenCalledTimes(1);
  await setAppState("active");
  expect(await screen.findByText("No events in this range")).toBeOnTheScreen();
  expect(read).toHaveBeenCalledTimes(2);
});

test("Retry recovers an open chart after a transient history failure", async () => {
  const transport = createMockTransport({ autoTick: false, historyRows: 0 });
  const read = jest.spyOn(transport, "hostHistory");
  transport.failNext("hostHistory", {
    kind: "remote_unreachable",
    message: "Connection dropped",
  });
  await renderWithProviders(modulePage(), { transport });
  await screen.findByRole("tab", { name: "15m, History range" });
  await layout(300);
  expect(
    await screen.findByText(
      "This host isn't connected, so its history can't be read now."
    )
  ).toBeOnTheScreen();
  expect(read).toHaveBeenCalledTimes(1);
  await fireEvent.press(screen.getByRole("button", { name: "Retry" }));
  expect(await screen.findByText("No events in this range")).toBeOnTheScreen();
  expect(read).toHaveBeenCalledTimes(2);
});

test("an unsupported host offers an update while its live CPU value changes", async () => {
  const transport = createMockTransport({ autoTick: false, historyRows: 0 });
  const read = jest.spyOn(transport, "hostHistory");
  transport.failNext("hostHistory", {
    kind: "remote_unsupported",
    message: "history",
  });
  const [host] = await transport.listHosts();
  await renderWithProviders(modulePage(), { transport });
  await screen.findByRole("tab", { name: "15m, History range" });
  await layout(300);
  expect(
    await screen.findByText(
      `Update StatGlass on ${host?.display_name} to see history`
    )
  ).toBeOnTheScreen();
  await waitFor(() => expect(transport.subscriberCount()).toBe(1));
  const showCpu = (value: number) =>
    act(() =>
      transport.push({
        kind: "frame",
        layout_no: 99,
        timeline: 1,
        ts_ms: Date.now(),
        values: [value],
        held: [value],
      })
    );
  await act(() =>
    transport.push({
      kind: "layout",
      layout_no: 99,
      series: [{ metric: "cpu.total", labels: [] }],
      kinds: ["gauge"],
    })
  );
  await showCpu(37);
  expect(screen.getByLabelText("Total")).toHaveAccessibilityValue({
    text: "37%",
  });
  await act(() => jest.advanceTimersByTimeAsync(1000));
  await showCpu(59);
  expect(screen.getByLabelText("Total")).toHaveAccessibilityValue({
    text: "59%",
  });
  await act(() => transport.setPaused(true));
  expect(screen.getByLabelText("Total")).toHaveAccessibilityValue({
    text: "—",
  });
  expect(read).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("button", { name: "Retry" })).not.toBeOnTheScreen();
});

test("an offline host has no chart and makes no history request", async () => {
  const transport = createMockTransport({
    scenarios: ["hosts-dashboard"],
    autoTick: false,
  });
  const remote = (await transport.listRemoteHosts()).find(
    ({ status }) => status.state === "connected"
  );
  if (!remote) throw new Error("The demo needs a reachable host");
  transport.pushRemoteStatus(remote.config.id, {
    state: "offline",
    last_seen_ms: now - HOUR_MS,
  });
  const read = jest.spyOn(transport, "hostHistory");
  await renderWithProviders(modulePage(remote.config.id), { transport });
  expect(await screen.findByText(/^Offline since/)).toBeOnTheScreen();
  expect(
    screen.queryByRole("adjustable", { name: "CPU history" })
  ).not.toBeOnTheScreen();
  expect(read).not.toHaveBeenCalled();
});

test("keeps the selected range through reconnect and makes no history reads while connecting", async () => {
  const transport = createMockTransport({
    scenarios: ["hosts-dashboard"],
    autoTick: false,
  });
  const remote = (await transport.listRemoteHosts()).find(
    ({ status }) => status.state === "connected"
  );
  if (!remote) throw new Error("The demo needs a reachable host");
  const host = remote.config.id;
  const read = jest.spyOn(transport, "hostHistory");
  await renderWithProviders(modulePage(host), { transport });
  await screen.findByRole("tab", { name: "15m, History range" });
  await layout(300);
  const week = () => screen.getByRole("tab", { name: "7d, History range" });
  await selectWeek();
  await screen.findByText(/com\.docker\.backend at/);
  expect(read).toHaveBeenCalledTimes(2);

  await act(() => transport.pushRemoteStatus(host, { state: "connecting" }));
  expect(
    await screen.findByText(/^(Connecting|Reconnecting)/)
  ).toBeOnTheScreen();
  expect(week()).toBeSelected();
  expect(screen.queryByText("Live processes")).not.toBeOnTheScreen();
  expect(screen.getByLabelText("Loading CPU…")).toHaveProp(
    "accessibilityState",
    { busy: true }
  );
  await act(() => jest.advanceTimersByTimeAsync(MINUTE_MS));
  expect(read).toHaveBeenCalledTimes(2);

  await act(() => transport.pushRemoteStatus(host, { state: "connected" }));
  await waitFor(() => expect(read).toHaveBeenCalledTimes(3));
  expect(week()).toBeSelected();
  expect(screen.queryByLabelText("Loading CPU…")).not.toBeOnTheScreen();
  const request = read.mock.calls.at(-1)?.[0];
  expect((request?.to_ms ?? 0) - (request?.from_ms ?? 0)).toBe(7 * DAY_MS);
});

test("a failed status refetch keeps the page and its selected range", async () => {
  const transport = createMockTransport({
    scenarios: ["hosts-dashboard"],
    autoTick: false,
    historyRows: 2,
  });
  const remote = (await transport.listRemoteHosts()).find(
    ({ status }) => status.state === "connected"
  );
  if (!remote) throw new Error("The demo needs a reachable host");
  const host = remote.config.id;
  await renderWithProviders(modulePage(host), { transport });
  await screen.findByRole("tab", { name: "15m, History range" });
  await layout(300);
  await selectWeek();
  await screen.findByText(/com\.docker\.backend at/);

  const list = jest.spyOn(transport, "listRemoteHosts");
  const unreadableStatus = {
    kind: "internal",
    message: "status read failed",
  } as const;
  transport.failNext("listRemoteHosts", unreadableStatus);
  transport.failNext("listRemoteHosts", unreadableStatus);
  await act(() => transport.pushRemoteStatus(host, { state: "connecting" }));
  await waitFor(() => expect(list).toHaveBeenCalled());
  await act(() => jest.advanceTimersByTimeAsync(1100));
  expect(
    await screen.findByRole("alert", {
      name: /Couldn’t read connection status/,
    })
  ).toBeOnTheScreen();
  expect(screen.getByRole("tab", { name: "7d, History range" })).toBeSelected();
  expect(
    screen.getByRole("adjustable", { name: "CPU history" })
  ).not.toBeBusy();
  expect(screen.getByRole("button", { name: "Retry" })).toBeOnTheScreen();
});

test.each(["unknown", "extension"] as const)(
  "waits for an active app when it starts in %s",
  async (initialState) => {
    const setAppState = mockAppState();
    await setAppState(initialState);
    const transport = createMockTransport({ autoTick: false });
    const read = jest.spyOn(transport, "hostHistory");
    const subscribe = jest.spyOn(transport, "subscribeLive");
    await renderWithProviders(modulePage(), { transport });
    await screen.findByRole("tab", { name: "15m, History range" });
    await layout(300);
    expect(read).not.toHaveBeenCalled();
    expect(subscribe).not.toHaveBeenCalled();
    await setAppState("active");
    expect(
      await screen.findByText("No events in this range")
    ).toBeOnTheScreen();
    expect(read).toHaveBeenCalledTimes(1);
    expect(subscribe).toHaveBeenCalledTimes(1);
  }
);
test("loading resolves to explicit empty history and events", async () => {
  const transport = createMockTransport({
    autoTick: false,
    historyRows: 0,
    latencyMs: 500,
    // The host has no samples or events in the phone's requested hour.
    now: () => now - 2 * HOUR_MS,
  });
  await openModule(transport, "cpu");
  await layoutChart();
  expect(screen.getByRole("adjustable", { name: "CPU history" })).toBeBusy();
  expect(screen.getByLabelText("Loading events…")).toHaveProp(
    "accessibilityState",
    { busy: true }
  );
  expect(await screen.findByText("No samples in this range")).toBeOnTheScreen();
  expect(screen.queryByLabelText("Loading events…")).not.toBeOnTheScreen();
  expect(screen.getByText("No events in this range")).toBeOnTheScreen();
});

test("the first query for a skewed remote uses its host clock for history and events", async () => {
  const transport = createMockTransport({
    scenarios: ["hosts-dashboard"],
    autoTick: false,
    historyRows: 2,
  });
  const remote = (await transport.listRemoteHosts()).find(
    ({ status }) =>
      status.state === "connected" && (status.clock_offset_ms ?? 0) > 0
  );
  if (!remote) throw new Error("The demo needs a host with clock skew");
  const history = observeHistory(transport);
  await openModule(transport, "cpu", remote.config.id);
  await layoutChart();
  await waitFor(() => expect(history.charts()).toHaveLength(1));
  const request = history.charts().at(-1);
  if (!request || request.to_ms === null)
    throw new Error("History request did not include an end");
  expect(request.to_ms - now).toBeGreaterThanOrEqual(
    remote.status.clock_offset_ms ?? 0
  );
  expect(request.to_ms - now).toBeLessThan(
    (remote.status.clock_offset_ms ?? 0) + 1000
  );
  expect(request).toMatchObject({ host: remote.config.id, events_for: "cpu" });
});

test("reports a locked history store once for the shared reply", async () => {
  const transport = createMockTransport({ autoTick: false, historyRows: 0 });
  transport.failNext("hostHistory", {
    kind: "history_unavailable",
    reason: { kind: "locked" },
  });
  await openModule(transport, "cpu");
  await layoutChart();
  expect(
    await screen.findByText(
      /another copy of StatGlass has the history file open/,
      {},
      { timeout: 2000 }
    )
  ).toBeOnTheScreen();
  expect(
    screen.getAllByText(/another copy of StatGlass has the history file open/)
  ).toHaveLength(1);
  expect(screen.queryByText("No events in this range")).not.toBeOnTheScreen();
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
  expect(
    screen.getByRole("adjustable", { name: "CPU history" })
  ).not.toBeBusy();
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
