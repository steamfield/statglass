import type { HostHistoryRequest } from "@core/generated/types";
import { MOCK_HOST_ID } from "@core/mock/fixtures";
import { phoneDemoOptions } from "@core/mock/history";
import {
  PHONE_CLOCK_OFFSET_MS,
  PHONE_LAST_SEEN_MS,
  phoneCommandFailures,
} from "@core/mock/phone-errors";
import { ok } from "@core/mock/protocol";
import { createMockTransport } from "@core/mock-transport";
import { afterEach, beforeEach, expect, jest, test } from "@jest/globals";
import {
  demo,
  NOW,
  renderHosts,
  sparklineDemo,
} from "@test/helpers/hosts-list";
import { mockAppState } from "@test/helpers/mock-app-state";
import { pullToRefresh, showRows } from "@test/helpers/native-tree";
import { renderWithProviders } from "@test/render";
import { ExpoRoot } from "expo-router";
import {
  act,
  fireEvent,
  getMockContext,
  screen,
  waitFor,
} from "expo-router/testing-library";
import { useHostSparkline } from "@/data/host-sparkline";
import { SUMMARY_MS } from "@/data/sparkline-model";

const MINUTE = 60_000;

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(NOW);
  mockAppState();
});

afterEach(() => {
  jest.useRealTimers();
});

test("uses compact summaries and one history read at the row's buckets, and stops reading on blur", async () => {
  const transport = sparklineDemo();
  const vitals = jest.spyOn(transport, "hostVitals");
  const history = jest.spyOn(transport, "hostHistory");
  const subscribe = jest.spyOn(transport, "subscribeLive");
  const [local] = await transport.listHosts();
  await renderHosts(transport);
  await screen.findByLabelText(/^CPU history over the last 15 minutes/);
  const request = history.mock.calls[0]?.[0];
  if (!request || request.to_ms === null || !local)
    throw new Error("Expected the local host and its history request");
  expect(request).toMatchObject({
    host: local.id,
    series: ["cpu.total", "mem.used", "net.rx_total", "net.tx_total"].map(
      (metric) => ({ metric, labels: [] })
    ),
    events_for: null,
  });
  expect(request.to_ms - request.from_ms).toBe(15 * MINUTE);
  expect(request.max_points).toBe(60);
  await waitFor(() =>
    expect(transport.demand()).toEqual([{ host: local.id, level: "compact" }])
  );
  expect(subscribe.mock.calls).toEqual([
    [
      local.id,
      expect.any(Function),
      { series: request.series, backfillMs: 0, minPeriodMs: 5_000 },
    ],
  ]);

  await act(() => jest.advanceTimersByTimeAsync(5_000));
  expect(vitals).toHaveBeenCalledTimes(1);
  expect(history).toHaveBeenCalledTimes(1);

  await fireEvent.press(screen.getByRole("button", { name: "Settings" }));
  const vitalsAtBlur = vitals.mock.calls.length;
  const historyAtBlur = history.mock.calls.length;
  await act(() => jest.advanceTimersByTimeAsync(MINUTE));
  expect(vitals).toHaveBeenCalledTimes(vitalsAtBlur);
  expect(history).toHaveBeenCalledTimes(historyAtBlur);
});

test("a sparkline requested by id waits for status and ends at the remote host's now", async () => {
  const transport = demo();
  const id = "remote-build";
  transport.pushRemoteStatus(id, { clock_offset_ms: -10 * MINUTE });
  transport.failNext("listRemoteHosts", phoneCommandFailures.statusEndpoint);
  const readStatus = jest.spyOn(transport, "listRemoteHosts");
  const history = jest.spyOn(transport, "hostHistory");
  function SparklineScreen() {
    useHostSparkline(id);
    return null;
  }
  const context = getMockContext({ index: SparklineScreen });
  await renderWithProviders(<ExpoRoot context={context} location="/" />, {
    transport,
  });
  expect(history).not.toHaveBeenCalled();
  await waitFor(() => expect(readStatus).toHaveBeenCalled());
  await act(() => jest.advanceTimersByTimeAsync(1000));
  await waitFor(() => expect(history).toHaveBeenCalled());
  expect(readStatus).toHaveBeenCalledTimes(2);
  const [request] = history.mock.calls[0] ?? [];
  if (!request || request.to_ms === null)
    throw new Error("Expected the history request time");
  expect(request.host).toBe(id);
  expect(request.to_ms - request.from_ms).toBe(15 * MINUTE);
  expect(request.to_ms).toBeGreaterThanOrEqual(NOW + 1000 - 10 * MINUTE);
  expect(request.to_ms).toBeLessThanOrEqual(Date.now() - 10 * MINUTE);
});

test("uses integer epoch milliseconds even with a fractional monotonic clock", async () => {
  const transport = createMockTransport();
  const history = jest.spyOn(transport, "hostHistory");
  let elapsed = 0;
  jest.spyOn(performance, "now").mockImplementation(() => {
    elapsed += 0.161;
    return elapsed;
  });
  await renderHosts(transport);
  await waitFor(() => expect(history).toHaveBeenCalled());
  const request = history.mock.calls[0]?.[0];
  expect(Number.isInteger(request?.from_ms)).toBe(true);
  expect(Number.isInteger(request?.to_ms)).toBe(true);
});

/** A one-series CPU history reply with a point per entry, `[minutes from the start, avg]`. */
function cpuHistory(points: [number, number][]) {
  return async (request: HostHistoryRequest) =>
    ok({
      tier: "m1" as const,
      bucket_ms: MINUTE,
      complete_to_ms: request.to_ms ?? NOW,
      gaps: [],
      events: [],
      stats: [],
      clamped: [],
      series: [
        {
          key: { metric: "cpu.total", labels: [] },
          hold_ms: MINUTE,
          points: points.map(([minute, avg]) => ({
            t: request.from_ms + minute * MINUTE,
            avg,
            min: avg,
            max: avg,
          })),
        },
      ],
    });
}

test("describes the CPU chart and its gaps without a plotted peak", async () => {
  const transport = sparklineDemo();
  jest.spyOn(transport, "hostHistory").mockImplementation(
    cpuHistory([
      [0, 5],
      [2, 24],
    ])
  );
  await renderHosts(transport);
  expect(
    await screen.findByRole("button", {
      name: /MacBook Pro.*CPU history over the last 15 minutes, gaps in history/,
    })
  ).toBeOnTheScreen();
});

test("connected rows dim when summaries stop and brighten when they resume", async () => {
  const transport = sparklineDemo();
  await renderHosts(transport);
  const live = /^MacBook Pro, macOS, Live, CPU 18%/;
  await screen.findByRole("button", { name: live });
  await act(() => jest.advanceTimersByTimeAsync(15_000));
  await screen.findByRole("button", {
    name: "MacBook Pro, macOS, Reconnecting, CPU —, Memory —",
  });
  // Connection and failure text stay legible while the readings fade.
  expect(screen.getByTestId("host-readings")).toHaveStyle({ opacity: 0.5 });
  await act(() => transport.tick());
  await screen.findByRole("button", {
    name: /^MacBook Pro, macOS, Live, CPU \d+%/,
  });
  expect(screen.getByTestId("host-readings")).not.toHaveStyle({ opacity: 0.5 });
});

test("a history sleep gap is announced on the live host row", async () => {
  const transport = createMockTransport({
    scenarios: ["sleep-gap"],
    historyRows: 2,
  });
  // The fixture's short sleep runs from 52 to 23 minutes ago.
  await renderHosts(transport, { chartWindowMs: 60 * MINUTE });
  expect(await screen.findByText("Live")).toBeOnTheScreen();
  expect(
    await screen.findByRole("button", {
      name: /^MacBook Pro, macOS, Live, .*CPU history over the last hour, gaps in history/,
    })
  ).toBeOnTheScreen();
});

test("a host with no received frame announces Reconnecting without cached vitals", async () => {
  const transport = createMockTransport(
    phoneDemoOptions({ scenarios: ["stale"], autoTick: false, historyRows: 2 })
  );
  try {
    await renderHosts(transport);
    await screen.findByRole("button", {
      name: /^MacBook Pro, macOS, Live, CPU 22%.*CPU history/,
    });
    await act(() => jest.advanceTimersByTimeAsync(2 * SUMMARY_MS));
    expect(screen.getByText("Live")).toBeOnTheScreen();
    await act(() => jest.advanceTimersByTimeAsync(SUMMARY_MS));
    expect(screen.getByText("Reconnecting")).toBeOnTheScreen();
    expect(
      screen.getByRole("button", {
        name: "MacBook Pro, macOS, Reconnecting, CPU —, Memory —",
      })
    ).not.toHaveAccessibleName(/gaps in history/);
  } finally {
    transport.dispose();
  }
});

test("uses the host's ten-second cadence without inventing gaps", async () => {
  const transport = createMockTransport(
    phoneDemoOptions({ autoTick: true, intervalMs: 10_000, historyRows: 2 })
  );
  try {
    await renderHosts(transport);
    await screen.findByRole("button", { name: /^MacBook Pro.*CPU history/ });
    await act(() => jest.advanceTimersByTimeAsync(30_000));
    expect(
      screen.getByRole("button", {
        name: /^MacBook Pro, macOS, Live.*CPU history/,
      })
    ).not.toHaveAccessibleName(/gaps in history/);
  } finally {
    transport.dispose();
  }
});

test("a paused sampler stays paused when no summaries arrive", async () => {
  const transport = createMockTransport({
    scenarios: ["paused"],
    historyRows: 2,
  });
  await renderHosts(transport);
  await act(() => jest.advanceTimersByTimeAsync(30_000));
  const row = screen.getByRole("button", {
    name: /^MacBook Pro, macOS, Paused,/,
  });
  expect(row).toBeOnTheScreen();
  expect(screen.getByTestId("host-readings")).toHaveStyle({ opacity: 1 });
});

test.each([
  ["hosts-dashboard", "remote-build", "build"],
  ["host-offline-history", MOCK_HOST_ID, "MacBook Pro"],
] as const)(
  "compact updates join demo history in %s",
  async (scenario, host, name) => {
    const transport = createMockTransport(
      phoneDemoOptions({
        scenarios: [scenario],
        autoTick: true,
        historyRows: 2,
      })
    );
    try {
      const hidden = (await transport.listHosts())
        .filter(({ id }) => id !== host)
        .map(({ id }) => id);
      await renderHosts(transport, { removed: hidden });
      const chartName = new RegExp(
        `^${name}.*CPU history over the last 15 minutes`
      );
      await screen.findByRole("button", { name: chartName });
      await act(() => jest.advanceTimersByTimeAsync(10_000));
      expect(
        screen.getByRole("button", { name: chartName })
      ).not.toHaveAccessibleName(/gaps in history/);
    } finally {
      transport.dispose();
    }
  }
);

test("a host brought back into view rejoins history after the time it was offscreen", async () => {
  const transport = createMockTransport(
    phoneDemoOptions({ autoTick: true, historyRows: 2 })
  );
  const history = jest.spyOn(transport, "hostHistory");
  try {
    await renderHosts(transport);
    await screen.findByRole("button", {
      name: /^MacBook Pro.*CPU history/,
    });
    const show = (keys: string[]) => showRows(keys);
    await show([]);
    await act(() => jest.advanceTimersByTimeAsync(20_000));
    await show([MOCK_HOST_ID]);
    await waitFor(() => expect(history).toHaveBeenCalledTimes(2));
    await act(() => jest.advanceTimersByTimeAsync(5_000));
    expect(
      screen.getByRole("button", {
        name: /^MacBook Pro.*CPU history/,
      })
    ).not.toHaveAccessibleName(/gaps in history/);
  } finally {
    transport.dispose();
  }
});

test("a failed summary subscription leaves loaded history visible and retries on refresh", async () => {
  const transport = sparklineDemo();
  transport.failNext("subscribeLive", phoneCommandFailures.revokedKey);
  await renderHosts(transport);
  expect(
    await screen.findByText(/Live summaries unavailable/)
  ).toBeOnTheScreen();
  expect(screen.getByRole("image", { name: /^CPU history/ })).toBeOnTheScreen();
  expect(screen.queryByText(/History unavailable/)).toBeNull();

  await pullToRefresh();
  await waitFor(() =>
    expect(screen.queryByText(/Live summaries unavailable/)).toBeNull()
  );
  await act(() => transport.tick());
  expect(screen.getByRole("image", { name: /^CPU history/ })).toBeOnTheScreen();
});

test("going offline clears previous readings and the plot and stops polling them", async () => {
  const transport = sparklineDemo(["hosts-dashboard"]);
  const host = "remote-build";
  const hidden = (await transport.listHosts())
    .filter(({ id }) => id !== host)
    .map(({ id }) => id);
  const vitals = jest.spyOn(transport, "hostVitals");
  const history = jest.spyOn(transport, "hostHistory");
  await renderHosts(transport, { removed: hidden });
  expect(
    await screen.findByRole("button", {
      name: /^build, Linux, Live, .*CPU history over the last 15 minutes/,
    })
  ).toBeOnTheScreen();
  await act(() =>
    transport.pushRemoteStatus(host, {
      state: "offline",
      last_seen_ms: PHONE_LAST_SEEN_MS,
      clock_offset_ms: PHONE_CLOCK_OFFSET_MS,
    })
  );
  expect(await screen.findByText("Offline since 14:02")).toBeOnTheScreen();
  expect(
    screen.getByRole("button", {
      name: "build, Linux, Offline since 14:02",
    })
  ).toBeOnTheScreen();
  expect(screen.getByRole("image")).toHaveAccessibleName(
    "CPU history over the last 15 minutes, no readings"
  );
  vitals.mockClear();
  history.mockClear();
  await act(() => jest.advanceTimersByTimeAsync(MINUTE));
  expect(vitals).not.toHaveBeenCalled();
  expect(history).not.toHaveBeenCalled();
});

test("after going fully offline a new connection hides cached readings until the vitals and history reads succeed", async () => {
  const transport = sparklineDemo(["hosts-dashboard"]);
  const host = "remote-build";
  const hidden = (await transport.listHosts())
    .filter(({ id }) => id !== host)
    .map(({ id }) => id);
  await renderHosts(transport, { removed: hidden });
  const liveReadings =
    /^build, Linux, Live, .*CPU history over the last 15 minutes(?!, loading)/;
  expect(
    await screen.findByRole("button", { name: liveReadings })
  ).toBeOnTheScreen();

  await act(() =>
    transport.pushRemoteStatus(host, {
      state: "offline",
      failure_kind: "unreachable",
      last_seen_ms: PHONE_LAST_SEEN_MS,
    })
  );
  await screen.findByText("Offline since 14:02");
  transport.failNext("hostVitals", phoneCommandFailures.retryNetwork);
  transport.failNext("hostHistory", phoneCommandFailures.retryNetwork);
  await act(() =>
    transport.pushRemoteStatus(host, {
      state: "connected",
      failure_kind: null,
    })
  );
  await screen.findByText("Live");
  expect(
    screen.getByRole("button", { name: /^build, Linux, Live/ })
  ).not.toHaveAccessibleName(liveReadings);
  // No cached history is drawn; the plots hold their place, loading.
  expect(
    screen.queryAllByLabelText(
      /^CPU history over the last 15 minutes(?!, loading)/
    )
  ).toHaveLength(0);
  expect(
    screen.getAllByLabelText(/^CPU history over the last 15 minutes, loading$/)
  ).toHaveLength(1);
  await act(() => jest.advanceTimersByTimeAsync(1000));
  expect(
    await screen.findByRole("button", { name: liveReadings })
  ).toBeOnTheScreen();
});

test("a connected row rereads vitals every 10 s until it scrolls out or the app goes to the background", async () => {
  const setAppState = mockAppState();
  const transport = createMockTransport({ historyRows: 2 });
  const vitals = jest.spyOn(transport, "hostVitals");
  await renderHosts(transport);
  await waitFor(() => expect(vitals).toHaveBeenCalledTimes(1));
  await act(() => jest.advanceTimersByTimeAsync(10_000));
  expect(vitals).toHaveBeenCalledTimes(2);

  await showRows([]);
  await act(() => jest.advanceTimersByTimeAsync(30_000));
  expect(vitals).toHaveBeenCalledTimes(2);

  await showRows([MOCK_HOST_ID]);
  await waitFor(() => expect(vitals).toHaveBeenCalledTimes(3));
  await setAppState("background");
  await act(() => jest.advanceTimersByTimeAsync(30_000));
  expect(vitals).toHaveBeenCalledTimes(3);
});
