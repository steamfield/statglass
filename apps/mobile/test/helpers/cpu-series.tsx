import "react-native-gesture-handler/jestSetup";

import { formatHistoryTime, formatPercent } from "@core/format";
import type { LiveMsg } from "@core/generated/types";
import { MOCK_HOST_ID } from "@core/mock/fixtures";
import type { MockTransport } from "@core/mock-transport";
import { CPU_HERO } from "@core/module-hero";
import { DAY_MS, HOUR_MS, MINUTE_MS } from "@core/time-grid";
import { expect, jest } from "@jest/globals";
import { storedReply } from "@test/helpers/history-replies";
import { statusMessage } from "@test/helpers/live-messages";
import { startRing as startLiveRing } from "@test/helpers/live-ring";
import { layoutChart, MODULE_TEST_NOW } from "@test/helpers/module-screen";
import { renderWithProviders } from "@test/render";
import { act, fireEvent, screen } from "@testing-library/react-native";
import { ExpoRoot } from "expo-router";
import { getMockContext } from "expo-router/testing-library";
import { Profiler, useState } from "react";
import { Pressable, View } from "react-native";
import { type ModuleRead, useHistoryRange } from "@/data/history";
import { useHostLiveSubscription } from "@/data/live";
import { type SeriesGrid, useModuleSeries } from "@/data/module-series";
import { ModuleChart } from "@/module/module-chart";
import { SeriesChart } from "@/module/series-chart";
import { Text } from "@/ui/text";

export const KEYS = ["cpu.total", "cpu.system"] as const;
export const LAYOUT = 42;
export const SECOND = 1000;
/** The newest backfilled ring row, on the fake clock's minute. */
export const EDGE = MODULE_TEST_NOW;
/** What stored history holds for CPU total and system, distinct from any ring value. */
export const STORED = { "cpu.total": 77, "cpu.system": 7 };

type Row = readonly [number | null, number | null];

export function push(transport: MockTransport, msg: LiveMsg) {
  return act(() => transport.push(msg));
}

/** A 1 s host whose ring holds `rows` ending at `endMs`; a null row is a gap. */
export async function startRing(
  transport: MockTransport,
  rows: readonly Row[],
  endMs = EDGE
) {
  await startLiveRing(transport, {
    layout: LAYOUT,
    status: statusMessage(SECOND),
    series: KEYS.map((metric) => ({ metric, labels: [] })),
    rows,
    endMs,
  });
}

/** One tick one second after the last; compact demand sends `held` with no raw `values`. */
export async function tick(
  transport: MockTransport,
  tsMs: number,
  row: Row,
  { compact = false } = {}
) {
  await act(() => jest.advanceTimersByTimeAsync(SECOND));
  await push(transport, {
    kind: "frame",
    ts_ms: tsMs,
    layout_no: LAYOUT,
    timeline: 0,
    values: compact ? [null, null] : [...row],
    held: [...row],
  });
}

export function rows(count: number, row: Row): Row[] {
  return Array.from({ length: count }, () => row);
}

/** Answer the CPU chart's read from `storedReply`; other reads go to the mock. */
export function storeHistory(transport: MockTransport) {
  const original = transport.hostHistory.bind(transport);
  return jest
    .spyOn(transport, "hostHistory")
    .mockImplementation(async (request) =>
      request.events_for === "cpu"
        ? { status: "ok", data: storedReply(request, STORED) }
        : original(request)
    );
}

export function cpuChart() {
  return screen.getByRole("adjustable", { name: "CPU history" });
}

export async function chartAction(actionName: string, times = 1) {
  for (let i = 0; i < times; i++) {
    await fireEvent(cpuChart(), "accessibilityAction", {
      nativeEvent: { actionName },
    });
  }
}

/** What VoiceOver reads at a bucket starting at `tMs`; null is a bucket with no samples. */
export function expectReading(
  tMs: number,
  total: number | null,
  system: number | null,
  resolution = "1 s avg"
) {
  const time = formatHistoryTime(tMs, false);
  if (total === null && system === null) {
    expect(cpuChart()).toHaveAccessibilityValue({
      text: `${time}, ${resolution}, No samples`,
    });
    return;
  }
  const figure = (value: number | null) =>
    value === null ? "No samples" : formatPercent(value);
  expect(cpuChart()).toHaveAccessibilityValue({
    text: `${time}, ${resolution}, Total: ${figure(total)}, System: ${figure(system)}`,
  });
}

/** Pin the newest bucket, then step `back` buckets older. */
export async function readFromNewest(back = 0) {
  await chartAction("activate");
  await chartAction("decrement", back);
}

export async function clearPin() {
  await chartAction("activate");
}

const CPU_READ: ModuleRead = {
  module: "cpu",
  selection: CPU_HERO.keys.map((metric) => ({ metric, labels: [] })),
  gridKeys: CPU_HERO.keys,
};

function cpuLines(grid: SeriesGrid | null) {
  return CPU_HERO.lines(grid?.values ?? {}).map((line) => ({
    ...line,
    label: line.key === "cpu.total" ? "Total" : "System",
  }));
}

/** Which profiled subtrees committed, in order: "stats" (a page sibling) or "chart". */
export const commits: string[] = [];
const recordCommit = (id: string) => {
  commits.push(id);
};

/** Stands in for a page's stats: reads only what `useModuleSeries` returns. */
function StatsProbe({ settled }: { settled: boolean }) {
  return (
    <Text variant="body">
      {settled ? "History settled" : "Reading history"}
    </Text>
  );
}

/**
 * A CPU module page reduced to its chart: `useModuleSeries` at page level, the chart
 * drawn through `SeriesChart` with the real `ModuleChart`, and a sibling stats block.
 */
function CpuSeriesPage() {
  useHostLiveSubscription(MOCK_HOST_ID);
  const [windowMs, setWindowMs] = useState(15 * MINUTE_MS);
  const [width, setWidth] = useState<number | null>(null);
  const range = useHistoryRange(windowMs, 0);
  const series = useModuleSeries(MOCK_HOST_ID, CPU_READ, range, width, true);
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="1 hour"
        onPress={() => setWindowMs(HOUR_MS)}
      />
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="7 days"
        onPress={() => setWindowMs(7 * DAY_MS)}
      />
      <Profiler id="stats" onRender={recordCommit}>
        <StatsProbe settled={!series.isPending} />
      </Profiler>
      <View
        testID="history-plot-layout"
        onLayout={({ nativeEvent }) => setWidth(nativeEvent.layout.width)}
      >
        <Profiler id="chart" onRender={recordCommit}>
          <SeriesChart
            series={series}
            hostName="Studio"
            render={(view) => (
              <ModuleChart
                key={windowMs}
                series={cpuLines(view.grid)}
                gaps={series.data?.gaps ?? []}
                ceiling={100}
                format={formatPercent}
                range={view.displayedRange}
                nowMs={Math.max(view.displayedRange.toMs, range.toMs)}
                events={series.events ?? []}
                clockOffsetMs={0}
                height={220}
                accent="cpu"
                module="cpu"
                label="CPU history"
                grid={view.grid}
                loading={view.loading}
              />
            )}
          />
        </Profiler>
      </View>
    </>
  );
}

/** Opens the chart without waiting for its history to settle. */
export async function mountCpu(
  transport: MockTransport,
  windowButton?: string
) {
  commits.length = 0;
  await renderWithProviders(
    <ExpoRoot context={routes(CpuSeriesPage)} location="/" />,
    { transport }
  );
  if (windowButton)
    await fireEvent.press(
      await screen.findByRole("button", { name: windowButton })
    );
  await layoutChart();
}

export async function openCpu(transport: MockTransport, windowButton?: string) {
  await mountCpu(transport, windowButton);
  await screen.findByText("History settled");
}

export function routes(index: () => React.JSX.Element) {
  return getMockContext({ index });
}
