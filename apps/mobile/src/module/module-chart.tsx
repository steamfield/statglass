/** Interactive module area/line chart with axes, gap bands, annotations, and scrub readout. */
import { type CeilingLadder, niceCeiling } from "@core/chart-math";
import {
  type AxisTick,
  timeTicks,
  valueTicks,
} from "@core/chart-math/axis-ticks";
import { eventLabel } from "@core/events";
import { formatHistoryTime, MISSING } from "@core/format";
import type { Event, Gap, Module } from "@core/generated/types";
import { gapBands } from "@core/history-state";
import { hostClock } from "@core/host-clock";
import { DAY_MS } from "@core/time-grid";
import {
  annotationsModel,
  CHART_CAPTION_CHAR_WIDTH_PX,
} from "@core/widget-models/chart-annotation";
import { gapBandsModel } from "@core/widget-models/gap-band";
import type { StreamAreaSeries } from "@core/widget-models/stream-area";
import type { Accent } from "@core/widget-models/tokens";
import { useMemo, useState } from "react";
import { useColorScheme, useWindowDimensions, View } from "react-native";
import { GestureDetector } from "react-native-gesture-handler";
import Animated from "react-native-reanimated";
import type { HistoryRange } from "@/data/history";
import { Button } from "@/ui/button";
import { Text } from "@/ui/text";
import { ChartAnnotationBand } from "@/widgets/chart-annotations";
import { resolveColor } from "@/widgets/colors";
import { GapBands } from "@/widgets/gap-bands";
import { useReveal } from "@/widgets/lib/reveal";
import { StreamArea } from "@/widgets/stream-area";
import {
  type ScrubMarker,
  scrubGapNote,
  scrubMarkers,
  scrubResolution,
  usePinnedFrame,
} from "./chart-scrub";

/** Multiplier for iOS axis text width estimates over the shared caption size. */
export const AXIS_CHAR_SCALE = 1.4;
const AXIS_GAP = 8;
const DOT_SIZE = 7;
const DOT_RADIUS = DOT_SIZE / 2;
const axisLabelWidth = (label: string, fontScale: number) =>
  label.length * CHART_CAPTION_CHAR_WIDTH_PX * fontScale * AXIS_CHAR_SCALE;

export interface ChartSeries extends StreamAreaSeries {
  label: string;
  /** The measured values behind stacked line geometry. */
  readings?: readonly (number | null)[] | undefined;
}

export type Ceiling = number | { min: number; ladder?: CeilingLadder };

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
  grid?: { endMs: number; bucketMs: number } | null;
  loading?: boolean;
  /** Current right edge of the requested window, in host time. */
  nowMs?: number;
}

function ChartLegend({
  series,
  accent,
}: {
  series: readonly ChartSeries[];
  accent: Accent;
}) {
  const scheme = useColorScheme() === "dark" ? "dark" : "light";
  if (series.length < 2) return null;
  return (
    <View className="flex-row flex-wrap gap-3">
      {series.map(({ key, label, step }) => (
        <View key={key} className="flex-row items-center gap-1.5">
          <View
            accessible={false}
            className="size-2 rounded-full"
            style={{
              backgroundColor: resolveColor(
                { kind: "accent", step, ink: true },
                scheme,
                accent
              ),
            }}
          />
          <Text variant="caption">{label}</Text>
        </View>
      ))}
    </View>
  );
}

/** Horizontal time axis shared by module charts and heatmaps. */
export function TimeAxis({
  ticks,
  width,
  scale,
}: {
  ticks: readonly AxisTick[];
  width: number;
  scale: number;
}) {
  return (
    <View style={{ height: Math.ceil(15 * scale) }}>
      {ticks.map(({ value, frac, label }) => {
        const box = axisLabelWidth(label, scale);
        const left = Math.max(0, Math.min(width - box, frac * width - box / 2));
        return (
          <Text
            key={value}
            variant="axis"
            numberOfLines={1}
            className="absolute"
            style={{
              left,
              width: box,
              textAlign: frac === 0 ? "left" : frac === 1 ? "right" : "center",
            }}
          >
            {label}
          </Text>
        );
      })}
    </View>
  );
}

function ValueAxis({
  ticks,
  height,
  scale,
  width,
}: {
  ticks: readonly AxisTick[];
  height: number;
  scale: number;
  width: number;
}) {
  const lineHeight = Math.ceil(15 * scale);
  return (
    <View style={{ width, height }}>
      {ticks.map(({ value, frac, label }) => (
        <Text
          key={value}
          variant="axis"
          numberOfLines={1}
          className="absolute inset-x-0 text-right"
          style={{ top: (height - lineHeight) * (1 - frac) }}
        >
          {label}
        </Text>
      ))}
    </View>
  );
}

interface ChartFigure {
  key: string;
  label: string;
  step: ChartSeries["step"];
  figure: string;
  missing: boolean;
}

function ScrubMarkers({
  markers,
  left,
  accent,
}: {
  markers: readonly ScrubMarker[];
  left: number;
  accent: Accent;
}) {
  const scheme = useColorScheme() === "dark" ? "dark" : "light";
  return (
    <>
      {markers.map(({ key, step, top }) => (
        <View
          key={key}
          testID="scrub-marker"
          accessible={false}
          pointerEvents="none"
          className="absolute size-[7px] rounded-full border-[1.5px] bg-background"
          // Runtime pixel coordinates and resolved accent ink for the scrubbed point.
          style={{
            left: left - DOT_RADIUS,
            top: top - DOT_RADIUS,
            borderColor: resolveColor(
              { kind: "accent", step, ink: true },
              scheme,
              accent
            ),
          }}
        />
      ))}
    </>
  );
}

function ChartReadout({
  time,
  resolution,
  values,
  gapNote,
  accent,
  clear,
}: {
  time: string;
  resolution: string | null;
  values: readonly ChartFigure[];
  gapNote: string | null;
  accent: Accent;
  clear?: (() => void) | undefined;
}) {
  const scheme = useColorScheme() === "dark" ? "dark" : "light";
  return (
    <View className="flex-row flex-wrap items-start justify-between gap-2">
      <View className="shrink gap-1">
        <View className="flex-row flex-wrap items-baseline gap-2">
          <Text variant="caption" tabular>
            {time}
          </Text>
          {resolution && <Text variant="caption">{resolution}</Text>}
        </View>
        {gapNote !== null ? (
          <Text variant="caption">{gapNote}</Text>
        ) : (
          values.map(({ key, label, step, figure }) => (
            <View key={key} className="flex-row items-center gap-1.5">
              <View
                accessible={false}
                className="size-2 rounded-full"
                // Theme-resolved series ink color.
                style={{
                  backgroundColor: resolveColor(
                    { kind: "accent", step, ink: true },
                    scheme,
                    accent
                  ),
                }}
              />
              <Text variant="value">
                {label} · {figure}
              </Text>
            </View>
          ))
        )}
      </View>
      {clear && <Button variant="link" label="Clear pin" onPress={clear} />}
    </View>
  );
}

function chartFigures(
  series: readonly ChartSeries[],
  slot: number,
  count: number,
  format: ModuleChartProps["format"]
): ChartFigure[] {
  if (slot < 0) return [];
  return series.map(({ key, label, step, values, readings = values }) => {
    const value = readings[slot - (count - readings.length)];
    return {
      key,
      label,
      step,
      figure: value == null ? MISSING : format(value),
      missing: value == null,
    };
  });
}

function chartCeiling(
  series: readonly ChartSeries[],
  ceiling: Ceiling
): number {
  if (typeof ceiling === "number") return ceiling;
  const peak = series.reduce(
    (highest, { values }) =>
      values.reduce<number>((max, value) => Math.max(max, value ?? 0), highest),
    0
  );
  return niceCeiling(peak, ceiling.min, ceiling.ladder);
}

function spokenReading(
  time: string | null,
  resolution: string | null,
  figures: readonly ChartFigure[],
  gapNote: string | null
) {
  if (time === null) return undefined;
  const header = resolution ? [time, resolution] : [time];
  if (gapNote !== null) return { text: [...header, gapNote].join(", ") };
  const values = figures.map(
    ({ label, figure, missing }) =>
      `${label}: ${missing ? "No samples" : figure}`
  );
  return { text: [...header, ...values].join(", ") };
}

function buildChartReadout({
  selection,
  slot,
  series,
  grid,
  gapSpecs,
  count,
  span,
  yMax,
  height,
  drawSeries,
  format,
}: {
  selection: number | null;
  slot: number;
  series: readonly ChartSeries[];
  grid: ModuleChartProps["grid"];
  gapSpecs: ReturnType<typeof gapBands>;
  count: number;
  span: number;
  yMax: number;
  height: number;
  drawSeries: boolean;
  format: ModuleChartProps["format"];
}) {
  const time =
    selection === null ? null : formatHistoryTime(selection, span >= DAY_MS);
  const resolution = scrubResolution(grid, count);
  const values = chartFigures(series, slot, count, format);
  const gapNote =
    selection !== null && values.every(({ missing }) => missing)
      ? scrubGapNote(gapSpecs, selection, grid?.bucketMs ?? 0)
      : null;
  const reading = spokenReading(time, resolution, values, gapNote);
  const markers =
    drawSeries && slot >= 0
      ? scrubMarkers(series, slot, count, yMax, height)
      : [];
  return { time, resolution, values, gapNote, reading, markers };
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
  const { frame, timeGrid, times, scrub } = usePinnedFrame(
    { series, gaps, events, grid, range, nowMs },
    width
  );
  const { fromMs, toMs } = frame.range;
  const span = toMs - fromMs;
  const { count, endMs, interval, firstMs } = timeGrid;
  const yMax = useMemo(
    () => chartCeiling(frame.series, ceiling),
    [frame.series, ceiling]
  );
  const yTicks = useMemo(() => valueTicks(yMax, format), [yMax, format]);
  const xTicks = useMemo(
    () =>
      timeTicks(fromMs, toMs, width, {
        clockOffsetMs: 0,
        nowMs: frame.nowMs,
        captionScale: axisScale * AXIS_CHAR_SCALE,
      }),
    [fromMs, toMs, width, frame.nowMs, axisScale]
  );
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
      }),
    [frame.gaps, fromMs, toMs, module]
  );
  const bands = useMemo(
    () => gapBandsModel(gapSpecs, fromMs, toMs),
    [gapSpecs, fromMs, toMs]
  );
  const gridLeft = count === 1 ? firstMs - interval : firstMs;
  const axisWidth = Math.max(
    ...yTicks.map(({ label }) => axisLabelWidth(label, axisScale))
  );
  const drawSeries = !loading && width > 0 && count > 0;
  const crosshairLeft = Math.max(0, Math.min(width - 1, scrub.x));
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
  const reveal = useReveal(loading);
  const showHint = time === null && count > 0;

  return (
    <View className="gap-2">
      <ChartLegend series={frame.series} accent={accent} />
      <View>
        <ChartAnnotationBand
          annotations={annotations}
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
              <GestureDetector gesture={scrub.gesture}>
                <View
                  accessible
                  accessibilityRole="adjustable"
                  accessibilityLabel={label}
                  accessibilityHint="Swipe up or down to read samples. Double tap to pin or clear a reading."
                  accessibilityValue={reading}
                  accessibilityState={{
                    busy: loading,
                    disabled: times.length === 0,
                  }}
                  accessibilityActions={[
                    { name: "increment" },
                    { name: "decrement" },
                    {
                      name: "activate",
                      label: scrub.isPinned ? "Clear pin" : "Pin reading",
                    },
                  ]}
                  onAccessibilityTap={scrub.togglePin}
                  onAccessibilityAction={({ nativeEvent }) =>
                    scrub.handleAction(nativeEvent.actionName)
                  }
                  className="overflow-hidden"
                  style={{ height }}
                >
                  <View
                    pointerEvents="none"
                    accessibilityElementsHidden
                    importantForAccessibility="no-hide-descendants"
                  >
                    <StreamArea
                      series={[]}
                      tEndMs={toMs}
                      intervalMs={span}
                      yMax={yMax}
                      accent={accent}
                      height={height}
                      gridlines={yTicks.slice(1).map(({ value }) => value)}
                      loading={loading}
                    />
                    {drawSeries && (
                      <Animated.View
                        className="absolute top-0"
                        style={[
                          {
                            left: (width * (gridLeft - fromMs)) / span,
                            width:
                              (width * Math.max(1, count - 1) * interval) /
                              span,
                          },
                          reveal,
                        ]}
                      >
                        <StreamArea
                          variant="spark"
                          series={[...frame.series]}
                          tEndMs={endMs}
                          intervalMs={interval}
                          yMax={yMax}
                          accent={accent}
                          height={height}
                        />
                      </Animated.View>
                    )}
                  </View>
                  {scrub.slot >= 0 && (
                    <>
                      <View
                        accessible={false}
                        pointerEvents="none"
                        className="absolute inset-y-0 w-px bg-foreground"
                        // Runtime pixel coordinate of the scrubbed bucket.
                        style={{ left: crosshairLeft }}
                      />
                      {markers.length > 0 && (
                        <ScrubMarkers
                          markers={markers}
                          left={crosshairLeft}
                          accent={accent}
                        />
                      )}
                    </>
                  )}
                </View>
              </GestureDetector>
              <View className="mt-2">
                <TimeAxis ticks={xTicks} width={width} scale={axisScale} />
              </View>
              <GapBands
                bands={bands}
                widthPx={width}
                height={height}
                fontScale={fontScale}
              />
            </View>
          </View>
        </View>
      </View>
      {time && (
        <ChartReadout
          time={time}
          resolution={resolution}
          values={values}
          gapNote={gapNote}
          accent={accent}
          clear={scrub.isPinned ? scrub.clear : undefined}
        />
      )}
      {showHint && (
        <Text variant="caption">Drag to inspect. Touch and hold to pin.</Text>
      )}
    </View>
  );
}
