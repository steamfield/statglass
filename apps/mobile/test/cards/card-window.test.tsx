/** Host card grids through the mock live stream and history transport. */
import type {
  HostHistoryPage,
  HostHistoryRequest,
} from "@core/generated/types";
import { MOCK_HOST_ID } from "@core/mock/fixtures";
import { createMockTransport, type MockTransport } from "@core/mock-transport";
import { MINUTE_MS } from "@core/time-grid";
import type { MirrorBarsData } from "@core/widget-models/mirror-bars";
import type { StreamAreaData } from "@core/widget-models/stream-area";
import { afterEach, beforeEach, expect, jest, test } from "@jest/globals";
import { statusMessage } from "@test/helpers/live-messages";
import { mockAppState } from "@test/helpers/mock-app-state";
import { renderWithProviders } from "@test/render";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react-native";
import { ExpoRoot } from "expo-router";
import { getMockContext } from "expo-router/testing-library";
import { useLayoutEffect } from "react";
import { Pressable } from "react-native";
import { useHostLiveSubscription } from "@/data/live";
import { useCompactStream, useNetworkBars } from "@/data/live-stream";
import { usePhoneSettingsActions } from "@/data/phone-settings";
import { LiveCard } from "@/host/live-card";

// Align the newest row to the start of a 23 s mirror bucket and a 5 s area bucket.
const edge = Math.floor(Date.UTC(2026, 10, 24, 15, 2, 8) / 115_000) * 115_000;
const shortWindow = 5 * MINUTE_MS;
const longWindow = 15 * MINUTE_MS;
const keys = ["cpu.total", "gpu.util", "net.tx_total", "net.rx_total"];
const ringValues = [20, 30, 20_000, 40_000];
const past = [90, 75, 40_000, 80_000];
const layout = 42;
const child = { includeHiddenElements: true };
const noop = () => {};

type ChartData = {
  cpu?: StreamAreaData;
  gpu?: StreamAreaData;
  network?: MirrorBarsData;
};

function StreamData({ card, data }: { card: "cpu" | "gpu"; data: ChartData }) {
  const stream = useCompactStream(MOCK_HOST_ID, {
    seriesKey: card === "cpu" ? "cpu.total" : "gpu.util",
    subject: card === "cpu" ? "CPU" : "GPU",
    accent: card,
    height: 40,
  });
  useLayoutEffect(() => {
    data[card] = stream;
  }, [card, data, stream]);
  return null;
}

function NetworkData({ data, compact }: { data: ChartData; compact: boolean }) {
  const bars = useNetworkBars(MOCK_HOST_ID, compact);
  useLayoutEffect(() => {
    data.network = bars;
  }, [data, bars]);
  return null;
}

function Cards({
  onlyCpu,
  compactNetwork,
  data,
}: {
  onlyCpu: boolean;
  compactNetwork: boolean;
  data: ChartData;
}) {
  useHostLiveSubscription(MOCK_HOST_ID);
  const { set } = usePhoneSettingsActions();
  const chrome = {
    host: MOCK_HOST_ID,
    compact: false,
    stale: false,
    totalBytes: null,
    includeBattery: false,
    macOs: true,
    onOpen: noop,
    onToggleDensity: noop,
    onLongPress: noop,
  };
  return (
    <>
      <LiveCard {...chrome} card="cpu" />
      <StreamData card="cpu" data={data} />
      {!onlyCpu && <LiveCard {...chrome} card="gpu" />}
      {!onlyCpu && <StreamData card="gpu" data={data} />}
      {!onlyCpu && <LiveCard {...chrome} card="network" />}
      {!onlyCpu && <NetworkData data={data} compact={compactNetwork} />}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Use a five-minute window"
        onPress={() => set({ chartWindowMs: shortWindow })}
      />
    </>
  );
}

function chart(subject: string, minutes: number, busy = false) {
  const card = screen.getByRole("button", { name: new RegExp(`^${subject},`) });
  return within(card).getByRole("image", {
    ...child,
    busy,
    name: new RegExp(`^${subject}.*last ${minutes} minutes`),
  });
}

function historyReply(request: HostHistoryRequest): HostHistoryPage {
  const points = Math.min(request.max_points, 90);
  const span = (request.to_ms ?? edge) - request.from_ms;
  const bucket_ms = span / points;
  const start = edge - span;
  return {
    tier: "live1s",
    bucket_ms,
    complete_to_ms: request.to_ms ?? edge,
    series: request.series.map((key) => {
      const avg = past[keys.indexOf(key.metric)] ?? 0;
      return {
        key,
        hold_ms: bucket_ms,
        points: [0, 1, 3, points - 1].map((index) => ({
          t: start + index * bucket_ms,
          avg,
          min: avg,
          max: avg,
        })),
      };
    }),
    gaps: [],
    events: [],
    stats: [],
    clamped: [],
  };
}

function serveHistory(transport: MockTransport) {
  return jest
    .spyOn(transport, "hostHistory")
    .mockImplementation(async (request) => ({
      status: "ok",
      data: historyReply(request),
    }));
}

async function renderCards(
  transport: MockTransport,
  chartWindowMs: number,
  {
    onlyCpu = false,
    compactNetwork = false,
    paused = false,
    backfill = true,
    interval = 1000,
    rows: rowCount,
    statusInterval = interval,
  }: {
    onlyCpu?: boolean;
    compactNetwork?: boolean;
    paused?: boolean;
    backfill?: boolean;
    interval?: number;
    rows?: number;
    statusInterval?: number;
  } = {}
) {
  const rows = rowCount ?? shortWindow / interval + 1;
  const data: ChartData = {};
  const routes = getMockContext({
    index: () => (
      <Cards onlyCpu={onlyCpu} compactNetwork={compactNetwork} data={data} />
    ),
  });
  await renderWithProviders(<ExpoRoot context={routes} location="/" />, {
    transport,
    settings: { chartWindowMs },
  });
  await waitFor(() => expect(transport.subscriberCount()).toBe(1));
  await act(() => {
    transport.push(statusMessage(statusInterval, { paused }));
    transport.push({
      kind: "layout",
      layout_no: layout,
      series: keys.map((metric) => ({ metric, labels: [] })),
      kinds: ["gauge", "gauge", "rate", "rate"],
    });
    if (!backfill) return;
    transport.push({
      kind: "backfill",
      layout_no: layout,
      timeline: 0,
      interval_ms: interval,
      start_ms: edge - (rows - 1) * interval,
      holds_ms: keys.map(() => interval),
      rows: Array.from({ length: rows }, (_, index) =>
        interval === 1000 && index === rows - 2
          ? keys.map(() => null)
          : ringValues
      ),
    });
  });
  return data;
}

function expectRequest(
  request: HostHistoryRequest | undefined,
  metrics: string[],
  slots: number
) {
  expect(request).toEqual({
    host: MOCK_HOST_ID,
    series: metrics.map((metric) => ({ metric, labels: [] })),
    max_points: slots,
    from_ms: expect.any(Number),
    to_ms: expect.any(Number),
    events_for: null,
  });
  expect((request?.to_ms ?? 0) - (request?.from_ms ?? 0)).toBe(longWindow);
  expect(request?.from_ms).toBeLessThan(edge - shortWindow);
  expect(request?.to_ms).toBeGreaterThanOrEqual(edge);
}

let setAppState: ReturnType<typeof mockAppState>;

beforeEach(() => {
  jest.useFakeTimers({ now: edge });
  setAppState = mockAppState();
});

afterEach(() => {
  jest.useRealTimers();
});

function fiveMinuteValues(value: number) {
  return [...Array<number>(298).fill(value), null, value];
}

test("a ring starting exactly five minutes before the live edge draws CPU and GPU without a history read", async () => {
  const transport = createMockTransport({ autoTick: false, historyRows: 0 });
  const history = jest.spyOn(transport, "hostHistory");
  const data = await renderCards(transport, shortWindow);
  // Let status and query notifications from the backfill run through the next tick.
  await act(() => jest.advanceTimersByTimeAsync(1000));

  expect(chart("CPU", 5)).toBeOnTheScreen();
  expect(chart("GPU", 5)).toBeOnTheScreen();
  expect(screen.getAllByText("5m", child)).toHaveLength(2);
  expect(data.cpu?.series[0]?.values).toEqual(fiveMinuteValues(20));
  expect(data.gpu?.series[0]?.values).toEqual(fiveMinuteValues(30));
  expect(history).not.toHaveBeenCalled();
});

test("the first row at the oldest bucket start needs no history", async () => {
  const transport = createMockTransport({ autoTick: false, historyRows: 0 });
  const history = jest.spyOn(transport, "hostHistory");
  const data = await renderCards(transport, shortWindow, { rows: 300 });
  await act(() => jest.advanceTimersByTimeAsync(1000));

  expect(chart("CPU", 5)).toBeOnTheScreen();
  expect(data.cpu?.series[0]?.values).toEqual(fiveMinuteValues(20));
  expect(history).not.toHaveBeenCalled();
});

test("a ten-second host fills the same five-minute plot with 30 buckets", async () => {
  const transport = createMockTransport({ autoTick: false, historyRows: 0 });
  const history = jest.spyOn(transport, "hostHistory");
  const data = await renderCards(transport, shortWindow, { interval: 10_000 });
  expect(chart("CPU", 5)).toBeOnTheScreen();
  expect(chart("GPU", 5)).toBeOnTheScreen();
  expect(chart("Network", 5)).toBeOnTheScreen();
  expect(data.cpu?.series[0]?.values).toEqual(Array<number>(30).fill(20));
  expect(data.gpu?.series[0]?.values).toEqual(Array<number>(30).fill(30));
  expect(data.network?.up).toEqual(Array<number>(30).fill(20_000));
  expect(data.network?.down).toEqual(Array<number>(30).fill(40_000));
  expect(data.cpu?.intervalMs).toBe(10_000);
  expect(data.network?.intervalMs).toBe(10_000);
  expect(history).not.toHaveBeenCalled();
});

test("on a paused host with ring data, the history request ends where the plot stops", async () => {
  jest.setSystemTime(edge + 10 * MINUTE_MS);
  const transport = createMockTransport({ autoTick: false, historyRows: 0 });
  const history = serveHistory(transport);
  const data = await renderCards(transport, longWindow, {
    onlyCpu: true,
    paused: true,
  });
  await waitFor(() => expect(history).toHaveBeenCalledTimes(1));
  expect(history.mock.calls[0]?.[0]).toMatchObject({
    from_ms: edge - longWindow,
    to_ms: edge,
  });
  await waitFor(() => expect(data.cpu?.series[0]?.values[0]).toBe(90));
  await act(() => jest.advanceTimersByTimeAsync(MINUTE_MS));
  expect(history).toHaveBeenCalledTimes(1);
  expect(data.cpu?.tEndMs).toBe(edge);
  expect(data.cpu?.series[0]?.values[0]).toBe(90);
  expect(data.cpu?.series[0]?.values.at(-1)).toBe(20);
});

test("a paused host without live rows can draw stored history", async () => {
  const transport = createMockTransport({ autoTick: false, historyRows: 0 });
  const history = serveHistory(transport);
  const data = await renderCards(transport, longWindow, {
    onlyCpu: true,
    paused: true,
    backfill: false,
  });
  await waitFor(() => {
    expect(history).toHaveBeenCalledTimes(1);
    expect(chart("CPU", 15)).toBeOnTheScreen();
    expect(data.cpu?.series[0]?.values).toEqual([
      90,
      90,
      null,
      90,
      ...Array<null>(85).fill(null),
      90,
    ]);
  });
  expectRequest(history.mock.calls[0]?.[0], ["cpu.total"], 500);
});

test("15-minute CPU and GPU cards stitch 900 points and follow a settings change", async () => {
  const transport = createMockTransport({ autoTick: false, historyRows: 0 });
  const release = Promise.withResolvers<void>();
  const history = jest
    .spyOn(transport, "hostHistory")
    .mockImplementation(async (request) => {
      await release.promise;
      return { status: "ok", data: historyReply(request) };
    });
  const data = await renderCards(transport, longWindow);
  await waitFor(() => expect(chart("CPU", 15, true)).toBeOnTheScreen());
  expect(chart("GPU", 15, true)).toBeOnTheScreen();
  expect(
    chart("CPU", 15, true).queryAll((node) => node.type === "RNSVGPath").length
  ).toBeGreaterThan(0);
  expect(
    within(chart("Network", 15, true)).getAllByTestId("mirror-bar", child)
      .length
  ).toBeGreaterThan(0);
  await act(() => release.resolve());

  function expected(stored: number, recent: number) {
    // The first point starts one second into the first ten-second history bucket.
    const buckets = Array<number | null>(900).fill(null);
    buckets.fill(stored, 0, 19);
    buckets.fill(stored, 29, 39);
    buckets.fill(recent, 599);
    buckets[898] = null;
    return buckets;
  }

  await waitFor(() => {
    expect(chart("CPU", 15)).toHaveStyle({ height: 88 });
    expect(chart("GPU", 15)).toHaveStyle({ height: 88 });
    expect(data.cpu?.series[0]?.values).toEqual(expected(90, 20));
    expect(data.gpu?.series[0]?.values).toEqual(expected(75, 30));
  });
  expect(screen.getAllByText("15m", child)).toHaveLength(2);
  expectRequest(
    history.mock.calls.find(
      ([request]) => request.series[0]?.metric === "cpu.total"
    )?.[0],
    ["cpu.total"],
    500
  );
  expectRequest(
    history.mock.calls.find(
      ([request]) => request.series[0]?.metric === "gpu.util"
    )?.[0],
    ["gpu.util"],
    500
  );

  function frame(seconds: number, cpu: number, gpu: number) {
    return act(async () => {
      await jest.advanceTimersByTimeAsync(1000);
      transport.push({
        kind: "frame",
        layout_no: layout,
        timeline: 0,
        ts_ms: edge + seconds * 1000,
        values: [cpu, gpu, 58_000, 116_000],
        held: [cpu, gpu, 58_000, 116_000],
      });
    });
  }
  await frame(1, 90, 86);
  expect(data.cpu?.series[0]?.values).toEqual([
    ...expected(90, 20).slice(1),
    90,
  ]);
  expect(data.gpu?.series[0]?.values).toEqual([
    ...expected(75, 30).slice(1),
    86,
  ]);
  expect(data.cpu?.intervalMs).toBe(1000);
  expect(data.cpu?.tEndMs).toBe(edge + 1000);

  await frame(2, 40, 36);
  expect(data.cpu?.series[0]?.values).toEqual([
    ...expected(90, 20).slice(2),
    90,
    40,
  ]);
  expect(data.gpu?.series[0]?.values).toEqual([
    ...expected(75, 30).slice(2),
    86,
    36,
  ]);
  expect(data.cpu?.tEndMs).toBe(edge + 2000);
  expect(history).toHaveBeenCalledTimes(3);

  await fireEvent.press(
    screen.getByRole("button", { name: "Use a five-minute window" })
  );
  expect(chart("CPU", 5)).toBeOnTheScreen();
  expect(chart("GPU", 5)).toBeOnTheScreen();
  expect(chart("Network", 5)).toBeOnTheScreen();
  expect(screen.getAllByText("5m", child)).toHaveLength(2);
  expect(screen.getByText("40%", child)).toBeOnTheScreen();
  expect(data.cpu?.series[0]?.values).toEqual([
    ...fiveMinuteValues(20).slice(2),
    90,
    40,
  ]);
  expect(history).toHaveBeenCalledTimes(3);
});

test("a failed history read leaves the older CPU slots blank and the ring visible", async () => {
  const transport = createMockTransport({ autoTick: false, historyRows: 0 });
  transport.failNext("hostHistory", {
    kind: "remote_unsupported",
    message: "Host is too old to read history.",
  });
  const history = jest.spyOn(transport, "hostHistory");
  const data = await renderCards(transport, longWindow, { onlyCpu: true });
  const request = await waitFor(() => {
    expect(history).toHaveBeenCalled();
    return history.mock.calls[0]?.[0];
  });
  expectRequest(request, ["cpu.total"], 500);
  await waitFor(() => {
    expect(chart("CPU", 15)).toBeOnTheScreen();
    expect(data.cpu?.series[0]?.values).toEqual([
      ...Array<null>(599).fill(null),
      20,
      ...fiveMinuteValues(20),
    ]);
  });
});

test("a failed history refresh keeps the older CPU slots from the last good reply", async () => {
  const transport = createMockTransport({ autoTick: false, historyRows: 0 });
  const history = jest
    .spyOn(transport, "hostHistory")
    .mockImplementation(async (request) => {
      const reply = historyReply(request);
      const [series] = reply.series;
      const points = Array.from(
        { length: longWindow / reply.bucket_ms },
        (_, index) => ({
          t: edge - longWindow + index * reply.bucket_ms,
          avg: 90,
          min: 90,
          max: 90,
        })
      );
      return {
        status: "ok",
        data: { ...reply, series: series ? [{ ...series, points }] : [] },
      };
    });
  const data = await renderCards(transport, longWindow, { onlyCpu: true });
  await waitFor(() => expect(data.cpu?.series[0]?.values[0]).toBe(90));

  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();

  history.mockImplementation(async () => ({
    status: "error",
    error: { kind: "internal", message: "History read failed." },
  }));
  // Keep the stream live while the minute refresh comes due and fails.
  for (let second = 1; second <= 75; second++) {
    await act(async () => {
      await jest.advanceTimersByTimeAsync(1000);
      transport.push({
        kind: "frame",
        layout_no: layout,
        timeline: 0,
        ts_ms: edge + second * 1000,
        values: ringValues,
        held: ringValues,
      });
    });
  }
  expect(history.mock.calls.length).toBeGreaterThan(1);
  expect(data.cpu?.series[0]?.values[0]).toBe(90);
  expect(data.cpu?.series[0]?.values.at(-1)).toBe(20);
  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  expect(screen.queryByText(/history/i)).toBeNull();
});

test("Network requests both directions once and draws old and new mirrored bars with gaps", async () => {
  const transport = createMockTransport({ autoTick: false, historyRows: 0 });
  const history = serveHistory(transport);
  const data = await renderCards(transport, longWindow);
  function expected(stored: number, recent: number) {
    const buckets = Array<number | null>(39).fill(null);
    buckets[0] = buckets[2] = stored;
    return buckets.fill(recent, 24);
  }
  await waitFor(() => {
    expect(chart("Network", 15)).toBeOnTheScreen();
    expect(data.network?.up).toEqual(expected(40_000, 20_000));
    expect(data.network?.down).toEqual(expected(80_000, 40_000));
  });
  expectRequest(
    history.mock.calls.find(([request]) => request.max_points === 40)?.[0],
    keys.slice(2),
    40
  );
  expect(data.network?.intervalMs).toBe(23_000);
  expect(data.network?.tEndMs).toBe(edge);
});

test.each([
  { density: "Overview", compactNetwork: false, up: [40_000, null, 40_000] },
  { density: "compact", compactNetwork: true, up: [40_000, 40_000, null] },
])(
  "a stored Network bar half inside a gap keeps its measured average at $density density",
  async ({ compactNetwork, up }) => {
    const transport = createMockTransport({ autoTick: false, historyRows: 0 });
    jest.spyOn(transport, "hostHistory").mockImplementation(async (request) => {
      const page = historyReply(request);
      const first = page.series[0]?.points[0]?.t ?? 0;
      // Asleep from the middle of the oldest stored bucket to the middle of the next.
      const gap = {
        start_ms: first + page.bucket_ms / 2,
        end_ms: first + page.bucket_ms * 1.5,
        module: null,
        reason: "sleep" as const,
      };
      return { status: "ok", data: { ...page, gaps: [gap] } };
    });
    const data = await renderCards(transport, longWindow, { compactNetwork });
    await waitFor(() => {
      expect(data.network?.up.slice(0, 3)).toEqual(up);
      expect(data.network?.down.slice(0, 3)).toEqual(
        up.map((value) => (value === null ? null : value * 2))
      );
    });
  }
);

function cpuFrame(
  transport: MockTransport,
  elapsedMs: number,
  cpu: number | null
) {
  return act(() =>
    transport.push({
      kind: "frame",
      layout_no: layout,
      timeline: 0,
      ts_ms: edge + elapsedMs,
      values: [cpu, null, null, null],
      held: [cpu ?? 45, null, null, null],
    })
  );
}

test("the bucket ending on the first ring row takes history, even with a zero status interval", async () => {
  const transport = createMockTransport({ autoTick: false, historyRows: 0 });
  serveHistory(transport);
  const cards = await renderCards(transport, longWindow, {
    onlyCpu: true,
    rows: 899,
    statusInterval: 0,
  });
  await waitFor(() => expect(chart("CPU", 15)).toHaveStyle({ height: 88 }));
  expect(cards.cpu?.intervalMs).toBe(1000);
  expect(cards.cpu?.series[0]?.values).toEqual([
    90,
    ...Array<number>(897).fill(20),
    null,
    20,
  ]);
});

test("compact demand draws the stored grid until a measured frame arrives", async () => {
  const transport = createMockTransport({ autoTick: false, historyRows: 0 });
  serveHistory(transport);
  const cards = await renderCards(transport, longWindow, {
    onlyCpu: true,
    backfill: false,
  });
  await cpuFrame(transport, 0, null);
  await waitFor(() => expect(cards.cpu?.intervalMs).toBe(10_000));
  expect(cards.cpu?.series[0]?.values).toEqual([
    90,
    90,
    null,
    90,
    ...Array<null>(85).fill(null),
    90,
  ]);
  expect(screen.getByText("45%", child)).toBeOnTheScreen();
  await cpuFrame(transport, 1000, 35);
  expect(cards.cpu?.intervalMs).toBe(1000);
  expect(cards.cpu?.series[0]?.values.slice(-3)).toEqual([90, null, 35]);
});

test("a late tick updates the open one-hour average without moving a closed spike", async () => {
  const transport = createMockTransport({ autoTick: false, historyRows: 0 });
  const cards = await renderCards(transport, 60 * MINUTE_MS, {
    onlyCpu: true,
    rows: 1,
  });
  await cpuFrame(transport, 5000, 80);
  await cpuFrame(transport, 15_400, 30);
  expect(cards.cpu?.intervalMs).toBe(5000);
  expect(cards.cpu?.series[0]?.values.slice(-4)).toEqual([20, 80, null, 30]);

  // Reprojecting closed rows on this tick's grid would put the spike at 4.75 s.
  await cpuFrame(transport, 16_750, 40);
  expect(cards.cpu?.series[0]?.values.slice(-4)).toEqual([20, 80, null, 35]);
});

test("a six-hour card stays on stored history even with a live reading", async () => {
  const transport = createMockTransport({ autoTick: false, historyRows: 0 });
  serveHistory(transport);
  const cards = await renderCards(transport, 360 * MINUTE_MS, {
    onlyCpu: true,
  });
  await waitFor(() => expect(cards.cpu?.intervalMs).toBe(4 * MINUTE_MS));
  expect(cards.cpu?.series[0]?.values).toEqual([
    90,
    90,
    null,
    90,
    ...Array<null>(85).fill(null),
    90,
  ]);
  await cpuFrame(transport, 1000, 20);
  expect(screen.getByText("20%", child)).toBeOnTheScreen();
});

test("the card retains its rows through reconnect and resumes at the next frame", async () => {
  const transport = createMockTransport({ autoTick: false, historyRows: 0 });
  const cards = await renderCards(transport, shortWindow, { onlyCpu: true });
  await cpuFrame(transport, 1000, 35);
  await setAppState("background");
  await setAppState("active");
  await waitFor(() => expect(transport.subscriberCount()).toBe(1));
  expect(cards.cpu?.series[0]?.values.slice(-3)).toEqual([null, 20, 35]);
  await cpuFrame(transport, 2000, 40);
  expect(cards.cpu?.series[0]?.values.slice(-3)).toEqual([20, 35, 40]);
});
