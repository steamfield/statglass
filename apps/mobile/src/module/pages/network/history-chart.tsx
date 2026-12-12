/** Mirrored upload and download history with sample inspection. */
import { timeTicks, valueTicks } from "@core/chart-math/axis-ticks";
import { eventLabel } from "@core/events";
import { formatHistoryTime, formatRate, MISSING } from "@core/format";
import type { Event, Gap } from "@core/generated/types";
import { gapBands } from "@core/history-state";
import { NETWORK_HERO } from "@core/module-hero";
import { DAY_MS, MINUTE_MS } from "@core/time-grid";
import { annotationsModel } from "@core/widget-models/chart-annotation";
import { gapBandsModel } from "@core/widget-models/gap-band";
import { memo, useMemo, useState } from "react";
import { useColorScheme, useWindowDimensions, View } from "react-native";
import { GestureDetector } from "react-native-gesture-handler";
import type { HistoryRange } from "@/data/history";
import type { SeriesGrid } from "@/data/module-series";
import { useNiceCeiling } from "@/data/nice-ceiling";
import {
  scrubGapNote,
  scrubResolution,
  useChartScrub,
} from "@/module/chart-scrub";
import { AXIS_CHAR_SCALE, TimeAxis } from "@/module/module-chart";
import { Button } from "@/ui/button";
import { Text } from "@/ui/text";
import { ChartAnnotationBand } from "@/widgets/chart-annotations";
import { resolveColor } from "@/widgets/colors";
import { GapBands } from "@/widgets/gap-bands";
import { MirrorBarsPlot } from "@/widgets/mirror-bars";

const { upKey, downKey, upLabel, downLabel, minCeiling } = NETWORK_HERO.chart;
// The desktop's module mirror chart: 72 up, 120 down and the 1 pt axis, 193 in all.
const UP_HEIGHT = 72;
const DOWN_HEIGHT = 120;
const HEIGHT = UP_HEIGHT + DOWN_HEIGHT + 1;
const SUBJECT = "Network history, upload above the line, download below";
const NO_VALUES: readonly (number | null)[] = [];
// Rolling history refreshes once a minute, so a missed refresh breaks the hold.
const REFRESH = { intervalMs: MINUTE_MS };
const HistoryBars = memo(MirrorBarsPlot);

function NetworkTimeAxis({
  fromMs,
  toMs,
  nowMs,
  width,
  scale,
}: {
  fromMs: number;
  toMs: number;
  nowMs: number;
  width: number;
  scale: number;
}) {
  const ticks = useMemo(
    () =>
      timeTicks(fromMs, toMs, width, {
        clockOffsetMs: 0,
        nowMs,
        captionScale: scale * AXIS_CHAR_SCALE,
      }),
    [fromMs, toMs, width, nowMs, scale]
  );
  return <TimeAxis ticks={ticks} width={width} scale={scale} />;
}

function NetworkReadout({
  time,
  resolution,
  upload,
  download,
  gapNote,
  clear,
}: {
  time: string;
  resolution: string | null;
  upload: string;
  download: string;
  gapNote: string | null;
  clear?: (() => void) | undefined;
}) {
  const scheme = useColorScheme() === "dark" ? "dark" : "light";
  const rows = [
    { key: upKey, label: upLabel, figure: upload, step: 2 as const },
    { key: downKey, label: downLabel, figure: download, step: 1 as const },
  ];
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
          rows.map(({ key, label, figure, step }) => (
            <View key={key} className="flex-row items-center gap-1.5">
              <View
                accessible={false}
                className="size-2 rounded-full"
                // Theme-resolved series ink color.
                style={{
                  backgroundColor: resolveColor(
                    { kind: "accent", step, ink: true },
                    scheme,
                    "net"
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

function DirectionCeiling({
  arrow,
  direction,
  ceiling,
}: {
  arrow: string;
  direction: string;
  ceiling: number;
}) {
  const value = valueTicks(ceiling, formatRate, { count: 2 }).at(-1)?.label;
  return <Text variant="axis">{`${arrow} ${direction} · ${value}`}</Text>;
}

function spokenRate(rate: string): string {
  return rate === MISSING ? "No samples" : rate;
}

function buildNetworkReadout({
  slot,
  firstMs,
  intervalMs,
  span,
  grid,
  count,
  up,
  down,
  gapSpecs,
}: {
  slot: number;
  firstMs: number;
  intervalMs: number;
  span: number;
  grid: SeriesGrid | null;
  count: number;
  up: readonly (number | null)[];
  down: readonly (number | null)[];
  gapSpecs: ReturnType<typeof gapBands>;
}) {
  if (slot < 0) {
    return {
      time: null,
      resolution: null,
      upload: MISSING,
      download: MISSING,
      gapNote: null,
      accessibilityValue: undefined,
    };
  }
  const bucketStartMs = firstMs + slot * intervalMs;
  const time = formatHistoryTime(bucketStartMs, span >= DAY_MS);
  const resolution = scrubResolution(grid, count);
  const upValue = up[slot] ?? null;
  const downValue = down[slot] ?? null;
  const upload = formatRate(upValue);
  const download = formatRate(downValue);
  const gapNote =
    upValue === null && downValue === null
      ? scrubGapNote(gapSpecs, bucketStartMs, grid?.bucketMs ?? 0)
      : null;
  const header = resolution ? [time, resolution] : [time];
  const detail =
    gapNote !== null
      ? [gapNote]
      : [
          `${upLabel} ${spokenRate(upload)}`,
          `${downLabel} ${spokenRate(download)}`,
        ];
  return {
    time,
    resolution,
    upload,
    download,
    gapNote,
    accessibilityValue: { text: [...header, ...detail].join(", ") },
  };
}

/** Render mirrored network history with one scale per direction. */
export function NetworkHistoryChart({
  grid,
  range,
  nowMs,
  loading,
  gaps,
  events,
}: {
  grid: SeriesGrid | null;
  range: HistoryRange;
  nowMs: number;
  loading: boolean;
  gaps: readonly Gap[];
  events: readonly Event[];
}) {
  const [width, setWidth] = useState(0);
  const { fontScale } = useWindowDimensions();
  const { fromMs, toMs } = range;
  const span = toMs - fromMs;
  const up = grid?.values[upKey] ?? NO_VALUES;
  const down = grid?.values[downKey] ?? NO_VALUES;
  const count = Math.max(up.length, down.length);
  const hasSamples = [...up, ...down].some((value) => value !== null);
  const intervalMs = grid?.bucketMs ?? span;
  const firstMs = grid ? grid.endMs - (count - 1) * intervalMs : fromMs;
  const times = useMemo(
    () =>
      hasSamples
        ? Array.from(
            { length: count },
            (_, i) => firstMs + (i + 0.5) * intervalMs
          )
        : [],
    [hasSamples, count, firstMs, intervalMs]
  );
  // Center-based hit testing gives the whole bar one target. If the last
  // center is clipped, extend the scrub domain and width by the same ratio.
  const scrubEnd = Math.max(toMs, times.at(-1) ?? toMs);
  const scrub = useChartScrub(
    times,
    { ...range, toMs: scrubEnd },
    (width * (scrubEnd - fromMs)) / span
  );
  const upMax = useNiceCeiling(up, toMs, minCeiling, REFRESH);
  const downMax = useNiceCeiling(down, toMs, minCeiling, REFRESH);
  const plotInset = (width * (firstMs - fromMs)) / span;
  const plotWidth = count > 0 ? (width * count * intervalMs) / span : width;
  const annotations = annotationsModel(
    events.map((event) => ({
      tsMs: event.ts_ms,
      label: eventLabel(event),
      variant: "pill",
    })),
    toMs,
    span,
    width,
    fontScale
  );
  const gapSpecs = useMemo(
    () =>
      gapBands(gaps, fromMs, toMs, { module: "network", style: "duration" }),
    [gaps, fromMs, toMs]
  );
  const bands = useMemo(
    () => gapBandsModel(gapSpecs, fromMs, toMs),
    [gapSpecs, fromMs, toMs]
  );
  const { time, resolution, upload, download, gapNote, accessibilityValue } =
    buildNetworkReadout({
      slot: scrub.slot,
      firstMs,
      intervalMs,
      span,
      grid,
      count,
      up,
      down,
      gapSpecs,
    });
  return (
    <View className="gap-1.5">
      <ChartAnnotationBand
        annotations={annotations}
        widthPx={width}
        fontScale={fontScale}
        inset={0}
      />
      <DirectionCeiling arrow="↑" direction={upLabel} ceiling={upMax} />
      <View
        className="relative"
        testID="history-chart-plot"
        onLayout={({ nativeEvent }) => setWidth(nativeEvent.layout.width)}
      >
        <GestureDetector gesture={scrub.gesture}>
          <View
            accessible
            accessibilityRole="adjustable"
            accessibilityLabel={SUBJECT}
            accessibilityHint={
              hasSamples
                ? "Swipe up or down to read samples. Double tap to pin or clear a reading."
                : undefined
            }
            accessibilityValue={accessibilityValue}
            accessibilityState={{ busy: loading, disabled: !hasSamples }}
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
            style={{ height: HEIGHT }}
          >
            <View
              pointerEvents="none"
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
              className="absolute top-0"
              style={{ left: plotInset, width: width > 0 ? plotWidth : "100%" }}
            >
              <HistoryBars
                up={up}
                down={down}
                upMax={upMax}
                downMax={downMax}
                upHeight={UP_HEIGHT}
                downHeight={DOWN_HEIGHT}
                intervalMs={intervalMs}
                accent="net"
                ariaLabel={SUBJECT}
                loading={loading}
              />
            </View>
            {scrub.slot >= 0 && (
              <View
                accessible={false}
                pointerEvents="none"
                className="absolute inset-y-0 w-px bg-foreground"
                style={{
                  left: Math.max(0, Math.min(width - 1, scrub.x)),
                }}
              />
            )}
          </View>
        </GestureDetector>
        <GapBands
          bands={bands}
          widthPx={width}
          height={HEIGHT}
          fontScale={fontScale}
        />
      </View>
      <DirectionCeiling arrow="↓" direction={downLabel} ceiling={downMax} />
      <NetworkTimeAxis
        fromMs={fromMs}
        toMs={toMs}
        nowMs={nowMs}
        width={width}
        scale={Math.min(1.5, fontScale)}
      />
      {time !== null && (
        <NetworkReadout
          time={time}
          resolution={resolution}
          upload={upload}
          download={download}
          gapNote={gapNote}
          clear={scrub.isPinned ? scrub.clear : undefined}
        />
      )}
      {time === null && hasSamples && (
        <Text variant="caption">Drag to inspect. Touch and hold to pin.</Text>
      )}
    </View>
  );
}
