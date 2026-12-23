/** Host card history requests, gaps and refreshes on the host clock. */
import type {
  ChartWindow,
  HistoryPage,
  HistoryRequest,
} from "@core/generated/types";
import { createMockTransport } from "@core/mock-transport";
import { historyKeys } from "@core/query-keys";
import { DAY_MS, HOUR_MS, MINUTE_MS } from "@core/time-grid";
import { unwrap } from "@core/transport";
import { act, cleanup, screen } from "@testing-library/react";
import { renderWithProviders } from "@tests/test-utils";
import { useState } from "react";
import { onTestFinished } from "vitest";
import { HostSelectionContext } from "~/lib/host-selection";
import { useHostRecentHistory } from "./use-host-recent-history";

const NOW = 1791000000000;
const HOST = "remote-studio";
const DEFAULT_MS = 15 * MINUTE_MS;

function Probe() {
  const [offset, setOffset] = useState(0);
  const { history } = useHostRecentHistory(HOST, offset);
  return (
    <>
      {[5, 2000, 2005, 2010].map((ms) => (
        <button key={ms} type="button" onClick={() => setOffset(ms)}>
          Offset {ms}
        </button>
      ))}
      <pre>{JSON.stringify(history)}</pre>
    </>
  );
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function mount(chartWindow: ChartWindow = "15m", selected = "") {
  vi.useFakeTimers({ now: NOW });
  const transport = createMockTransport({
    scenarios: ["multi-host"],
    chartWindow,
    autoTick: false,
    historyRows: 1,
  });
  // Keep the provider's local stream live while the remote clock advances.
  setInterval(() => transport.tick(), 1000);
  onTestFinished(() => transport.dispose());
  const original = transport.queryHistory;
  const read = vi.spyOn(transport, "queryHistory");
  const view = renderWithProviders(
    <HostSelectionContext value={{ hosts: [], selected, select: () => {} }}>
      <Probe />
    </HostSelectionContext>,
    { transport }
  );
  return {
    queryClient: view.queryClient,
    transport,
    read,
    pauseNextRead() {
      let resume: () => void;
      const gate = new Promise<void>((resolve) => {
        resume = resolve;
      });
      read.mockImplementationOnce(async (next) => {
        await gate;
        return original(next);
      });
      return () => resume();
    },
    requests: () => read.mock.calls.map(([request]) => request),
    change: (window: ChartWindow) =>
      act(async () => {
        await unwrap(
          transport.updateSettings({ general: { chart_window: window } })
        );
      }),
  };
}

function request(
  to_ms: number,
  duration = DEFAULT_MS,
  max_points = 60
): HistoryRequest {
  return {
    host: HOST,
    selectors: [
      { metric: "cpu.total", labels: [] },
      { metric: "mem.used", labels: [] },
    ],
    from_ms: to_ms - duration,
    to_ms,
    tier: "auto",
    max_points,
  };
}

const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const offset = (ms: number) =>
  act(() => screen.getByRole("button", { name: `Offset ${ms}` }).click());
const chart = () => screen.getByText(/cpuGaps/).textContent ?? "";

it("follows dashboard changes from five minutes to seven days without a detail subscription", async () => {
  const { requests, change, transport } = mount("5m");
  await advance(0);
  await change({ relative: 7 * DAY_MS });
  await advance(10_000);
  expect(requests()).toEqual([
    request(NOW, 5 * MINUTE_MS, 30),
    request(NOW, 7 * DAY_MS),
  ]);
  expect(
    transport.calls.filter(
      (call) => call.command === "subscribe_live" && call.args[0] === HOST
    )
  ).toEqual([]);
});

it("refetches at host bucket boundaries, including a partial first bucket", async () => {
  const { requests } = mount();
  await advance(0);
  offset(2000);
  await advance(12999);
  expect(requests()).toEqual([request(NOW), request(NOW + 2000)]);
  await advance(1);
  await advance(15000);
  expect(requests()).toEqual([
    request(NOW),
    request(NOW + 2000),
    request(NOW + 15000),
    request(NOW + 30000),
  ]);
});

it("reads each fixed range once even across clock corrections and bucket closes", async () => {
  const fixed = (to_ms: number) => ({
    absolute: { from_ms: to_ms - DEFAULT_MS, to_ms },
  });
  const { requests, change, queryClient } = mount();
  await advance(0);
  await change(fixed(NOW - DAY_MS));
  offset(2000);
  await advance(30000);
  await act(() =>
    queryClient.invalidateQueries({ queryKey: historyKeys.host(HOST) })
  );
  await change(fixed(NOW - 2 * DAY_MS));
  await advance(30000);
  expect(requests()).toEqual([
    request(NOW),
    request(NOW - DAY_MS),
    request(NOW - 2 * DAY_MS),
  ]);
});

function partialPage(width: number, end_ms: number | null): HistoryPage {
  const point = (t: number) => ({ t, avg: 18, min: 16, max: 20 });
  return {
    tier: "m15",
    bucket_ms: width,
    unsynced: [],
    gaps: [
      {
        start_ms: NOW - width,
        end_ms,
        reason: "source_offline",
        module: null,
      },
    ],
    series: request(NOW).selectors.map((key) => ({
      key,
      hold_ms: width,
      points: [point(NOW - 2 * width), point(NOW - width)],
    })),
  };
}

it.each([null, NOW - HOUR_MS])(
  "leaves unretained buckets empty at 90 days and clips an offline gap ending at %s",
  async (endMs) => {
    const duration = 90 * DAY_MS;
    const width = 36 * HOUR_MS;
    const { read, requests, queryClient } = mount({ relative: duration });
    const page = partialPage(width, endMs);
    read.mockResolvedValueOnce({ status: "ok", data: page });
    await advance(0);
    await advance(1);
    expect(requests()).toEqual([request(NOW, duration)]);
    expect(
      queryClient.getQueryData(historyKeys.recent(HOST, duration))
    ).toEqual({
      page,
      fromMs: NOW - duration,
      toMs: NOW,
    });
    const values = [...Array<null>(58).fill(null), 18, null];
    const bands = [
      {
        fromMs: NOW - width,
        toMs: endMs ?? NOW,
        label: "Host offline",
        module: null,
        reason: "source_offline",
        closedDurationMs: endMs === null ? null : 35 * HOUR_MS,
        showCaption: false,
      },
    ];
    expect(JSON.parse(chart())).toEqual({
      bucketMs: width,
      endMs: NOW - width,
      toMs: NOW,
      values: { "cpu.total": values, "mem.used": values },
      cpuGaps: bands,
      memoryGaps: bands,
    });
  }
);

it("retains this host's chart while a corrected clock range is pending", async () => {
  const { pauseNextRead, requests } = mount();
  await advance(0);
  await advance(1);
  const before = chart();
  const release = pauseNextRead();
  offset(2000);
  expect(requests()).toEqual([request(NOW), request(NOW + 2001)]);
  expect(chart()).toBe(before);
  release();
  await advance(1);
  expect(chart()).not.toBe(before);
});

it("ignores jitter but applies the latest offset to the next scheduled read", async () => {
  const { requests } = mount();
  await advance(0);
  offset(5);
  await advance(10);
  expect(requests()).toEqual([request(NOW)]);
  offset(2005);
  await advance(10);
  offset(2010);
  await advance(12969);
  expect(requests()).toEqual([request(NOW), request(NOW + 2015)]);
  await advance(1);
  expect(requests()).toEqual([
    request(NOW),
    request(NOW + 2015),
    request(NOW + 15000),
  ]);
});

it("leaves a selected host's clock refresh to LocalHost and uses the corrected range", async () => {
  const { requests, queryClient } = mount("15m", HOST);
  await advance(0);
  offset(2000);
  await advance(10);
  expect(requests()).toEqual([request(NOW)]);
  await act(() =>
    queryClient.invalidateQueries(
      { queryKey: historyKeys.host(HOST) },
      { cancelRefetch: false }
    )
  );
  expect(requests()).toEqual([request(NOW), request(NOW + 2010)]);
});

it("does not cancel an in-flight card refresh when an unselected host's clock steps", async () => {
  const { pauseNextRead, queryClient, requests } = mount();
  await advance(0);
  await advance(10);
  const settle = pauseNextRead();
  act(() => {
    void queryClient.invalidateQueries({
      queryKey: historyKeys.recent(HOST, DEFAULT_MS),
    });
  });
  expect(requests()).toEqual([request(NOW), request(NOW + 10)]);
  offset(2000);
  await advance(10);
  expect(requests()).toEqual([request(NOW), request(NOW + 10)]);
  settle();
  await advance(1);
});

it("reads a fixed range each minute while part of it is still to be copied", async () => {
  const to_ms = NOW - DAY_MS;
  const span = { from_ms: to_ms - 10 * MINUTE_MS, to_ms: to_ms - MINUTE_MS };
  const page: HistoryPage = {
    tier: "s10",
    bucket_ms: 15_000,
    series: [],
    gaps: [],
    unsynced: [span],
  };
  const { read, change } = mount();
  await advance(0);
  read.mockClear();
  read
    .mockResolvedValueOnce({ status: "ok", data: page })
    .mockResolvedValueOnce({ status: "ok", data: { ...page, unsynced: [] } });
  await change({ absolute: { from_ms: to_ms - DEFAULT_MS, to_ms } });
  await advance(1);
  expect(JSON.parse(chart()).cpuGaps).toMatchObject([
    { fromMs: span.from_ms, toMs: span.to_ms, label: "Not synced yet" },
  ]);
  await advance(MINUTE_MS);
  expect(read).toHaveBeenCalledTimes(2);
  expect(JSON.parse(chart()).cpuGaps).toEqual([]);
  await advance(5 * MINUTE_MS);
  expect(read).toHaveBeenCalledTimes(2);
});
