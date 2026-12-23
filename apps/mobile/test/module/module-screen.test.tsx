import "react-native-gesture-handler/jestSetup";

import { commandError } from "@core/command-error";
import { eventLabel } from "@core/events";
import {
  formatClockSeconds,
  formatHistoryTime,
  formatPercent,
} from "@core/format";
import type {
  Event,
  HostHistoryPage,
  HostHistoryRequest,
} from "@core/generated/types";
import { PAUSE_EXPLANATION } from "@core/history-state";
import { MOCK_HOST_ID } from "@core/mock/fixtures";
import { phoneCommandFailures } from "@core/mock/phone-errors";
import { createMockTransport, type MockTransport } from "@core/mock-transport";
import { DAY_MS, HOUR_MS, MINUTE_MS } from "@core/time-grid";
import { afterEach, beforeEach, expect, jest, test } from "@jest/globals";
import { mockAppState } from "@test/helpers/mock-app-state";
import {
  layoutChart,
  MODULE_TEST_NOW as now,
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
import { router } from "expo-router";
import { AppState } from "react-native";
import { createGestureController } from "react-native-gesture-handler/jest-utils";
import { ModuleChart } from "@/module/module-chart";

const record: Event = {
  ts_ms: now - MINUTE_MS,
  start_ms: now - MINUTE_MS,
  detail: {
    kind: "sustained_process",
    process: "kernel_task",
    cpu_pct: 80,
    secs: 30,
  },
  processes: ["kernel_task"],
};

beforeEach(setModuleClock);

afterEach(() => {
  jest.useRealTimers();
});

function emptyPage(
  request: HostHistoryRequest,
  events: Event[] = []
): HostHistoryPage {
  return {
    tier: "m1",
    bucket_ms: MINUTE_MS,
    complete_to_ms: request.to_ms ?? request.from_ms,
    series: [],
    gaps: [],
    events,
    stats: [],
    clamped: [],
  };
}

type Read = MockTransport["hostHistory"];

/** Lists the history requests the page sent; `answer` replaces the mock's reply. */
function observeHistory(transport: MockTransport, answer?: Read) {
  const read = answer
    ? jest.spyOn(transport, "hostHistory").mockImplementation(answer)
    : watchHistory(transport).read;
  return { read, charts: () => read.mock.calls.map(([request]) => request) };
}

const eventsReply =
  (events: Event[]): Read =>
  async (request) => ({
    status: "ok",
    data: emptyPage(request, events),
  });

function cpuPage(request: HostHistoryRequest): HostHistoryPage {
  const { series, from_ms } = request;
  return {
    ...emptyPage(request),
    gaps: [
      {
        start_ms: from_ms + MINUTE_MS,
        end_ms: from_ms + 2 * MINUTE_MS,
        module: null,
        reason: "paused",
      },
    ],
    series: [
      {
        key: series[0] ?? { metric: "cpu.total", labels: [] },
        hold_ms: 0,
        points: [
          { t: from_ms, min: 21, avg: 30, max: 39 },
          { t: from_ms + MINUTE_MS, min: 40, avg: 50, max: 60 },
        ],
      },
    ],
  };
}

test("the native right item starts at 15m, and quick ranges and More each ask once", async () => {
  const transport = createMockTransport({ autoTick: false, historyRows: 2 });
  const early = {
    ...record,
    ts_ms: now - HOUR_MS - 1000,
    detail: {
      ...record.detail,
      kind: "sustained_process" as const,
      process: "Early worker",
      cpu_pct: 80,
      secs: 30,
    },
  };
  const history = observeHistory(transport, eventsReply([early, record]));
  const view = await openModule(transport, "cpu");
  await layoutChart();

  const initial = await screen.findByRole("tab", {
    name: "15m, History range",
    selected: true,
  });
  const [rightItem] = view.container.queryAll(
    ({ type, props }) =>
      type === "RNSScreenStackHeaderSubview" &&
      props.type === "right" &&
      props.hidesSharedBackground === true
  );
  if (!rightItem) throw new Error("No native right item for the history range");
  expect(screen.getAllByRole("tab")).toHaveLength(3);
  expect(within(rightItem).getAllByRole("tab")).toHaveLength(3);
  expect(within(rightItem).getByTestId("segment-thumb")).toBeOnTheScreen();
  expect(
    await screen.findByText(formatClockSeconds(record.ts_ms))
  ).toBeOnTheScreen();
  expect(history.charts()).toHaveLength(1);
  const first = history.charts().at(-1);
  expect((first?.to_ms ?? 0) - (first?.from_ms ?? 0)).toBe(15 * MINUTE_MS);

  expect(screen.queryByText(eventLabel(early))).not.toBeOnTheScreen();
  await fireEvent.press(screen.getByRole("tab", { name: "1h, History range" }));
  await waitFor(() => expect(history.charts()).toHaveLength(2));
  const hour = history.charts().at(-1);
  expect((hour?.to_ms ?? 0) - (hour?.from_ms ?? 0)).toBe(HOUR_MS);
  await fireEvent.press(initial);
  await waitFor(() => expect(history.charts()).toHaveLength(3));
  await fireEvent.press(
    screen.getByRole("tab", { name: "More, History range" })
  );
  expect(
    screen.queryByRole("button", { name: "Last 30 days" })
  ).not.toBeOnTheScreen();
  expect(screen.getByRole("button", { name: "Last 1 day" })).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole("button", { name: "Last 7 days" }));
  expect(screen.queryByRole("button", { name: "Done" })).not.toBeOnTheScreen();
  expect(screen.getByRole("tab", { name: "7d, History range" })).toBeSelected();
  expect(history.charts()).toHaveLength(4);
  const week = history.charts().at(-1);
  expect((week?.to_ms ?? 0) - (week?.from_ms ?? 0)).toBe(7 * DAY_MS);
  expect(week).toMatchObject({
    host: MOCK_HOST_ID,
    series: [
      { metric: "cpu.total", labels: [] },
      { metric: "cpu.system", labels: [] },
    ],
    events_for: "cpu",
  });
  expect(
    await screen.findByText(formatHistoryTime(record.ts_ms, true))
  ).toBeOnTheScreen();
});

test("Memory opens with the hour selected on CPU and requests an hour of history", async () => {
  const transport = createMockTransport({ autoTick: false, historyRows: 2 });
  const history = observeHistory(transport);
  await openModule(transport, "cpu");
  await fireEvent.press(
    await screen.findByRole("tab", { name: "1h, History range" })
  );
  await act(() =>
    router.push({
      pathname: "/(hosts)/[host]/[module]",
      params: { host: MOCK_HOST_ID, module: "memory" },
    })
  );
  await layoutChart();
  expect(screen.getByRole("tab", { name: "1h, History range" })).toBeSelected();
  await waitFor(() => {
    const memory = history
      .charts()
      .find(({ events_for }) => events_for === "memory");
    expect((memory?.to_ms ?? 0) - (memory?.from_ms ?? 0)).toBe(HOUR_MS);
  });
});

test("More shows the saved six-hour window and its selected row when a module reopens", async () => {
  const transport = createMockTransport({ autoTick: false, historyRows: 2 });
  await openModule(transport, "cpu");
  await fireEvent.press(
    await screen.findByRole("tab", { name: "More, History range" })
  );
  expect(
    screen.getByRole("header", { name: "History range" })
  ).toBeOnTheScreen();
  expect(screen.getAllByRole("button", { name: /^Last / })).toEqual(
    [
      "Last 5 minutes",
      "Last 15 minutes",
      "Last 30 minutes",
      "Last 1 hour",
      "Last 3 hours",
      "Last 6 hours",
      "Last 12 hours",
      "Last 1 day",
      "Last 2 days",
      "Last 7 days",
    ].map((name) => screen.getByRole("button", { name }))
  );
  expect(
    screen.getByRole("button", { name: "Last 15 minutes" })
  ).toBeSelected();
  await fireEvent.press(screen.getByRole("button", { name: "Last 6 hours" }));
  expect(screen.getByRole("tab", { name: "6h, History range" })).toBeSelected();

  await act(() => router.replace("/settings"));
  expect(await screen.findByText("Elsewhere")).toBeOnTheScreen();
  await act(() =>
    router.push({
      pathname: "/(hosts)/[host]/[module]",
      params: { host: MOCK_HOST_ID, module: "network" },
    })
  );
  const sixHours = await screen.findByRole("tab", {
    name: "6h, History range",
    selected: true,
  });
  await fireEvent.press(sixHours);
  expect(screen.getAllByRole("button", { selected: true })).toEqual([
    screen.getByRole("button", { name: "Last 6 hours" }),
  ]);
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
    expect(screen.queryByText("Loading history…")).not.toBeOnTheScreen()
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
  expect(screen.getByText("Loading history…")).toBeOnTheScreen();
  expect(screen.getByLabelText("Loading events…")).toHaveProp(
    "accessibilityState",
    { busy: true }
  );
  expect(await screen.findByText("No samples in this range")).toBeOnTheScreen();
  expect(screen.queryByLabelText("Loading events…")).not.toBeOnTheScreen();
  expect(screen.getByText("No events in this range")).toBeOnTheScreen();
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
    expect(screen.queryByText("Loading history…")).not.toBeOnTheScreen()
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
    expect(screen.queryByText("Loading history…")).not.toBeOnTheScreen()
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
        expect(screen.queryByText("Loading history…")).not.toBeOnTheScreen()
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
      expect(screen.queryByText("Loading history…")).not.toBeOnTheScreen();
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
      expect(screen.getByText("Loading history…")).toBeOnTheScreen();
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

test("the range can be changed while the host status is pending", async () => {
  const transport = createMockTransport({ autoTick: false });
  const ready =
    Promise.withResolvers<
      Awaited<ReturnType<typeof transport.listRemoteHosts>>
    >();
  jest.spyOn(transport, "listRemoteHosts").mockReturnValueOnce(ready.promise);
  await openModule(transport, "cpu");
  expect(await screen.findByLabelText("Loading CPU…")).toHaveProp(
    "accessibilityState",
    { busy: true }
  );
  await fireEvent.press(screen.getByRole("tab", { name: "1h, History range" }));
  await act(async () => ready.resolve([]));
  await waitFor(() =>
    expect(screen.queryByLabelText("Loading CPU…")).not.toBeOnTheScreen()
  );
  expect(
    screen.getByRole("tab", { name: "1h, History range", selected: true })
  ).toBeOnTheScreen();
});

test("a failed remote status read explains why the module cannot load", async () => {
  const transport = createMockTransport({
    scenarios: ["hosts-dashboard"],
    autoTick: false,
    historyRows: 2,
  });
  const [remote] = await transport.listRemoteHosts();
  if (!remote) throw new Error("The demo needs a remote host");
  transport.failNext("listRemoteHosts", phoneCommandFailures.statusEndpoint);
  transport.failNext("listRemoteHosts", phoneCommandFailures.statusEndpoint);
  const history = jest.spyOn(transport, "hostHistory");
  await openModule(transport, "cpu", remote.config.id);
  expect(
    await screen.findByRole(
      "alert",
      {
        name: "Couldn’t read connection status. Status endpoint unavailable.",
      },
      { timeout: 2000 }
    )
  ).toBeOnTheScreen();
  expect(history).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByRole("button", { name: "Retry" }));
  expect(
    await screen.findByRole("tab", {
      name: "15m, History range",
      selected: true,
    })
  ).toBeOnTheScreen();
  await waitFor(() =>
    expect(screen.queryByRole("alert")).not.toBeOnTheScreen()
  );
  expect(await screen.findByText("Connection off")).toBeOnTheScreen();
});

test("an offline host uses its last-seen host time on the module page", async () => {
  const transport = createMockTransport({
    scenarios: ["phone-errors"],
    autoTick: false,
    historyRows: 2,
  });
  await openModule(transport, "cpu", "phone-offline");
  expect(await screen.findByText("Offline since 14:02")).toBeOnTheScreen();
  expect(screen.queryByText(/Last synced through/)).toBeNull();
});

test("network identifies both series before scrubbing and history mounts only visible event rows", async () => {
  const transport = createMockTransport({ autoTick: false, historyRows: 2 });
  const events = Array.from(
    { length: 60 },
    (_, index) =>
      ({
        ...record,
        ts_ms: record.ts_ms + index * 1000,
        detail: {
          kind: "alert",
          rule_id: "network-download",
          rule_name: "Download",
          cause: {
            type: "threshold",
            metric: "net.rx_total",
            labels: [],
            value: index,
            op: "gt",
            threshold: 0,
            for_secs: 0,
          },
        },
      }) satisfies Event
  );
  observeHistory(transport, eventsReply(events));
  await openModule(transport, "network");
  await layoutChart();
  const first = events.at(0);
  const last = events.at(-1);
  if (!first || !last) throw new Error("The event list needs two endpoints");
  expect(await screen.findByText(eventLabel(last))).toBeOnTheScreen();
  expect(screen.queryByText(eventLabel(first))).not.toBeOnTheScreen();
  expect(screen.getByText("Download")).toBeOnTheScreen();
  expect(screen.getByText("Upload")).toBeOnTheScreen();
  expect(screen.getByText(/^↓ Download · /)).toBeOnTheScreen();
  expect(screen.getByText(/^↑ Upload · /)).toBeOnTheScreen();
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

test("an unsupported module link gives an unavailable state without reading history", async () => {
  const transport = createMockTransport({ autoTick: false, historyRows: 2 });
  const read = jest.spyOn(transport, "hostHistory");
  await openModule(transport, "disk");
  expect(screen.getByText("This module isn’t available.")).toBeOnTheScreen();
  expect(read).not.toHaveBeenCalled();
});

// A host that predates range totals sends none.
const NO_TOTALS = { measured_ms: null, integral: null };

test("the stat strip keys Avg and Peak to the unlabelled lead series in the host reply", async () => {
  const transport = createMockTransport({ autoTick: false });
  observeHistory(transport, async (request) => ({
    status: "ok",
    data: {
      ...cpuPage(request),
      stats: [
        {
          key: { metric: "cpu.total", labels: [["scope", "other"]] },
          avg: 88,
          peak: 99,
          ...NO_TOTALS,
        },
        {
          key: { metric: "cpu.system", labels: [] },
          avg: 77,
          peak: 98,
          ...NO_TOTALS,
        },
        {
          key: { metric: "cpu.total", labels: [] },
          avg:
            (request.to_ms ?? 0) - request.from_ms === 15 * MINUTE_MS
              ? 12.5
              : null,
          peak:
            (request.to_ms ?? 0) - request.from_ms === 15 * MINUTE_MS
              ? 91
              : null,
          ...NO_TOTALS,
        },
      ],
    },
  }));
  await openModule(transport, "cpu");
  await layoutChart();
  await waitFor(() =>
    expect(screen.getByLabelText("Avg")).toHaveAccessibilityValue({
      text: "12.5%",
    })
  );
  expect(screen.getByLabelText("Peak")).toHaveAccessibilityValue({
    text: "91%",
  });
  expect(screen.getByLabelText("Total")).toHaveAccessibilityValue({
    text: "—",
  });
  await act(() => transport.tick());
  expect(screen.getByLabelText("Total")).toHaveAccessibilityValue({
    text: "18%",
  });
  await selectMoreRange("Last 5 minutes");
  await waitFor(() =>
    expect(screen.getByLabelText("Peak")).toHaveAccessibilityValue({
      text: "—",
    })
  );
  expect(screen.getByLabelText("Avg")).toHaveAccessibilityValue({ text: "—" });
});

test("colliding events share two chart pills and keep the event list", async () => {
  const transport = createMockTransport({ autoTick: false });
  const clustered = Array.from(
    { length: 5 },
    (_, i): Event => ({
      ...record,
      ts_ms: now - 10 * MINUTE_MS + 1000 * i,
      detail: {
        kind: "sustained_process",
        process: `Build worker ${i}`,
        cpu_pct: 90,
        secs: 30,
      },
    })
  );
  observeHistory(transport, eventsReply(clustered));
  await openModule(transport, "cpu");
  await layoutChart();
  await layoutChart("history-chart-plot");
  const pills = await screen.findAllByLabelText(/^Build worker /);
  expect(pills.map(({ props }) => props.accessibilityLabel)).toEqual([
    "Build worker 0 at 90% CPU for 30 s",
    "Build worker 1 at 90% CPU for 30 s +3",
  ]);
  expect(
    screen.getByText(formatClockSeconds(now - 10 * MINUTE_MS))
  ).toBeOnTheScreen();
});

test("the mock host filters a power spike out of Network history and events", async () => {
  const transport = createMockTransport({ autoTick: false });
  const read = jest.spyOn(transport, "hostHistory");
  await openModule(transport, "network");
  await layoutChart();
  await layoutChart("history-chart-plot");
  expect(await screen.findByText("No events in this range")).toBeOnTheScreen();
  expect(screen.queryByText(/ANE.*Photos/)).not.toBeOnTheScreen();
  expect(read).toHaveBeenCalledWith(
    expect.objectContaining({ events_for: "network" })
  );
});

test("full process interest ranks grouped apps, shows the top ten, and stops on blur", async () => {
  const transport = createMockTransport({ autoTick: false, historyRows: 2 });
  const interest = jest.spyOn(transport, "setProcessInterest");
  await openModule(transport, "memory");
  await waitFor(() =>
    expect(interest).toHaveBeenCalledWith(
      MOCK_HOST_ID,
      true,
      { sort: [], limit: null, period_ms: null },
      expect.any(Number)
    )
  );
  expect(screen.getByLabelText("Waiting for live processes…")).toHaveProp(
    "accessibilityState",
    { busy: true }
  );
  await act(() => jest.advanceTimersByTimeAsync(1000));
  await act(() => transport.tick());
  const expected = [
    "Xcode",
    "com.docker.backend",
    "Safari",
    "Figma",
    "kernel_task",
    "node",
    "WindowServer",
    "Google Chrome",
    "Code",
    "mdworker_shared",
  ];
  await waitFor(() =>
    expect(
      screen.getAllByLabelText(new RegExp(`^(${expected.join("|")})$`))
    ).toHaveLength(10)
  );
  const rows = screen.getAllByLabelText(
    new RegExp(`^(${expected.join("|")})$`)
  );
  expect(rows).toEqual(expected.map((app) => screen.getByLabelText(app)));
  expect(screen.queryByLabelText("zsh")).not.toBeOnTheScreen();
  await act(() => router.push("/settings"));
  expect(await screen.findByText("Elsewhere")).toBeOnTheScreen();
  await waitFor(() =>
    expect(interest).toHaveBeenLastCalledWith(
      MOCK_HOST_ID,
      false,
      null,
      expect.any(Number)
    )
  );
});

test("VoiceOver steps past a leading partial bucket and reads a right-aligned shorter series", async () => {
  await renderWithProviders(
    <ModuleChart
      series={[
        { key: "total", label: "Total", values: [30, 40], step: 1 },
        { key: "system", label: "System", values: [7], step: 2 },
      ]}
      gaps={[]}
      ceiling={100}
      format={formatPercent}
      range={{ fromMs: now - MINUTE_MS, toMs: now, rolling: false }}
      events={[]}
      clockOffsetMs={0}
      height={160}
      grid={{ endMs: now - MINUTE_MS / 2, bucketMs: MINUTE_MS }}
      label="CPU history"
    />
  );
  const plot = screen.getByRole("adjustable", { name: "CPU history" });
  await fireEvent(plot, "accessibilityAction", {
    nativeEvent: { actionName: "increment" },
  });
  expect(plot).toHaveAccessibilityValue({
    text: `${formatClockSeconds(now - 1.5 * MINUTE_MS)}, 1 min avg, Total: 30%, System: No samples`,
  });
  await fireEvent(plot, "accessibilityAction", {
    nativeEvent: { actionName: "increment" },
  });
  expect(plot).toHaveAccessibilityValue({
    text: `${formatClockSeconds(now - 0.5 * MINUTE_MS)}, 1 min avg, Total: 40%, System: 7%`,
  });
});

test("Linux power reports that its host does not measure process energy", async () => {
  const transport = createMockTransport({
    scenarios: ["linux"],
    autoTick: false,
    historyRows: 2,
  });
  await openModule(transport, "power");
  await waitForLiveSubscriber(transport);
  await act(() => jest.advanceTimersByTimeAsync(1000));
  await act(() => transport.tick());
  expect(
    await screen.findByText(
      "Energy measurements are not available from this host."
    )
  ).toBeOnTheScreen();
  expect(screen.queryByText("0.0")).not.toBeOnTheScreen();
});

test("a failed process interest request reports the transport failure", async () => {
  const transport = createMockTransport({ autoTick: false, historyRows: 2 });
  const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
  const error = {
    kind: "internal",
    message: "Process stream unavailable.",
  } as const;
  transport.failNext("setProcessInterest", error);
  await openModule(transport, "cpu");
  expect(
    await screen.findByRole("alert", {
      name: "Couldn’t load live processes. Process stream unavailable.",
    })
  ).toBeOnTheScreen();
  expect(warn).toHaveBeenCalledTimes(1);
  expect(commandError(warn.mock.calls[0]?.[2])).toEqual(error);
});

test("a host that provides frames without processes shows their unavailable state", async () => {
  const transport = createMockTransport({ autoTick: false, historyRows: 2 });
  const interest = jest
    .spyOn(transport, "setProcessInterest")
    .mockResolvedValue({ status: "ok", data: null });
  await openModule(transport, "cpu");
  await waitFor(() => expect(interest).toHaveBeenCalled());
  expect(screen.getByText("Waiting for live processes…")).toBeOnTheScreen();
  await act(() => jest.advanceTimersByTimeAsync(1000));
  await act(() => transport.tick());
  expect(
    await screen.findByText("Processes are not available from this host")
  ).toBeOnTheScreen();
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
  expect(screen.getByText("Loading history…")).toBeOnTheScreen();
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
  expect(screen.getByText("Loading history…")).toBeOnTheScreen();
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
