/** Module states: live-versus-history note, embedded battery range, thermal time axis, and truncated events. */
import "react-native-gesture-handler/jestSetup";

import type {
  Event,
  HostHistoryPage,
  HostHistoryRequest,
} from "@core/generated/types";
import { createMockTransport, type MockTransport } from "@core/mock-transport";
import { DAY_MS, HOUR_MS, MINUTE_MS } from "@core/time-grid";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  jest,
  test,
} from "@jest/globals";
import {
  layoutChart,
  MODULE_TEST_NOW,
  openModule,
  selectMoreRange,
  setModuleClock,
  waitForLiveSubscriber,
  watchHistory,
} from "@test/helpers/module-screen";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react-native";
import * as ReactNative from "react-native";
import { HISTORY_RANGE_NOTE } from "@/module/module-frame";

const SECOND = 1000;
const LAYOUT = 13;
const RING_ROWS = 60;
const EDGE = Math.floor(MODULE_TEST_NOW / SECOND) * SECOND;

const MODULE_PAGES = [
  {
    module: "cpu",
    keys: ["cpu.total", "cpu.system"],
    layoutId: "history-plot-layout",
  },
  {
    module: "gpu",
    keys: ["gpu.util", "power.gpu"],
    layoutId: "history-plot-layout",
  },
  {
    module: "memory",
    keys: ["mem.pressure", "mem.used", "mem.cached", "mem.swap_used"],
    layoutId: "history-plot-layout",
  },
  {
    module: "power",
    keys: ["power.system"],
    layoutId: "history-plot-layout",
  },
  {
    module: "network",
    keys: ["net.rx_total", "net.tx_total"],
    layoutId: "history-plot-layout",
  },
  {
    module: "battery",
    keys: ["battery.charge"],
    layoutId: "battery-charge-layout",
  },
] as const;

beforeEach(() => {
  setModuleClock();
  jest
    .spyOn(ReactNative.Dimensions, "get")
    .mockReturnValue({ width: 390, height: 844, scale: 3, fontScale: 1 });
});

afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

async function pushRing(transport: MockTransport, keys: readonly string[]) {
  await waitForLiveSubscriber(transport);
  await act(() => {
    transport.push({
      kind: "layout",
      layout_no: LAYOUT,
      series: keys.map((metric) => ({ metric, labels: [] })),
      kinds: keys.map(() => "gauge"),
    });
    transport.push({
      kind: "backfill",
      layout_no: LAYOUT,
      timeline: 0,
      interval_ms: SECOND,
      start_ms: EDGE - (RING_ROWS - 1) * SECOND,
      holds_ms: keys.map(() => SECOND),
      rows: Array.from({ length: RING_ROWS }, () => keys.map(() => 45)),
    });
  });
}

function sampleEvent(index: number): Event {
  const ts = MODULE_TEST_NOW - (index + 1) * 1000;
  return {
    ts_ms: ts,
    start_ms: ts,
    detail: {
      kind: "sustained_process",
      process: `Worker ${index}`,
      cpu_pct: 80,
      secs: 30,
    },
    processes: [`Worker ${index}`],
  };
}

function emptyPage(
  request: HostHistoryRequest,
  overrides: Partial<HostHistoryPage> = {}
): HostHistoryPage {
  return {
    tier: "m1",
    bucket_ms: MINUTE_MS,
    complete_to_ms: request.to_ms ?? request.from_ms,
    series: [],
    gaps: [],
    events: [],
    stats: [],
    clamped: [],
    ...overrides,
  };
}

describe("Live-versus-history note", () => {
  test.each(MODULE_PAGES)(
    "$module hides the note on 15m and 1h ring charts and shows it at 7d",
    async ({ module, keys, layoutId }) => {
      const transport = createMockTransport({
        autoTick: false,
        historyRows: 0,
      });
      await openModule(transport, module);
      await layoutChart(layoutId);
      await pushRing(transport, keys);

      expect(screen.queryByText(HISTORY_RANGE_NOTE)).not.toBeOnTheScreen();

      await fireEvent.press(
        screen.getByRole("tab", { name: "1h, History range" })
      );
      expect(screen.queryByText(HISTORY_RANGE_NOTE)).not.toBeOnTheScreen();

      await selectMoreRange("Last 7 days");
      expect(await screen.findByText(HISTORY_RANGE_NOTE)).toBeOnTheScreen();

      // Returning to a ring range clears the note.
      await fireEvent.press(
        screen.getByRole("tab", { name: "15m, History range" })
      );
      await waitFor(() =>
        expect(screen.queryByText(HISTORY_RANGE_NOTE)).not.toBeOnTheScreen()
      );
    }
  );

  test("shows the note under compact demand at 15m and clears it when raw ring rows arrive", async () => {
    const transport = createMockTransport({ autoTick: false, historyRows: 0 });
    jest
      .spyOn(transport, "hostHistory")
      .mockImplementation(async (request) => ({
        status: "ok",
        data: emptyPage(request, {
          series: [
            {
              key: { metric: "cpu.total", labels: [] },
              hold_ms: 0,
              points: [{ t: request.from_ms, min: 30, avg: 30, max: 30 }],
            },
          ],
        }),
      }));

    await openModule(transport, "cpu");
    await layoutChart();
    await waitForLiveSubscriber(transport);

    // Compact frames deliver held values with null raw values -> history fallback.
    await act(() => {
      transport.push({
        kind: "layout",
        layout_no: LAYOUT,
        series: [
          { metric: "cpu.total", labels: [] },
          { metric: "cpu.system", labels: [] },
        ],
        kinds: ["gauge", "gauge"],
      });
      transport.push({
        kind: "frame",
        ts_ms: EDGE + SECOND,
        layout_no: LAYOUT,
        timeline: 0,
        values: [null, null],
        held: [28, 6],
      });
    });

    expect(await screen.findByText(HISTORY_RANGE_NOTE)).toBeOnTheScreen();

    // Full demand brings a raw ring frame -> chart switches to ring, note hides.
    await act(() => {
      transport.push({
        kind: "frame",
        ts_ms: EDGE + 2 * SECOND,
        layout_no: LAYOUT,
        timeline: 0,
        values: [32, 7],
        held: [32, 7],
      });
    });

    await waitFor(() =>
      expect(screen.queryByText(HISTORY_RANGE_NOTE)).not.toBeOnTheScreen()
    );
  });
});

describe("Live-versus-history note by connection", () => {
  async function pushCompactFrame(transport: MockTransport) {
    await waitForLiveSubscriber(transport);
    await act(() => {
      transport.push({
        kind: "layout",
        layout_no: LAYOUT,
        series: [{ metric: "cpu.total", labels: [] }],
        kinds: ["gauge"],
      });
      transport.push({
        kind: "frame",
        ts_ms: EDGE + SECOND,
        layout_no: LAYOUT,
        timeline: 0,
        values: [null],
        held: [28],
      });
    });
  }

  test("a 24 hour chart shows the note", async () => {
    const transport = createMockTransport({ autoTick: false, historyRows: 0 });
    await openModule(transport, "cpu");
    await layoutChart();
    await selectMoreRange("Last 1 day");
    expect(await screen.findByText(HISTORY_RANGE_NOTE)).toBeOnTheScreen();
  });

  test("a compact-demand host at 15m drops the note once its live frames go stale", async () => {
    const transport = createMockTransport({ autoTick: false, historyRows: 0 });
    await openModule(transport, "cpu");
    await layoutChart();
    await pushCompactFrame(transport);
    expect(await screen.findByText(HISTORY_RANGE_NOTE)).toBeOnTheScreen();

    await act(() => jest.advanceTimersByTimeAsync(3500));
    await waitFor(() =>
      expect(screen.queryByText(HISTORY_RANGE_NOTE)).not.toBeOnTheScreen()
    );
  });

  test("an offline host at 15m shows no note beside its connection notice", async () => {
    const transport = createMockTransport({
      scenarios: ["phone-errors"],
      autoTick: false,
      historyRows: 2,
    });
    await openModule(transport, "cpu", "phone-offline");
    expect(await screen.findByText("Offline since 14:02")).toBeOnTheScreen();
    expect(screen.queryByText(HISTORY_RANGE_NOTE)).not.toBeOnTheScreen();
  });
});

describe("Power & Sensors embedded battery range and thermal time axis", () => {
  test("embedded battery chart follows the global range across 15m, 1h and 7d instead of 24h", async () => {
    const transport = createMockTransport({ autoTick: false, historyRows: 2 });
    const history = watchHistory(transport);

    await openModule(transport, "power");
    await waitForLiveSubscriber(transport);
    await act(() => transport.tick());
    await layoutChart("battery-charge-layout", 310);

    const batteryWindows = () =>
      history.read.mock.calls
        .map(([request]) => request)
        .filter((request) => request.series[0]?.metric === "battery.charge")
        .map((request) => (request.to_ms ?? 0) - request.from_ms);

    await waitFor(() => expect(batteryWindows()).toContain(15 * MINUTE_MS));
    expect(batteryWindows()).not.toContain(DAY_MS);
    expect(
      screen.getByRole("header", { name: "Battery charge" })
    ).toBeOnTheScreen();
    expect(
      screen.queryByRole("header", { name: "Battery charge, last 24 hours" })
    ).not.toBeOnTheScreen();

    await fireEvent.press(
      screen.getByRole("tab", { name: "1h, History range" })
    );
    await waitFor(() => expect(batteryWindows()).toContain(HOUR_MS));
    expect(batteryWindows()).not.toContain(DAY_MS);

    await selectMoreRange("Last 7 days");
    await waitFor(() => expect(batteryWindows()).toContain(7 * DAY_MS));
    expect(batteryWindows()).not.toContain(DAY_MS);
  });

  test("thermal heatmap draws a time axis that follows range changes on Mac zones and Linux sensors", async () => {
    const transport = createMockTransport({ autoTick: false, historyRows: 2 });
    await openModule(transport, "power");
    await waitForLiveSubscriber(transport);
    await act(() => transport.tick());
    await layoutChart("thermal-heatmap-layout", 340);

    const axis = await screen.findByTestId("thermal-time-axis");
    expect(within(axis).getByText("now")).toBeOnTheScreen();
    expect(within(axis).getByText("14:55")).toBeOnTheScreen();

    await selectMoreRange("Last 7 days");
    await waitFor(() =>
      expect(within(axis).queryByText("14:55")).not.toBeOnTheScreen()
    );
    expect(within(axis).getByText("now")).toBeOnTheScreen();
    expect(within(axis).getAllByText(/^Nov \d+$/).length).toBeGreaterThan(0);
  });

  test("thermal heatmap draws a time axis for Linux named temperature sensors", async () => {
    const transport = createMockTransport({
      autoTick: false,
      historyRows: 2,
      scenarios: ["linux"],
    });
    await openModule(transport, "power");
    await waitForLiveSubscriber(transport);
    await act(() => transport.tick());
    await layoutChart("thermal-heatmap-layout", 340);

    const axis = await screen.findByTestId("thermal-time-axis");
    expect(within(axis).getByText("now")).toBeOnTheScreen();
  });
});

describe("Truncated events list", () => {
  test("says how many events are shown and that older ones are omitted when clamped", async () => {
    const transport = createMockTransport({ autoTick: false, historyRows: 0 });
    const events = Array.from({ length: 5 }, (_, index) => sampleEvent(index));
    jest
      .spyOn(transport, "hostHistory")
      .mockImplementation(async (request) => ({
        status: "ok",
        data: emptyPage(request, {
          events,
          clamped: [{ kind: "events" }],
        }),
      }));

    await openModule(transport, "cpu");
    await layoutChart();

    expect(
      await screen.findByText(
        "Showing the latest 5 events. Older events in this range are omitted."
      )
    ).toBeOnTheScreen();
  });

  test("omits the truncation notice when the reply did not clamp events", async () => {
    const transport = createMockTransport({ autoTick: false, historyRows: 0 });
    const events = Array.from({ length: 3 }, (_, index) => sampleEvent(index));
    jest
      .spyOn(transport, "hostHistory")
      .mockImplementation(async (request) => ({
        status: "ok",
        data: emptyPage(request, {
          events,
          clamped: [{ kind: "points" }],
        }),
      }));

    await openModule(transport, "cpu");
    await layoutChart();

    expect(await screen.findByText(/Worker 0/)).toBeOnTheScreen();
    expect(
      screen.queryByText(/Older events in this range are omitted/)
    ).not.toBeOnTheScreen();
  });
});

test.each([
  { module: "cpu", id: "core-heatmap-layout" },
  { module: "power", id: "battery-charge-layout" },
  { module: "power", id: "thermal-heatmap-layout" },
])(
  "$id preserves its own fifteen-minute scale while an hour loads",
  async ({ module, id }) => {
    const transport = createMockTransport({ autoTick: false, historyRows: 2 });
    const history = watchHistory(transport);
    await openModule(transport, module);
    await waitForLiveSubscriber(transport);
    await act(() => transport.tick());
    await layoutChart(id, 340);
    const card = () => within(screen.getByTestId(id));
    if (id === "core-heatmap-layout") {
      await card().findByRole("image", { name: /cores with history/ });
    } else if (id === "battery-charge-layout") {
      await waitFor(() =>
        expect(
          card().getByRole("adjustable", { name: "Battery charge history" })
        ).toBeEnabled()
      );
    } else {
      await waitFor(() =>
        expect(
          card().getByRole("image", { name: /SoC thermal zones/ })
        ).not.toBeBusy()
      );
    }
    history.read.mockImplementation(() => new Promise<never>(() => {}));
    await fireEvent.press(
      screen.getByRole("tab", { name: "1h, History range" })
    );
    expect(card().getByText("Showing 15m · loading 1h")).toBeOnTheScreen();
    if (id === "battery-charge-layout") {
      expect(
        card().getByRole("adjustable", { name: "Battery charge history" })
      ).toBeDisabled();
    }
    await layoutChart(id, 420);
    expect(card().queryByText(/Showing 15m/)).toBeNull();
  }
);
