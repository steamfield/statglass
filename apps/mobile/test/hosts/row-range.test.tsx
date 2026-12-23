/**
 * The hosts-list row's history on the RFC 4.4 bucket model, driven through
 * `useHostSparkline` with the mock transport and the app's real providers.
 */
import type {
  HistoryPoint,
  HostHistoryPage,
  HostHistoryRequest,
} from "@core/generated/types";
import { MOCK_HOST_ID } from "@core/mock/fixtures";
import { ok } from "@core/mock/protocol";
import { createMockTransport } from "@core/mock-transport";
import { DAY_MS, MINUTE_MS } from "@core/time-grid";
import { afterEach, beforeEach, expect, jest, test } from "@jest/globals";
import { mockAppState } from "@test/helpers/mock-app-state";
import { renderWithProviders } from "@test/render";
import { act, fireEvent, screen, waitFor } from "@testing-library/react-native";
import { ExpoRoot } from "expo-router";
import { getMockContext } from "expo-router/testing-library";
import { useState } from "react";
import { Pressable, Text } from "react-native";
import { useHostSparkline } from "@/data/host-sparkline";
import { appendSummary, type Summary } from "@/data/sparkline-model";

const SEVEN_DAYS = 7 * DAY_MS;
const SEVEN_DAY_BUCKET_MS = 10_080_000;
// One second into a bucket of every width these tests use (10 s, 15 s, 2.8 h),
// so no test crosses a bucket edge unless it means to.
const NOW =
  Math.ceil(Date.UTC(2026, 10, 25, 14) / SEVEN_DAY_BUCKET_MS) *
    SEVEN_DAY_BUCKET_MS +
  1_000;

type MockTransport = ReturnType<typeof createMockTransport>;

function RowProbe() {
  const { cpu, cpuTicks } = useHostSparkline(MOCK_HOST_ID);
  const values = cpu?.series[0]?.values ?? [];
  return (
    <>
      <Text accessibilityLabel="Bucket width">{String(cpu?.intervalMs)}</Text>
      <Text accessibilityLabel="Open bucket">
        {JSON.stringify(values.slice(-2).map(roundTenth))}
      </Text>
      <Text accessibilityLabel="Chart name">{cpu?.ariaLabel ?? "none"}</Text>
      <Text accessibilityLabel="Plot">
        {JSON.stringify({
          height: cpu?.height,
          yMax: cpu?.yMax,
          gridlines: cpu?.gridlines,
          gaps: cpu?.gaps?.length,
          values: cpu?.series[0]?.values.filter((value) => value !== null)
            .length,
        })}
      </Text>
      <Text accessibilityLabel="Ticks">{JSON.stringify(cpuTicks)}</Text>
    </>
  );
}

function roundTenth(value: number | null) {
  return value === null ? null : Math.round(value * 10) / 10;
}

/** The row inside a parent that can unmount and remount it, as FlatList does. */
function MountedRow() {
  const [shown, setShown] = useState(true);
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Toggle row"
        onPress={() => setShown((value) => !value)}
      />
      {shown && <RowProbe />}
    </>
  );
}

async function renderRow(transport: MockTransport, chartWindowMs?: number) {
  const context = getMockContext({ index: MountedRow });
  await renderWithProviders(<ExpoRoot context={context} location="/" />, {
    transport,
    ...(chartWindowMs === undefined ? {} : { settings: { chartWindowMs } }),
  });
}

/** A reply whose CPU buckets are `bucketMs` wide, each at `avg` except the overrides keyed by bucket start. */
function cpuReply(
  request: HostHistoryRequest,
  bucketMs: number,
  avg: number,
  overrides: Record<number, number> = {}
): HostHistoryPage {
  const toMs = request.to_ms ?? Date.now();
  const points: HistoryPoint[] = [];
  const first = Math.floor(request.from_ms / bucketMs) * bucketMs;
  for (let t = first; t < toMs; t += bucketMs) {
    const value = overrides[t] ?? avg;
    points.push({ t, avg: value, min: value, max: value });
  }
  return {
    tier: "s10",
    bucket_ms: bucketMs,
    complete_to_ms: toMs,
    gaps: [],
    events: [],
    stats: [],
    clamped: [],
    series: [
      { key: { metric: "cpu.total", labels: [] }, hold_ms: bucketMs, points },
    ],
  };
}

function pushSummary(transport: MockTransport, cpu: number) {
  transport.push({
    kind: "layout",
    layout_no: 4,
    kinds: ["gauge"],
    series: [{ metric: "cpu.total", labels: [] }],
  });
  transport.push({
    kind: "frame",
    ts_ms: Date.now(),
    layout_no: 4,
    timeline: 1,
    values: [null],
    held: [cpu],
  });
}

function pushPeriod(transport: MockTransport, periodMs: number) {
  transport.push({
    kind: "status",
    interval_ms: periodMs,
    frame_period_ms: periodMs,
    paused: false,
    display_idle: false,
    on_battery: false,
    performance: "off",
    power_source: "adapter",
    primary_iface: null,
  });
}

function lastRequest(
  history: jest.SpiedFunction<MockTransport["hostHistory"]>
) {
  const request = history.mock.calls.at(-1)?.[0];
  if (!request || request.to_ms === null)
    throw new Error("Expected a bounded history request");
  return { ...request, to_ms: request.to_ms };
}

beforeEach(() => {
  jest.useFakeTimers({ now: NOW });
  mockAppState();
});

afterEach(() => {
  jest.useRealTimers();
});

test("the row shows live summaries beside a pending head until history answers", async () => {
  const transport = createMockTransport({ autoTick: false, historyRows: 0 });
  const release = Promise.withResolvers<void>();
  jest.spyOn(transport, "hostHistory").mockImplementation(async (request) => {
    await release.promise;
    return ok(cpuReply(request, 15000, 22));
  });
  await renderRow(transport, 15 * MINUTE_MS);
  await waitFor(() => expect(transport.subscriberCount()).toBe(1));
  await act(() => pushSummary(transport, 42));
  expect(screen.getByLabelText("Open bucket")).toHaveTextContent("[null,42]");
  expect(screen.getByLabelText("Plot")).toHaveTextContent(
    /"gaps":1,"values":1}/
  );
  expect(screen.getByLabelText("Chart name")).toHaveTextContent(/loading/);
  await act(() => release.resolve());
  await waitFor(() =>
    expect(screen.getByLabelText("Plot")).toHaveTextContent(
      /"gaps":0,"values":60}/
    )
  );
});

test.each([
  ["5 minutes", 30, 5 * MINUTE_MS, 10_000],
  ["15 minutes", 60, 15 * MINUTE_MS, 15_000],
  ["7 days", 60, SEVEN_DAYS, SEVEN_DAY_BUCKET_MS],
  // Not a window the range control lists: the bucket math still follows it.
  ["7 minutes", 42, 7 * MINUTE_MS, 10_000],
])(
  "a %s window reads %i columns of its bucket width",
  async (words, columns, windowMs, bucketMs) => {
    const transport = createMockTransport({ autoTick: false, historyRows: 2 });
    const history = jest.spyOn(transport, "hostHistory");
    await renderRow(transport, windowMs);
    await waitFor(() =>
      expect(screen.getByLabelText("Chart name")).toHaveTextContent(
        new RegExp(`^CPU history over the last ${words}(?!, loading)`)
      )
    );
    const request = lastRequest(history);
    expect(request.to_ms - request.from_ms).toBe(windowMs);
    expect(request.max_points).toBe(columns);
    expect(screen.getByLabelText("Bucket width")).toHaveTextContent(
      String(bucketMs)
    );
    expect(history).toHaveBeenCalledTimes(1);
  }
);

test("first launch follows the default window, 15 minutes", async () => {
  const transport = createMockTransport({ autoTick: false, historyRows: 2 });
  const history = jest.spyOn(transport, "hostHistory");
  await renderRow(transport);
  await waitFor(() => expect(history).toHaveBeenCalled());
  const request = lastRequest(history);
  expect(request.to_ms - request.from_ms).toBe(15 * MINUTE_MS);
  expect(request.max_points).toBe(60);
});

test("a host that summarizes every 30 s gets 30 s buckets, never a bucket without a summary", async () => {
  const transport = createMockTransport({ autoTick: false, historyRows: 2 });
  const history = jest.spyOn(transport, "hostHistory");
  await renderRow(transport, 5 * MINUTE_MS);
  await waitFor(() => expect(transport.subscriberCount()).toBe(1));
  await act(() => pushPeriod(transport, 30_000));
  await waitFor(() => expect(lastRequest(history).max_points).toBe(10));
  await waitFor(() =>
    expect(screen.getByLabelText("Bucket width")).toHaveTextContent("30000")
  );
});

test("summaries average into the open bucket with its stored partial value", async () => {
  const transport = createMockTransport({ autoTick: false });
  const openStart = NOW - 1_000;
  const history = jest
    .spyOn(transport, "hostHistory")
    .mockImplementation(async (request) =>
      ok(cpuReply(request, 10_000, 20, { [openStart]: 10 }))
    );
  await renderRow(transport, 5 * MINUTE_MS);
  await waitFor(() =>
    expect(screen.getByLabelText("Open bucket")).toHaveTextContent("[20,10]")
  );
  await act(() => jest.advanceTimersByTimeAsync(3_000));
  await act(() => pushSummary(transport, 40));
  await act(() => jest.advanceTimersByTimeAsync(5_000));
  await act(() => pushSummary(transport, 70));
  // The read stored about 1 s of the open bucket at 10%; then 5 s at 40%
  // and 5 s at 70% fold in by the time each stands for.
  const storedMs = lastRequest(history).to_ms - openStart;
  const expected =
    (10 * storedMs + 40 * 5_000 + 70 * 5_000) / (storedMs + 10_000);
  expect(screen.getByLabelText("Open bucket")).toHaveTextContent(
    JSON.stringify([20, roundTenth(expected)])
  );
});

test("a bucket close rereads history once; summaries inside the open bucket read nothing", async () => {
  const transport = createMockTransport({ autoTick: false });
  const history = jest
    .spyOn(transport, "hostHistory")
    .mockImplementation(async (request) => ok(cpuReply(request, 10_000, 20)));
  await renderRow(transport, 5 * MINUTE_MS);
  await waitFor(() => expect(history).toHaveBeenCalledTimes(1));
  for (const seconds of [3, 5]) {
    await act(() => jest.advanceTimersByTimeAsync(seconds * 1_000));
    await act(() => pushSummary(transport, 30));
  }
  expect(history).toHaveBeenCalledTimes(1);
  // The open bucket ends 9 s after NOW; this summary opens the next one.
  await act(() => jest.advanceTimersByTimeAsync(2_000));
  await act(() => pushSummary(transport, 30));
  await waitFor(() => expect(history).toHaveBeenCalledTimes(2));
  await act(() => jest.advanceTimersByTimeAsync(5_000));
  await act(() => pushSummary(transport, 30));
  expect(history).toHaveBeenCalledTimes(2);
});

test("at 7 days a row unmounted and remounted inside an hour reuses its reply", async () => {
  const transport = createMockTransport({ autoTick: false, historyRows: 2 });
  const history = jest.spyOn(transport, "hostHistory");
  await renderRow(transport, SEVEN_DAYS);
  await waitFor(() =>
    expect(screen.getByLabelText("Chart name")).toHaveTextContent(
      /^CPU history over the last 7 days(?!, loading)/
    )
  );
  await fireEvent.press(screen.getByLabelText("Toggle row"));
  await act(() => jest.advanceTimersByTimeAsync(30 * MINUTE_MS));
  await fireEvent.press(screen.getByLabelText("Toggle row"));
  expect(screen.getByLabelText("Chart name")).toHaveTextContent(
    /^CPU history over the last 7 days(?!, loading)/
  );
  await act(() => jest.advanceTimersByTimeAsync(1_000));
  expect(history).toHaveBeenCalledTimes(1);
});

test("at 15 minutes a remounted row reads the history it missed", async () => {
  const transport = createMockTransport({ autoTick: false, historyRows: 2 });
  const history = jest.spyOn(transport, "hostHistory");
  await renderRow(transport, 15 * MINUTE_MS);
  await waitFor(() => expect(history).toHaveBeenCalledTimes(1));
  await fireEvent.press(screen.getByLabelText("Toggle row"));
  await act(() => jest.advanceTimersByTimeAsync(MINUTE_MS));
  await fireEvent.press(screen.getByLabelText("Toggle row"));
  await waitFor(() => expect(history).toHaveBeenCalledTimes(2));
});

test("retained summaries never outgrow the open and just-closed buckets", () => {
  const bucketMs = SEVEN_DAY_BUCKET_MS;
  let retained: Summary[] = [];
  // A day of 5 s summaries with no history read: the worst case.
  for (let ts = NOW; ts < NOW + DAY_MS; ts += 5_000) {
    retained = appendSummary(
      retained,
      { ts, timeline: 1, intervalMs: 5_000, values: [10] },
      bucketMs,
      -Infinity
    );
  }
  expect(retained.length).toBeLessThanOrEqual((2 * bucketMs) / 5_000);
  const covered = retained.at(-1)?.ts ?? 0;
  const next = appendSummary(
    retained,
    { ts: covered + 5_000, timeline: 1, intervalMs: 5_000, values: [10] },
    bucketMs,
    covered
  );
  expect(
    next.every(
      ({ ts }) =>
        Math.floor(ts / bucketMs) === Math.floor((covered + 5_000) / bucketMs)
    )
  ).toBe(true);
});

test("a 12% idle host plots on the fixed 0 to 100 scale with a gridline at 50", async () => {
  const transport = createMockTransport({ autoTick: false });
  jest
    .spyOn(transport, "hostHistory")
    .mockImplementation(async (request) => ok(cpuReply(request, 10_000, 12)));
  await renderRow(transport, 5 * MINUTE_MS);
  await waitFor(() =>
    expect(screen.getByLabelText("Plot")).toHaveTextContent(/"yMax":100/)
  );
  expect(
    JSON.parse(screen.getByLabelText("Plot").props.children)
  ).toMatchObject({ yMax: 100, gridlines: [50], height: 72 });
});

test.each([
  [5 * MINUTE_MS, ["−5m", "−3m", "now"]],
  [15 * MINUTE_MS, ["−15m", "−8m", "now"]],
  [SEVEN_DAYS, ["−7d", "−84h", "now"]],
])("a %d ms window labels its ticks %j", async (windowMs, ticks) => {
  const transport = createMockTransport({ autoTick: false });
  await renderRow(transport, windowMs);
  expect(JSON.parse(screen.getByLabelText("Ticks").props.children)).toEqual(
    ticks
  );
});

test("a window with no CPU readings keeps the 72 pt plot and its gap band", async () => {
  const transport = createMockTransport({ autoTick: false });
  jest.spyOn(transport, "hostHistory").mockImplementation(async (request) =>
    ok({
      ...cpuReply(request, 10_000, 0),
      series: [],
      gaps: [
        {
          start_ms: request.from_ms - 1_000,
          end_ms: null,
          module: null,
          reason: "sleep" as const,
        },
      ],
    })
  );
  await renderRow(transport, 5 * MINUTE_MS);
  await waitFor(() =>
    expect(screen.getByLabelText("Chart name")).toHaveTextContent(
      /^CPU history over the last 5 minutes, no readings$/
    )
  );
  expect(
    JSON.parse(screen.getByLabelText("Plot").props.children)
  ).toMatchObject({ height: 72, values: 0, gaps: 1 });
});
