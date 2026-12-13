/** GPU utilization, frequency and power for a host. */
import { formatPercent, formatWatts } from "@core/format";
import type { HostLive } from "@core/live-state";
import { GPU_HERO } from "@core/module-hero";
import { moduleState, unavailableText } from "@core/module-state";
import { FULL_TABLE } from "@core/process-interest";
import { DAY_MS } from "@core/time-grid";
import type { ComponentProps } from "react";
import type { ModuleRead } from "@/data/history";
import {
  remoteStatusLine,
  useHostLive,
  useHostLiveSubscription,
} from "@/data/live";
import { type SeriesView, useModuleSeries } from "@/data/module-series";
import { ChartCard } from "@/module/chart-card";
import { LiveProcessTable } from "@/module/live-process-table";
import { ModuleChart } from "@/module/module-chart";
import { ModuleFrame } from "@/module/module-frame";
import { ModulePlaceholder } from "@/module/module-loading";
import { ModuleNotice } from "@/module/module-notice";
import type { ModulePageProps } from "@/module/pages/index";
import { SeriesChart } from "@/module/series-chart";
import { type ModulePage, useModulePage } from "@/module/use-module-page";
import { Text } from "@/ui/text";
import { Frequency } from "./frequency";
import { GpuStats } from "./stats";

const powerKey = "power.gpu";
const plotKeys = [...GPU_HERO.keys, powerKey];
const GPU_READ: ModuleRead = {
  module: "gpu",
  selection: [...plotKeys, "gpu.residency"].map((metric) => ({
    metric,
    labels: [],
  })),
  gridKeys: plotKeys,
};
/** Plot height of the utilization chart, matching the desktop. */
const UTILIZATION_CHART_HEIGHT = 200;
const POWER_CHART_HEIGHT = 140;
const processView = { ...FULL_TABLE, gpu: true };
const powerCeiling = { min: 1 };

function utilizationLines(grid: SeriesView["grid"]) {
  return GPU_HERO.lines(grid?.values ?? {}).map((line) => ({
    ...line,
    label: "Utilization",
  }));
}

function powerLines(grid: SeriesView["grid"]) {
  return [
    {
      key: powerKey,
      label: "Power",
      values: grid?.values[powerKey] ?? [],
      step: 1 as const,
    },
  ];
}

function hasPowerSamples(grid: SeriesView["grid"]) {
  return grid?.values[powerKey]?.some((value) => value !== null) === true;
}

type ChartCommon = Pick<
  ComponentProps<typeof ModuleChart>,
  | "gaps"
  | "range"
  | "nowMs"
  | "events"
  | "clockOffsetMs"
  | "accent"
  | "grid"
  | "loading"
>;

/**
 * The GPU power chart, drawn from the utilization chart's view so both read the ring once per tick.
 * @param loaded - Whether the history read succeeded, so a missing power series is real.
 */
function GpuPowerChart({
  view,
  loaded,
  windowMs,
  chartProps,
}: {
  view: SeriesView;
  loaded: boolean;
  windowMs: number;
  chartProps: (view: SeriesView) => ChartCommon;
}) {
  return (
    <>
      <ModuleChart
        {...chartProps(view)}
        key={windowMs}
        events={[]}
        series={powerLines(view.grid)}
        ceiling={powerCeiling}
        format={formatWatts}
        height={POWER_CHART_HEIGHT}
        module="power"
        label="GPU power"
      />
      {loaded && !hasPowerSamples(view.grid) && (
        <ModuleNotice message="No power samples in this range" />
      )}
    </>
  );
}

function GpuLiveStream({ host }: Pick<ModulePageProps, "host">) {
  useHostLiveSubscription(host);
  return null;
}

function gpuUnavailable({ capabilities }: HostLive) {
  if (capabilities === null) return undefined;
  const state = moduleState(capabilities, null, "gpu");
  if (state === "on") return null;
  return unavailableText(
    state === "unknown_chip" ? "unavailable" : state,
    "host"
  );
}

function gpuReadState(
  remote: ModulePageProps["remote"],
  unavailable: ReturnType<typeof gpuUnavailable>,
  { connected, connection }: Pick<ModulePage, "connected" | "connection">
) {
  if (!connected) {
    return {
      available: false,
      notice: remoteStatusLine(remote)?.label ?? "Reconnecting",
    };
  }
  if (unavailable) return { available: false, notice: unavailable };
  const liveIssue =
    connection.state !== "live" && connection.label !== "Connecting"
      ? connection.label
      : null;
  // A connected session can still be waiting for GPU capabilities.
  const available = unavailable === null || liveIssue !== null;
  return {
    available,
    notice: available ? liveIssue : "Connecting to host…",
  };
}

/** Render the host's GPU history when its capabilities allow it. */
export function GpuPage({ host, remote }: ModulePageProps) {
  const page = useModulePage(host, remote);
  const { windowMs, setWindowMs, width, setWidth, record, connected, range } =
    page;
  const unavailable = useHostLive(host, gpuUnavailable);
  const { available, notice } = gpuReadState(remote, unavailable, page);
  const history = useModuleSeries(host, GPU_READ, range, width, available);
  const { data, events } = history;
  const chartProps = (view: SeriesView): ChartCommon =>
    ({
      gaps: data?.gaps ?? [],
      range: view.displayedRange,
      nowMs: Math.max(view.displayedRange.toMs, range.toMs),
      events: events ?? [],
      clockOffsetMs: range.offsetMs,
      accent: "gpu",
      grid: view.grid,
      loading: view.loading,
    }) as const;

  // Built here so a tick's re-render of the charts reuses it and skips it.
  const frequency = (
    <Frequency
      host={host}
      remote={remote}
      dvfsMhz={record?.info.gpu_dvfs_mhz}
      stats={data?.stats}
      windowMs={windowMs}
    />
  );
  return (
    <>
      {connected && <GpuLiveStream host={host} />}
      <ModuleFrame
        eventsLoading={history.isLoading}
        title="GPU"
        subtitle={record?.info.chip ?? null}
        range={windowMs}
        onRange={setWindowMs}
        events={events}
        {...(available ? { showDate: windowMs >= DAY_MS } : {})}
      >
        {notice && <ModuleNotice message={notice} />}
        {connected && !available && unavailable === undefined && (
          <ModulePlaceholder module="gpu" />
        )}
        {available && (
          <>
            <GpuStats host={host} remote={remote} stats={data?.stats} />
            <SeriesChart
              series={history}
              hostName={record?.display_name}
              layout={(view, historyNotice) => (
                <>
                  <ChartCard
                    accent="gpu"
                    className="gap-2"
                    testID="history-plot-layout"
                    onLayout={({ nativeEvent }) =>
                      setWidth(nativeEvent.layout.width)
                    }
                  >
                    <ModuleChart
                      {...chartProps(view)}
                      key={windowMs}
                      series={utilizationLines(view.grid)}
                      ceiling={100}
                      format={formatPercent}
                      height={UTILIZATION_CHART_HEIGHT}
                      module="gpu"
                      label="GPU history"
                    />
                    {historyNotice}
                  </ChartCard>
                  {frequency}
                  <ChartCard accent="gpu" className="gap-2">
                    <Text variant="cardTitle" accessibilityRole="header">
                      Power
                    </Text>
                    <GpuPowerChart
                      view={view}
                      loaded={history.isSuccess}
                      windowMs={windowMs}
                      chartProps={chartProps}
                    />
                  </ChartCard>
                </>
              )}
            />
          </>
        )}
        {available && (
          <LiveProcessTable host={host} sort="gpu" view={processView} />
        )}
      </ModuleFrame>
    </>
  );
}
