/** Memory composition, pressure and swap for a host. */
import {
  type ByteUnits,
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
import { useCallback } from "react";
import { useDisplayUnits } from "@/data/display-units";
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
} from "@/data/module-series";
import { ChartCard } from "@/module/chart-card";
import { LiveProcessTable } from "@/module/live-process-table";
import { ModuleChart } from "@/module/module-chart";
import { ModuleFrame } from "@/module/module-frame";
import { ModuleNotice } from "@/module/module-notice";
import type { ModulePageProps } from "@/module/pages/index";
import { SeriesChart } from "@/module/series-chart";
import { useModulePage } from "@/module/use-module-page";
import { Text } from "@/ui/text";
import { MemoryComposition, SwapStats } from "./live-stats";
import { type ChartCommon, SwapChart } from "./swap-chart";

const MEMORY_KEYS = ["mem.pressure", "mem.used", "mem.cached", "mem.swap_used"];
const MEMORY_READ: ModuleRead = {
  module: "memory",
  selection: MEMORY_KEYS.map((metric) => ({ metric, labels: [] })),
  gridKeys: MEMORY_KEYS,
};
/** Plot heights of the used-memory and swap charts, matching the desktop. */
const USED_CHART_HEIGHT = 160;
const NO_EVENTS: readonly Event[] = [];
const NO_STATS: readonly SeriesHistoryStats[] = [];
const NO_GAPS: readonly Gap[] = [];
const MEMORY_LABELS: Record<string, string> = {
  "mem.cached": "Cached files",
  "mem.used": "Used",
  "mem.pressure": "Pressure",
};

/** "24 GB unified" on a Mac (sold sizes read GB in both units), the measured total elsewhere. */
function memorySubtitle(info: HostInfo | undefined, bytes: ByteUnits) {
  if (!info) return null;
  return info.os === "mac_os"
    ? `${formatMarketingMemory(info.mem_total_bytes)} unified`
    : formatBytes(info.mem_total_bytes, { units: bytes });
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
  const { bytes } = useDisplayUnits();
  useHostLiveSubscription(host);
  const history = useModuleSeries(host, MEMORY_READ, range, width, connected);
  return (
    <ModuleFrame
      eventsLoading={history.isLoading}
      title="Memory"
      subtitle={memorySubtitle(record?.info, bytes)}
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
            bytes={bytes}
            total={total}
            stats={history.data?.stats ?? NO_STATS}
          />
          <MemoryCharts
            host={host}
            clockOffsetMs={range.offsetMs}
            live={live}
            hostName={record?.display_name}
            total={total}
            history={history}
            nowMs={range.toMs}
            onWidth={setWidth}
            bytes={bytes}
          />
        </>
      ) : (
        <ModuleNotice
          message={remoteStatusLine(remote)?.label ?? "Reconnecting"}
        />
      )}
      {connected && (
        <LiveProcessTable host={host} sort="memory" view={FULL_TABLE} />
      )}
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
  bytes,
}: Pick<ModulePageProps, "host"> & {
  clockOffsetMs: number;
  hostName: string | undefined;
  live: boolean;
  total: number | null;
  history: ModuleSeries;
  nowMs: number;
  onWidth(width: number): void;
  bytes: ByteUnits;
}) {
  const { data: page } = history;
  const formatMemory = useCallback(
    (value: number) => formatBytes(value, { units: bytes }),
    [bytes]
  );
  const pressureReported = usePressureReported(host);

  const chartProps = (view: SeriesView): ChartCommon => ({
    gaps: page?.gaps ?? NO_GAPS,
    range: view.displayedRange,
    nowMs: Math.max(nowMs, view.displayedRange.toMs),
    grid: view.grid,
    clockOffsetMs,
    loading: view.loading,
    module: "memory",
    accent: "mem",
  });
  // Built here so a tick's re-render of the charts reuses it and skips it.
  const swapStats = <SwapStats host={host} live={live} bytes={bytes} />;
  return (
    <SeriesChart
      series={history}
      hostName={hostName}
      layout={(view, notice) => {
        const pressure =
          pressureReported ??
          (view.grid?.values["mem.pressure"]?.some((value) => value !== null) ||
            page?.series.some(({ key }) => key.metric === "mem.pressure") ===
              true);
        const plot = pressure
          ? MEMORY_PRESSURE_HERO
          : memoryUsedHero(total ?? 0, formatMemory);
        const series = usedLines(plot, view.grid);
        return (
          <>
            <ChartCard
              accent="mem"
              className="gap-2"
              testID="history-plot-layout"
              onLayout={({ nativeEvent }) => onWidth(nativeEvent.layout.width)}
            >
              <Text variant="cardTitle" accessibilityRole="header">
                {pressure ? "Pressure" : "Used and cached memory"}
              </Text>
              <ModuleChart
                {...chartProps(view)}
                series={hasMeasuredPoint(series) ? series : []}
                ceiling={pressure ? 100 : total || { min: 1 }}
                format={pressure ? formatPercent : formatMemory}
                events={history.events ?? NO_EVENTS}
                height={USED_CHART_HEIGHT}
                label={plot.subject}
              />
              {notice}
            </ChartCard>
            <ChartCard accent="mem" className="gap-2">
              <Text variant="cardTitle" accessibilityRole="header">
                Swap
              </Text>
              {swapStats}
              <SwapChart
                view={view}
                loaded={history.isSuccess}
                chartProps={chartProps}
                bytes={bytes}
              />
            </ChartCard>
          </>
        );
      }}
    />
  );
}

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
