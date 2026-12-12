/** Memory composition, pressure and swap for a host. */
import {
  formatBytes,
  formatMarketingMemory,
  formatPercent,
} from "@core/format";
import type {
  Event,
  Gap,
  HostInfo,
  SeriesHistoryStats,
} from "@core/generated/types";
import { currentLayout, keysOf } from "@core/live-selectors";
import {
  type HeroChartSpec,
  MEMORY_PRESSURE_HERO,
  memoryUsedHero,
} from "@core/module-hero";
import { FULL_TABLE } from "@core/process-interest";
import { DAY_MS } from "@core/time-grid";
import type { ComponentProps } from "react";
import type { ModuleRead } from "@/data/history";
import {
  remoteStatusLine,
  useHostLive,
  useHostLiveSubscription,
} from "@/data/live";
import {
  type ModuleSeries,
  type SeriesView,
  useModuleSeries,
  useSeriesView,
} from "@/data/module-series";
import { LiveProcessTable } from "@/module/live-process-table";
import { ModuleChart } from "@/module/module-chart";
import { ModuleFrame } from "@/module/module-frame";
import { ModuleNotice } from "@/module/module-notice";
import type { ModulePageProps } from "@/module/pages/index";
import { SeriesChart } from "@/module/series-chart";
import { useModulePage } from "@/module/use-module-page";
import { Card } from "@/ui/card";
import { Text } from "@/ui/text";
import { MemoryComposition, SwapStats } from "./live-stats";

const MEMORY_KEYS = ["mem.pressure", "mem.used", "mem.cached", "mem.swap_used"];
const MEMORY_READ: ModuleRead = {
  module: "memory",
  selection: MEMORY_KEYS.map((metric) => ({ metric, labels: [] })),
  gridKeys: MEMORY_KEYS,
};
/** Plot heights of the used-memory and swap charts, matching the desktop. */
const USED_CHART_HEIGHT = 160;
const SWAP_CHART_HEIGHT = 110;
const NO_EVENTS: readonly Event[] = [];
const NO_STATS: readonly SeriesHistoryStats[] = [];
const NO_GAPS: readonly Gap[] = [];
const MEMORY_LABELS: Record<string, string> = {
  "mem.cached": "Cached files",
  "mem.used": "Used",
  "mem.pressure": "Pressure",
};

function memorySubtitle(info: HostInfo | undefined) {
  if (!info) return null;
  return info.os === "mac_os"
    ? `${formatMarketingMemory(info.mem_total_bytes)} unified`
    : formatBytes(info.mem_total_bytes);
}

function usePressureReported(host: ModulePageProps["host"]) {
  return useHostLive(host, (state) =>
    currentLayout(state) === null
      ? null
      : keysOf(state, "mem.pressure").length > 0
  );
}

/** Render the host's memory history and current composition. */
export function MemoryPage({ host, remote }: ModulePageProps) {
  const {
    windowMs,
    setWindowMs,
    width,
    setWidth,
    record,
    connected,
    connection,
    live,
    range,
  } = useModulePage(host, remote);
  const total = record?.info.mem_total_bytes ?? null;
  useHostLiveSubscription(host);
  const history = useModuleSeries(host, MEMORY_READ, range, width, connected);
  return (
    <ModuleFrame
      title="Memory"
      subtitle={memorySubtitle(record?.info)}
      range={windowMs}
      onRange={setWindowMs}
      events={history.events}
      showDate={windowMs >= DAY_MS}
    >
      {connected ? (
        <>
          {connection.state === "reconnecting" && (
            <ModuleNotice message={connection.label} />
          )}
          <MemoryComposition
            host={host}
            live={live}
            total={total}
            stats={history.data?.stats ?? NO_STATS}
          />
          <MemoryCharts
            key={windowMs}
            host={host}
            clockOffsetMs={range.offsetMs}
            live={live}
            hostName={record?.display_name}
            total={total}
            history={history}
            nowMs={range.toMs}
            onWidth={setWidth}
          />
        </>
      ) : (
        <ModuleNotice
          message={remoteStatusLine(remote)?.label ?? "Reconnecting"}
        />
      )}
      <LiveProcessTable host={host} sort="memory" view={FULL_TABLE} />
    </ModuleFrame>
  );
}

function MemoryCharts({
  host,
  clockOffsetMs,
  live,
  hostName,
  total,
  history,
  nowMs,
  onWidth,
}: Pick<ModulePageProps, "host"> & {
  clockOffsetMs: number;
  hostName: string | undefined;
  live: boolean;
  total: number | null;
  history: ModuleSeries;
  nowMs: number;
  onWidth(width: number): void;
}) {
  const { data: page } = history;
  const pressureReported = usePressureReported(host);
  const pressure =
    pressureReported ??
    page?.series.some(({ key }) => key.metric === "mem.pressure") === true;
  const plot = pressure
    ? MEMORY_PRESSURE_HERO
    : memoryUsedHero(total ?? 0, formatBytes);
  const chartProps = (view: SeriesView) =>
    ({
      gaps: page?.gaps ?? NO_GAPS,
      range: view.displayedRange,
      nowMs: Math.max(nowMs, view.displayedRange.toMs),
      grid: view.grid,
      clockOffsetMs,
      loading: view.loading,
      module: "memory",
      accent: "mem",
    }) as const;
  return (
    <>
      <Card
        className="gap-2"
        testID="history-plot-layout"
        onLayout={({ nativeEvent }) => onWidth(nativeEvent.layout.width)}
      >
        <Text variant="cardTitle" accessibilityRole="header">
          {pressure ? "Pressure" : "Used and cached memory"}
        </Text>
        <SeriesChart
          series={history}
          hostName={hostName}
          render={(view) => {
            const series = usedLines(plot, view.grid);
            return (
              <ModuleChart
                {...chartProps(view)}
                series={hasMeasuredPoint(series) ? series : []}
                ceiling={pressure ? 100 : total || { min: 1 }}
                format={pressure ? formatPercent : formatBytes}
                events={history.events ?? NO_EVENTS}
                height={USED_CHART_HEIGHT}
                label={plot.subject}
              />
            );
          }}
        />
      </Card>
      <Card className="gap-2">
        <Text variant="cardTitle" accessibilityRole="header">
          Swap
        </Text>
        <SwapStats host={host} live={live} />
        <SwapChart series={history} chartProps={chartProps} />
      </Card>
    </>
  );
}

type ChartCommon = Pick<
  ComponentProps<typeof ModuleChart>,
  | "gaps"
  | "range"
  | "nowMs"
  | "grid"
  | "clockOffsetMs"
  | "loading"
  | "module"
  | "accent"
>;

function usedLines(
  plot: Pick<HeroChartSpec, "lines">,
  grid: SeriesView["grid"]
) {
  return plot.lines(grid?.values ?? {}).map((line) => ({
    ...line,
    label: MEMORY_LABELS[line.key] ?? line.key,
    readings: grid?.values[line.key],
  }));
}

function hasMeasuredPoint(
  series: readonly { values: readonly (number | null)[] }[]
) {
  return series.some(({ values }) => values.some((value) => value !== null));
}

/** The swap chart; reads its own points so the history notice stays with the used chart. */
function SwapChart({
  series,
  chartProps,
}: {
  series: ModuleSeries;
  chartProps: (view: SeriesView) => ChartCommon;
}) {
  const view = useSeriesView(series);
  const swap = view.grid?.values["mem.swap_used"] ?? [];
  const hasSwapSamples = swap.some((value) => value !== null);
  return (
    <>
      <ModuleChart
        {...chartProps(view)}
        series={
          hasSwapSamples
            ? [{ key: "mem.swap_used", label: "Used", step: 1, values: swap }]
            : []
        }
        ceiling={{ min: 100e6 }}
        format={formatBytes}
        events={NO_EVENTS}
        height={SWAP_CHART_HEIGHT}
        label="Swap used"
      />
      {series.isSuccess && !hasSwapSamples && (
        <ModuleNotice message="No swap samples in this range" />
      )}
    </>
  );
}
