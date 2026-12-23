import type { ClusterView } from "@core/cpu-clusters";
import {
  formatDuration,
  formatHistoryTime,
  formatPercent,
  resolutionWords,
} from "@core/format";
import { gapBands } from "@core/history-state";
import { selectCpuCores } from "@core/live-selectors";
import { spanWords } from "@core/live-window";
import { seriesKey, seriesKeyString } from "@core/series-key";
import { HEATMAP_COLUMNS } from "@core/series-stats";
import { DAY_MS } from "@core/time-grid";
import { gapBandsModel } from "@core/widget-models/gap-band";
import { heatMatrixModel } from "@core/widget-models/heat-matrix";
import { useContext, useMemo, useState } from "react";
import { useWindowDimensions, View } from "react-native";
import { shallow } from "zustand/shallow";
import { useConnection } from "@/data/connection";
import {
  type HistoryRange,
  useHostHistory,
  useRefreshOnRangeChange,
} from "@/data/history";
import { useHostLive } from "@/data/live";
import { ChartCard } from "@/module/chart-card";
import { HistoryNotice } from "@/module/history-notice";
import { ModuleNotice } from "@/module/module-notice";
import type { ModulePageProps } from "@/module/pages/index";
import { useHistoryPlot } from "@/module/range-preview";
import { RecordedByAgent } from "@/module/recorder";
import { Text } from "@/ui/text";
import { type HeatColumns, HeatMatrix, scaled } from "@/widgets/heat-matrix";

/** Room for "P11" and "100%" at the default text size. */
const SIDES: HeatColumns = { label: 28, reading: 34 };
const HEATMAP_WIDTH = { columns: HEATMAP_COLUMNS };

function HeatmapTimeScale({
  windowMs,
  endMs,
  nowMs,
}: {
  windowMs: number;
  endMs: number;
  nowMs: number;
}) {
  const side = scaled(SIDES, useWindowDimensions().fontScale);
  return (
    <View className="flex-row items-center gap-2">
      <View style={{ width: side.label }} />
      <View className="flex-1 flex-row justify-between gap-1">
        <Text variant="axis">−{formatDuration(windowMs)}</Text>
        <Text variant="axis">−{formatDuration(windowMs / 2)}</Text>
        <Text variant="axis" className="shrink text-right">
          {endMs >= nowMs
            ? "now"
            : formatHistoryTime(endMs, windowMs >= DAY_MS)}
        </Text>
      </View>
      <View style={{ width: side.reading }} />
    </View>
  );
}

function coreGrouping(cores: readonly { letter: ClusterView["letter"] }[]) {
  const efficiency = cores.filter(({ letter }) => letter === "E").length;
  return efficiency === 0
    ? `${cores.length} cores in one group`
    : `${cores.length - efficiency} performance cores, ${efficiency} efficiency cores`;
}

/** Render the per-core CPU load heatmap card. */
export function CoreLoad({
  host,
  hostName,
  remote,
  clusters,
  range,
}: Pick<ModulePageProps, "host" | "remote"> & {
  hostName: string | undefined;
  clusters: readonly ClusterView[];
  range: HistoryRange;
}) {
  const [width, setWidth] = useState(0);
  const laidOut = width > 0;
  const cores = useMemo(
    () =>
      clusters.flatMap(({ letter, cores }) =>
        cores.map((id) => {
          const selector = seriesKey("cpu.load", { core: id });
          return { id, letter, selector, key: seriesKeyString(selector) };
        })
      ),
    [clusters]
  );
  const selection = useMemo(
    () => cores.map(({ selector }) => selector),
    [cores]
  );
  const history = useHostHistory(
    host,
    selection,
    range,
    laidOut && selection.length > 0 ? HEATMAP_WIDTH : null
  );
  const windowMs = range.toMs - range.fromMs;
  useRefreshOnRangeChange(windowMs, history);
  const keys = useMemo(() => cores.map(({ key }) => key), [cores]);
  const { grid, gaps, displayedRange, loading, preview, nowMs } =
    useHistoryPlot(host, selection, range, width, history, keys);
  const displayedMs = displayedRange.toMs - displayedRange.fromMs;
  const current = useHostLive(host, selectCpuCores, shallow);
  const live = useConnection(host, remote, null).state === "live";
  const span = spanWords(displayedMs, null);
  const title = `Per-core load, ${span}`;
  const covered = useMemo(
    () =>
      Object.values(grid?.values ?? {}).filter((values) =>
        values.some((value) => value !== null)
      ).length,
    [grid]
  );
  const model = heatMatrixModel({
    rows: cores.map(({ id, key, letter }) => ({
      key,
      label: id,
      group: letter,
      current: live ? (current[id] ?? null) : null,
      values: grid?.values[key] ?? [],
    })),
    loading,
    timeline: {
      windowMs: displayedMs,
      // A single track per core reserves the row without mounting 60 empty cells.
      bucketMs: grid?.bucketMs ?? windowMs,
      endMs: grid?.endMs ?? null,
    },
    domain: [0, 100],
    format: formatPercent,
    accent: "cpu",
    ariaLabel: grid
      ? `${title}, ${coreGrouping(cores)}, ${covered} of ${cores.length} cores with history, each column a ${resolutionWords(grid.bucketMs)}`
      : title,
  });
  const agent = useContext(RecordedByAgent);
  const bands = useMemo(() => {
    if (!gaps || !grid) return [];
    const toMs = grid.endMs + grid.bucketMs;
    const fromMs = toMs - model.columns * grid.bucketMs;
    return gapBandsModel(
      gapBands(gaps, displayedRange.fromMs, displayedRange.toMs, {
        module: "cpu",
        style: "duration",
        agent,
      }),
      fromMs,
      toMs
    ).map((band) => ({ ...band, showCaption: false }));
  }, [gaps, displayedRange, grid, model.columns, agent]);
  return (
    <ChartCard
      accent="cpu"
      className="gap-2"
      testID="core-heatmap-layout"
      onLayout={({ nativeEvent }) => setWidth(nativeEvent.layout.width)}
    >
      <Text variant="cardTitle" accessibilityRole="header">
        {title}
      </Text>
      {(history.isPending || grid) && (
        <>
          <HeatMatrix
            preview={preview !== null}
            model={model}
            height={0}
            gapBands={bands}
            sides={SIDES}
            showNotice={false}
          />
          <HeatmapTimeScale
            windowMs={displayedMs}
            endMs={displayedRange.toMs}
            nowMs={nowMs}
          />
        </>
      )}
      {preview && <ModuleNotice message={preview.label} />}
      {laidOut && (
        <HistoryNotice
          query={history}
          hostName={hostName}
          hasSamples={covered > 0}
          showLoading={!history.isPending}
        />
      )}
    </ChartCard>
  );
}
