import "react-native-gesture-handler/jestSetup";

import { MOCK_HOST_ID } from "@core/mock/fixtures";
import { createMockTransport, type MockTransport } from "@core/mock-transport";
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
import { act, fireEvent, screen, waitFor } from "@testing-library/react-native";

beforeEach(setModuleClock);
afterEach(() => {
  jest.useRealTimers();
});

const SECOND = 1000;
const LAYOUT = 7;
const RING_ROWS = 300;
const LONG_RANGE_MS = 7 * 24 * 60 * 60 * SECOND;

/** One row per module page: its route, the series its main chart reads, and that chart's name and plot height. */
const PAGES = [
  {
    module: "cpu",
    keys: ["cpu.total", "cpu.system"],
    chart: "CPU history",
    height: 220,
  },
  {
    module: "gpu",
    keys: ["gpu.util", "power.gpu"],
    chart: "GPU history",
    height: 200,
  },
  {
    module: "memory",
    keys: ["mem.pressure", "mem.used", "mem.cached", "mem.swap_used"],
    chart: /^Memory (pressure|used)/,
    height: 160,
  },
  {
    module: "power",
    keys: ["power.system"],
    chart: "Power & Sensors history",
    height: 220,
  },
  {
    module: "battery",
    keys: ["battery.charge"],
    chart: "Battery charge history",
    layoutId: "battery-charge-layout",
    height: 140,
  },
] as const;

type Page = (typeof PAGES)[number];

/** The test ID of the card that measures the page's plot width. */
function layoutIdOf(page: Page) {
  return "layoutId" in page ? page.layoutId : "history-plot-layout";
}

function mainChart(page: Page) {
  return screen.getByRole("adjustable", { name: page.chart });
}

/** Give the host a 1 s ring of `RING_ROWS` rows for the page's series, ending on the fake clock. */
async function fillRing(transport: MockTransport, keys: readonly string[]) {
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
      start_ms: MODULE_TEST_NOW - (RING_ROWS - 1) * SECOND,
      holds_ms: keys.map(() => SECOND),
      rows: Array.from({ length: RING_ROWS }, () => keys.map(() => 50)),
    });
  });
}

/** Seconds between the newest chart reading and the one before it, read from VoiceOver's value. */
async function secondsBetweenNewestReadings(page: Page) {
  const times: number[] = [];
  const readTime = () => {
    const text = mainChart(page).props.accessibilityValue?.text ?? "";
    const [, hours, minutes, seconds] = /(\d+):(\d+):(\d+)/.exec(text) ?? [];
    if (seconds === undefined) throw new Error(`No time in "${text}"`);
    times.push(Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds));
  };
  const act1 = (actionName: string) =>
    fireEvent(mainChart(page), "accessibilityAction", {
      nativeEvent: { actionName },
    });
  await act1("activate");
  readTime();
  await act1("decrement");
  readTime();
  const [newest, older] = times;
  return (newest ?? 0) - (older ?? 0);
}

async function openPage(transport: MockTransport, page: Page) {
  await openModule(transport, page.module, MOCK_HOST_ID);
  await layoutChart(layoutIdOf(page));
}

test.each(PAGES)(
  "$module draws 1 s ring points at 15 minutes",
  async (page) => {
    const transport = createMockTransport({ autoTick: false, historyRows: 0 });
    // The history read for stats and events never answers; the ring must not wait on it.
    jest
      .spyOn(transport, "hostHistory")
      .mockImplementation(() => new Promise(() => {}));
    await openPage(transport, page);
    await fillRing(transport, page.keys);
    expect(await secondsBetweenNewestReadings(page)).toBe(1);
    expect(mainChart(page)).not.toBeBusy();
  }
);

test.each(PAGES)("$module reads stored history at 7 days", async (page) => {
  const transport = createMockTransport({ autoTick: false, historyRows: 0 });
  const history = watchHistory(transport);
  await openModule(transport, page.module, MOCK_HOST_ID);
  await screen.findByRole("tab", { name: "More, History range" });
  await selectMoreRange("Last 7 days");
  await layoutChart(layoutIdOf(page));
  await fillRing(transport, page.keys);
  expect(history.read).toHaveBeenLastCalledWith(
    expect.objectContaining({ to_ms: expect.any(Number) })
  );
  const request = history.read.mock.calls.at(-1)?.[0];
  expect((request?.to_ms ?? 0) - (request?.from_ms ?? 0)).toBe(LONG_RANGE_MS);
  // Ring backfill no longer publishes live readings or forces a page render.
  await waitFor(() => expect(mainChart(page)).not.toBeBusy());
  expect(await secondsBetweenNewestReadings(page)).toBeGreaterThan(SECOND);
});

test.each(PAGES)("$module draws its main chart at $height pt", async (page) => {
  const transport = createMockTransport({ autoTick: false, historyRows: 0 });
  await openPage(transport, page);
  expect(mainChart(page)).toHaveStyle({ height: page.height });
});

test.each(PAGES)(
  "$module draws an empty chart, not zeros, when no series matches its keys",
  async (page) => {
    const transport = createMockTransport({ autoTick: false, historyRows: 0 });
    jest
      .spyOn(transport, "hostHistory")
      .mockImplementation(async (request) => ({
        status: "ok",
        data: {
          tier: "m1",
          bucket_ms: 60_000,
          complete_to_ms: request.to_ms ?? request.from_ms,
          series: [],
          gaps: [],
          stats: [],
          events: [],
          clamped: [],
        },
      }));
    await openPage(transport, page);
    await fillRing(transport, ["unrelated.metric"]);
    expect(
      await screen.findByText("No samples in this range")
    ).toBeOnTheScreen();
  }
);

test("a failed first history read leaves the ring interactive with a retry for events and statistics", async () => {
  const transport = createMockTransport({ autoTick: false, historyRows: 0 });
  const page = PAGES[0];
  await openModule(transport, page.module);
  await screen.findByRole("tab", { name: "More, History range" });
  await selectMoreRange("Last 7 days");
  await layoutChart();
  await fillRing(transport, page.keys);
  await waitFor(() => expect(mainChart(page)).not.toBeBusy());
  transport.failNext("hostHistory", {
    kind: "remote_unreachable",
    message: "Connection interrupted",
  });
  await fireEvent.press(
    screen.getByRole("tab", { name: "15m, History range" })
  );
  expect(await secondsBetweenNewestReadings(page)).toBe(1);
  await screen.findByText(
    "This host isn't connected, so its history can't be read now."
  );
  const retry = await screen.findByRole("button", { name: "Retry" });
  await fireEvent.press(retry);
  expect(await screen.findByText("No events in this range")).toBeOnTheScreen();
  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
});
