import "react-native-gesture-handler/jestSetup";

import { emptyPage } from "@test/helpers/history-replies";
import { startRing as startLiveRing } from "@test/helpers/live-ring";

import { MODULE_TEST_NOW as now } from "@test/helpers/module-screen";
/** Scrub readout behavior: per-series markers, grid bucket width, gap context, and invalid inputs. */

import {
  formatClockSeconds,
  formatHistoryTime,
  formatPercent,
  formatRate,
} from "@core/format";
import { PAUSE_EXPLANATION } from "@core/history-state";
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
} from "@test/helpers/module-screen";
import { renderWithProviders } from "@test/render";
import { fireEvent, screen, waitFor } from "@testing-library/react-native";
import * as Haptics from "expo-haptics";
import { ModuleChart } from "@/module/module-chart";

const SECOND = 1000;
const LAYOUT = 11;
const RING_ROWS = 300;
const EDGE = Math.floor(MODULE_TEST_NOW / SECOND) * SECOND;

beforeEach(() => {
  setModuleClock();
  jest.spyOn(Haptics, "impactAsync").mockResolvedValue(undefined);
});

afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

async function pushRing(
  transport: MockTransport,
  keys: readonly string[],
  values: readonly (number | null)[]
) {
  await startLiveRing(transport, {
    layout: LAYOUT,
    series: keys.map((metric) => ({ metric, labels: [] })),
    rows: Array.from({ length: RING_ROWS }, () => values),
    endMs: EDGE,
  });
}

async function stepChart(name: string | RegExp, actionName = "activate") {
  const chart = screen.getByRole("adjustable", { name });
  await fireEvent(chart, "accessibilityAction", {
    nativeEvent: { actionName },
  });
  return chart;
}

describe("ModuleChart scrub readout", () => {
  test("draws a point marker per measured series and reads bucket width from the grid across 15m, 1h and 7d", async () => {
    const transport = createMockTransport({ autoTick: false, historyRows: 0 });
    jest
      .spyOn(transport, "hostHistory")
      .mockImplementation(async (request) => ({
        status: "ok",
        data: emptyPage(request, {
          tier: "m15",
          bucket_ms: 15 * MINUTE_MS,
          series: [
            {
              key: { metric: "cpu.total", labels: [] },
              hold_ms: 0,
              points: [{ t: request.from_ms, min: 35, avg: 40, max: 45 }],
            },
            {
              key: { metric: "cpu.system", labels: [] },
              hold_ms: 0,
              points: [{ t: request.from_ms, min: 8, avg: 10, max: 12 }],
            },
          ],
        }),
      }));

    await openModule(transport, "cpu");
    await layoutChart();
    await layoutChart("history-chart-plot", 300);
    await pushRing(transport, ["cpu.total", "cpu.system"], [50, 12]);

    // 15m ring draws 1 s buckets, never 15 min from the requested range.
    const chart15m = await stepChart("CPU history", "activate");
    expect(screen.getByText("1 s avg")).toBeOnTheScreen();
    expect(screen.queryByText("15 min avg")).not.toBeOnTheScreen();
    expect(screen.getAllByTestId("scrub-marker")).toHaveLength(2);
    expect(chart15m).toHaveAccessibilityValue({
      text: `${formatHistoryTime(EDGE, false)}, 1 s avg, Total: 50%, System: 12%`,
    });

    // 1h ring draws 5 s buckets, never 1 h from the requested range.
    await fireEvent.press(
      screen.getByRole("tab", { name: "1h, History range" })
    );
    await layoutChart("history-chart-plot", 300);
    const chart1h = await stepChart("CPU history", "activate");
    expect(screen.getByText("5 s avg")).toBeOnTheScreen();
    expect(screen.queryByText("1 h avg")).not.toBeOnTheScreen();
    expect(screen.getAllByTestId("scrub-marker")).toHaveLength(2);
    expect(chart1h).toHaveAccessibilityValue({
      text: `${formatHistoryTime(Math.floor(EDGE / 5000) * 5000, false)}, 5 s avg, Total: 50%, System: 12%`,
    });

    // 7d reads history with 15 min buckets, never 7 d / 168 h from the range.
    await selectMoreRange("Last 7 days");
    await layoutChart("history-chart-plot", 300);
    await waitFor(() =>
      expect(
        screen.getByRole("adjustable", { name: "CPU history" })
      ).not.toBeBusy()
    );
    const chart7d = await stepChart("CPU history", "increment");
    expect(screen.getByText("15 min avg")).toBeOnTheScreen();
    expect(screen.queryByText("168 h avg")).not.toBeOnTheScreen();
    expect(screen.getAllByTestId("scrub-marker")).toHaveLength(2);
    expect(chart7d).toHaveAccessibilityValue({
      text: /15 min avg, Total: 40%, System: 10%$/,
    });
  });

  test("omits markers for missing series and replaces values with gap context inside a gap", async () => {
    const transport = createMockTransport({ autoTick: false, historyRows: 0 });
    let windowStart = 0;
    jest.spyOn(transport, "hostHistory").mockImplementation(async (request) => {
      windowStart = request.from_ms;
      return {
        status: "ok",
        data: emptyPage(request, {
          tier: "m1",
          bucket_ms: MINUTE_MS,
          series: [
            {
              key: { metric: "cpu.total", labels: [] },
              hold_ms: 0,
              points: [{ t: request.from_ms, min: 30, avg: 30, max: 30 }],
            },
          ],
          gaps: [
            {
              start_ms: request.from_ms + MINUTE_MS,
              end_ms: request.from_ms + 11 * MINUTE_MS,
              module: null,
              reason: "sleep",
            },
          ],
        }),
      };
    });

    await openModule(transport, "cpu");
    await layoutChart();
    await layoutChart("history-chart-plot", 300);
    await waitFor(() =>
      expect(screen.queryByText("Loading history…")).not.toBeOnTheScreen()
    );

    // First bucket: Total measured, System missing -> only one marker.
    const chart = await stepChart("CPU history", "increment");
    expect(screen.getAllByTestId("scrub-marker")).toHaveLength(1);
    expect(screen.getByText("1 min avg")).toBeOnTheScreen();
    expect(screen.getByText("Total · 30%")).toBeOnTheScreen();
    expect(screen.getByText("System · —")).toBeOnTheScreen();
    expect(chart).toHaveAccessibilityValue({
      text: `${formatHistoryTime(windowStart, false)}, 1 min avg, Total: 30%, System: No samples`,
    });

    // Second bucket sits inside the sleep gap: no markers, gap note replaces rows.
    await stepChart("CPU history", "increment");
    expect(screen.queryAllByTestId("scrub-marker")).toHaveLength(0);
    expect(screen.queryByText("Total · —")).not.toBeOnTheScreen();
    expect(screen.queryByText("System · —")).not.toBeOnTheScreen();
    expect(
      screen.getAllByText("Asleep 10 min · no samples").length
    ).toBeGreaterThanOrEqual(1);
    expect(chart).toHaveAccessibilityValue({
      text: `${formatHistoryTime(windowStart + MINUTE_MS, false)}, 1 min avg, Asleep 10 min · no samples`,
    });
  });

  test("Network mirror chart shows its grid bucket width and gap context in readout and VoiceOver", async () => {
    const transport = createMockTransport({ autoTick: false, historyRows: 0 });
    let windowStart = 0;
    jest.spyOn(transport, "hostHistory").mockImplementation(async (request) => {
      windowStart = request.from_ms;
      return {
        status: "ok",
        data: emptyPage(request, {
          tier: "m1",
          bucket_ms: MINUTE_MS,
          series: [
            {
              key: { metric: "net.tx_total", labels: [] },
              hold_ms: 0,
              points: [{ t: request.from_ms, min: 1e6, avg: 1e6, max: 1e6 }],
            },
            {
              key: { metric: "net.rx_total", labels: [] },
              hold_ms: 0,
              points: [{ t: request.from_ms, min: 4e6, avg: 4e6, max: 4e6 }],
            },
          ],
          gaps: [
            {
              start_ms: request.from_ms + MINUTE_MS,
              end_ms: request.from_ms + 2 * MINUTE_MS,
              module: "network",
              reason: "paused",
            },
          ],
        }),
      };
    });

    await openModule(transport, "network");
    await layoutChart();
    await layoutChart("history-chart-plot", 270);
    await waitFor(() =>
      expect(screen.queryByText("Loading history…")).not.toBeOnTheScreen()
    );

    const chartName = "Network history, upload above the line, download below";
    const chart = await stepChart(chartName, "increment");
    expect(screen.getByText("1 min avg")).toBeOnTheScreen();
    expect(chart).toHaveAccessibilityValue({
      text: `${formatHistoryTime(windowStart, false)}, 1 min avg, Upload ${formatRate(1e6)}, Download ${formatRate(4e6)}`,
    });

    // Stepping into the paused gap replaces upload/download rows with the gap explanation.
    await stepChart(chartName, "increment");
    expect(screen.queryByText("Upload · —")).not.toBeOnTheScreen();
    expect(screen.queryByText("Download · —")).not.toBeOnTheScreen();
    expect(chart).toHaveAccessibilityValue({
      text: `${formatHistoryTime(windowStart + MINUTE_MS, false)}, 1 min avg, ${PAUSE_EXPLANATION}`,
    });

    // Live 15 m ring uses the desktop's 10 s mirror bucket width (ceil(900/120)=8 -> brush 10 s).
    await pushRing(transport, ["net.rx_total", "net.tx_total"], [8e6, 2e6]);
    await stepChart(chartName, "activate");
    const liveChart = await stepChart(chartName, "activate");
    // Unpinning and activating again selects the newest ring bar.
    await stepChart(chartName, "activate");
    expect(screen.getByText("10 s avg")).toBeOnTheScreen();
    expect(liveChart).toHaveAccessibilityValue({
      text: /10 s avg, Upload /,
    });

    // 1 h ring uses 30 s mirror buckets on the brush ladder (3600 / 120 = 30 s).
    await fireEvent.press(
      screen.getByRole("tab", { name: "1h, History range" })
    );
    await layoutChart("history-chart-plot", 270);
    const chart1h = await stepChart(chartName, "activate");
    expect(screen.getByText("30 s avg")).toBeOnTheScreen();
    expect(chart1h).toHaveAccessibilityValue({
      text: /30 s avg, Upload /,
    });
  });
});

describe("Invalid scrub inputs", () => {
  test("a chart with one bucket and no grid omits width text it cannot compute", async () => {
    const endMs = MODULE_TEST_NOW;
    await renderWithProviders(
      <ModuleChart
        series={[{ key: "cpu.total", label: "Total", values: [42], step: 1 }]}
        gaps={[]}
        ceiling={100}
        format={formatPercent}
        range={{ fromMs: endMs - 15 * MINUTE_MS, toMs: endMs, rolling: false }}
        events={[]}
        clockOffsetMs={0}
        height={160}
        nowMs={endMs}
        label="Single bucket"
      />
    );
    await layoutChart("history-chart-plot", 300);

    const chart = await stepChart("Single bucket", "increment");
    expect(screen.getByText("Total · 42%")).toBeOnTheScreen();
    expect(screen.queryByText(/\bavg\b/)).not.toBeOnTheScreen();
    expect(screen.getAllByTestId("scrub-marker")).toHaveLength(1);
    expect(chart).toHaveAccessibilityValue({
      text: `${formatHistoryTime(endMs, false)}, Total: 42%`,
    });
  });

  test("a chart with a non-positive grid bucket width omits width text", async () => {
    const endMs = MODULE_TEST_NOW;
    await renderWithProviders(
      <ModuleChart
        series={[
          { key: "cpu.total", label: "Total", values: [25, 35], step: 1 },
        ]}
        gaps={[]}
        ceiling={100}
        format={formatPercent}
        range={{ fromMs: endMs - DAY_MS, toMs: endMs, rolling: false }}
        events={[]}
        clockOffsetMs={0}
        height={160}
        grid={{ endMs, bucketMs: 0 }}
        nowMs={endMs}
        label="Invalid bucket"
      />
    );
    await layoutChart("history-chart-plot", 300);

    const chart = await stepChart("Invalid bucket", "increment");
    expect(screen.queryByText(/\bavg\b/)).not.toBeOnTheScreen();
    expect(chart).toHaveAccessibilityValue({
      text: `${formatHistoryTime(endMs, true)}, Total: 25%`,
    });
  });

  test("an empty grid draws no scrub markers and disables inspection", async () => {
    const endMs = MODULE_TEST_NOW;
    await renderWithProviders(
      <ModuleChart
        series={[{ key: "cpu.total", label: "Total", values: [], step: 1 }]}
        gaps={[]}
        ceiling={100}
        format={formatPercent}
        range={{ fromMs: endMs - HOUR_MS, toMs: endMs, rolling: false }}
        events={[]}
        clockOffsetMs={0}
        height={160}
        grid={{ endMs, bucketMs: MINUTE_MS }}
        nowMs={endMs}
        label="Empty grid"
      />
    );
    await layoutChart("history-chart-plot", 300);

    const chart = await stepChart("Empty grid", "increment");
    expect(chart).toBeDisabled();
    expect(screen.queryAllByTestId("scrub-marker")).toHaveLength(0);
    expect(chart.props.accessibilityValue).toBeUndefined();
  });

  test("an all-null grid draws no scrub markers and announces No samples", async () => {
    const endMs = MODULE_TEST_NOW;
    await renderWithProviders(
      <ModuleChart
        series={[
          { key: "cpu.total", label: "Total", values: [null, null], step: 1 },
        ]}
        gaps={[]}
        ceiling={100}
        format={formatPercent}
        range={{ fromMs: endMs - 2 * MINUTE_MS, toMs: endMs, rolling: false }}
        events={[]}
        clockOffsetMs={0}
        height={160}
        grid={{ endMs, bucketMs: MINUTE_MS }}
        nowMs={endMs}
        label="All null grid"
      />
    );
    await layoutChart("history-chart-plot", 300);

    const chart = await stepChart("All null grid", "increment");
    expect(screen.queryAllByTestId("scrub-marker")).toHaveLength(0);
    expect(screen.getByText("No samples")).toBeOnTheScreen();
    expect(chart).toHaveAccessibilityValue({
      text: `${formatHistoryTime(endMs - MINUTE_MS, false)}, 1 min avg, No samples`,
    });
  });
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
