/** Interactive module area/line chart with axes, gap bands, annotations, and scrub readout. */
import { valueTicks } from "@core/chart-math/axis-ticks";
import { eventLabel } from "@core/events";
import type { Event, Gap, Module } from "@core/generated/types";
import { gapBands } from "@core/history-state";
import { hostClock } from "@core/host-clock";
import { annotationsModel } from "@core/widget-models/chart-annotation";
import { gapBandsModel } from "@core/widget-models/gap-band";
import type { Accent } from "@core/widget-models/tokens";
import { useContext, useMemo, useState } from "react";
import { useWindowDimensions, View } from "react-native";
import type { HistoryRange } from "@/data/history";
import { ChartAnnotationBand } from "@/widgets/chart-annotations";
import { GapBands } from "@/widgets/gap-bands";
import {
  AXIS_GAP,
  axisLabelWidth,
  RangeTimeAxis,
  ValueAxis,
} from "./chart-axes";
import { chartCeiling } from "./chart-ceiling";
import { useInspection } from "./chart-inspection";
import { ChartPlot } from "./chart-plot";
import { ChartLegend } from "./chart-readout";
import { buildChartReadout } from "./chart-readout-model";
import { usePinnedFrame } from "./chart-scrub";
import type { Ceiling, ChartGrid, ChartSeries } from "./chart-types";
import { PreviewPlot, useRangeWipe } from "./range-preview";
import { RecordedByAgent } from "./recorder";

export type { Ceiling, ChartSeries };

interface ModuleChartProps {
  series: readonly ChartSeries[];
  gaps: readonly Gap[];
  ceiling: Ceiling;
  format(v: number): string;
  range: HistoryRange;
  events: readonly Event[];
  formatEvent?: ((event: Event) => string) | undefined;
  clockOffsetMs: number;
  height: number;
  accent?: Accent;
  module?: Module;
  label?: string;
  /** Shared grid for the series, oldest first. All timestamps use the host clock. */
  grid?: ChartGrid;
  loading?: boolean;
  /** Current right edge of the requested window, in host time. */
  nowMs?: number;
}

/** Historical plot. Place the shared area grid at its true offset inside the requested span. */
export function ModuleChart({
  series,
  gaps,
  ceiling,
  format,
  range,
  events,
  formatEvent = eventLabel,
  clockOffsetMs,
  height,
  accent = "cpu",
  module,
  label = "History",
  grid,
  loading = false,
  nowMs = Math.floor(hostClock(clockOffsetMs)()),
}: ModuleChartProps) {
  const [width, setWidth] = useState(0);
  const { fontScale } = useWindowDimensions();
  const axisScale = Math.min(1.5, fontScale);
  const preview = useContext(PreviewPlot);
  const agent = useContext(RecordedByAgent);
  const disabled = loading || preview !== null;
  const wipe = useRangeWipe(loading, preview !== null);
  const canPin = series.some((line) =>
    (line.readings ?? line.values).some((value) => value !== null)
  );
  const { frame, timeGrid, times, scrub } = usePinnedFrame(
    {
      series,
      gaps: preview?.gaps ?? gaps,
      events,
      grid,
      range,
      nowMs: preview?.nowMs ?? nowMs,
    },
    width,
    { disabled, canPin }
  );
  const { fromMs, toMs } = frame.range;
  const span = toMs - fromMs;
  const { count, endMs, interval, firstMs } = timeGrid;
  const yMax = useMemo(
    () => chartCeiling(frame.series, ceiling),
    [frame.series, ceiling]
  );
  const yTicks = useMemo(() => valueTicks(yMax, format), [yMax, format]);
  const annotations = useMemo(
    () =>
      annotationsModel(
        frame.events.map((event) => ({
          tsMs: event.ts_ms,
          label: formatEvent(event),
          variant: "pill",
        })),
        toMs,
        span,
        width,
        fontScale
      ),
    [frame.events, formatEvent, toMs, span, width, fontScale]
  );
  const gapSpecs = useMemo(
    () =>
      gapBands(frame.gaps, fromMs, toMs, {
        ...(module && { module }),
        style: "duration",
        agent,
      }),
    [frame.gaps, fromMs, toMs, module, agent]
  );
  const bands = useMemo(
    () => gapBandsModel(gapSpecs, fromMs, toMs),
    [gapSpecs, fromMs, toMs]
  );
  const axisWidth = Math.max(
    ...yTicks.map(({ label }) => axisLabelWidth(label, axisScale))
  );
  const drawSeries = !loading && width > 0 && count > 0;
  const { time, resolution, values, gapNote, reading, markers } =
    buildChartReadout({
      selection: scrub.selection,
      slot: scrub.slot,
      series: frame.series,
      grid: frame.grid,
      gapSpecs,
      count,
      span,
      yMax,
      height,
      drawSeries,
      format,
    });
  const inspection = useInspection({
    scrub,
    width,
    height,
    reading: { time, resolution, values, gapNote, accent },
    labels: frame.series.map((line) => line.label),
    enabled: canPin && !disabled,
  });

  return (
    <View className="gap-2">
      <ChartLegend series={frame.series} accent={accent} />
      <View>
        <ChartAnnotationBand
          annotations={loading ? [] : annotations}
          late={wipe.late}
          widthPx={width}
          fontScale={fontScale}
          inset={axisWidth + AXIS_GAP}
        />
        <View className="flex-row" style={{ gap: AXIS_GAP }}>
          <ValueAxis
            ticks={yTicks}
            height={height}
            scale={axisScale}
            width={axisWidth}
          />
          <View
            className="min-w-0 flex-1"
            onLayout={({ nativeEvent }) => setWidth(nativeEvent.layout.width)}
            testID="history-chart-plot"
          >
            <View className="relative">
              <ChartPlot
                wipe={wipe}
                scrub={scrub}
                label={label}
                loading={loading}
                preview={preview !== null}
                empty={disabled || times.length === 0 || !canPin}
                reading={reading}
                markers={markers}
                series={frame.series}
                yTicks={yTicks}
                yMax={yMax}
                accent={accent}
                height={height}
                width={width}
                fromMs={fromMs}
                span={span}
                drawSeries={drawSeries}
                gridLeft={count === 1 ? firstMs - interval : firstMs}
                count={count}
                endMs={endMs}
                interval={interval}
              />
              <View className="mt-2">
                <RangeTimeAxis
                  fromMs={fromMs}
                  toMs={toMs}
                  nowMs={frame.nowMs}
                  width={width}
                  scale={axisScale}
                />
              </View>
              <GapBands
                bands={loading ? [] : bands}
                late={wipe.late}
                accent={accent}
                widthPx={width}
                height={height}
                fontScale={fontScale}
              />
              {inspection.overlay}
            </View>
          </View>
        </View>
      </View>
      {inspection.footer}
    </View>
  );
}
