/** Mirrored upload and download history with sample inspection. */
import { eventLabel } from "@core/events";
import { formatRate, type RateUnits } from "@core/format";
import type { Event, Gap } from "@core/generated/types";
import { gapBands } from "@core/history-state";
import { NETWORK_HERO } from "@core/module-hero";
import { MINUTE_MS } from "@core/time-grid";
import { annotationsModel } from "@core/widget-models/chart-annotation";
import { gapBandsModel } from "@core/widget-models/gap-band";
import { memo, useCallback, useMemo, useState } from "react";
import { useWindowDimensions, View } from "react-native";
import { GestureDetector } from "react-native-gesture-handler";
import type { HistoryRange } from "@/data/history";
import type { SeriesGrid } from "@/data/module-series";
import { useNiceCeiling } from "@/data/nice-ceiling";
import { RangeTimeAxis } from "@/module/chart-axes";
import { ChartReadout } from "@/module/chart-readout";
import { usePinnedFrame } from "@/module/chart-scrub";
import type { ChartSeries } from "@/module/chart-types";
import { Text } from "@/ui/text";
import { ChartAnnotationBand } from "@/widgets/chart-annotations";
import { GapBands } from "@/widgets/gap-bands";
import { MirrorBarsPlot } from "@/widgets/mirror-bars";
import { DirectionCeiling } from "./history-axes";
import { networkReadout } from "./history-readout";

const { upKey, downKey, upLabel, downLabel, minCeiling } = NETWORK_HERO.chart;
// The desktop's module mirror chart: 72 up, 120 down and the 1 pt axis, 193 in all.
const UP_HEIGHT = 72;
const DOWN_HEIGHT = 120;
const HEIGHT = UP_HEIGHT + DOWN_HEIGHT + 1;
const SUBJECT = "Network history, upload above the line, download below";
// Never written to; typed as the chart series' values so the readout can take it.
const NO_VALUES: ChartSeries["values"] = [];
// Rolling history refreshes once a minute, so a missed refresh breaks the hold.
const REFRESH = { intervalMs: MINUTE_MS };
const HistoryBars = memo(MirrorBarsPlot);

/** Render mirrored network history with one scale per direction. */
export function NetworkHistoryChart({
  grid,
  range,
  nowMs,
  loading,
  gaps,
  events,
  rate,
}: {
  grid: SeriesGrid | null;
  range: HistoryRange;
  nowMs: number;
  loading: boolean;
  gaps: readonly Gap[];
  events: readonly Event[];
  /** The network unit the axis captions and readout use. */
  rate: RateUnits;
}) {
  const [width, setWidth] = useState(0);
  const { fontScale } = useWindowDimensions();
  const format = useCallback(
    (bytesPerSecond: number) => formatRate(bytesPerSecond, { units: rate }),
    [rate]
  );
  const liveUp = grid?.values[upKey] ?? NO_VALUES;
  const liveDown = grid?.values[downKey] ?? NO_VALUES;
  const liveHasSamples = [...liveUp, ...liveDown].some(
    (value) => value !== null
  );
  // Without samples the chart offers nothing to scrub, so it has no buckets to pin.
  const { frame, scrub } = usePinnedFrame(
    {
      up: liveUp,
      down: liveDown,
      series: liveHasSamples ? [{ values: liveUp }, { values: liveDown }] : [],
      grid,
      range,
      nowMs,
      gaps,
      events,
    },
    width,
    { barCenters: true }
  );
  const { up, down } = frame;
  const { fromMs, toMs } = frame.range;
  const span = toMs - fromMs;
  const count = Math.max(up.length, down.length);
  const hasSamples = frame.series.length > 0;
  const intervalMs = frame.grid?.bucketMs ?? span;
  const firstMs = frame.grid
    ? frame.grid.endMs - (count - 1) * intervalMs
    : fromMs;
  const upMax = useNiceCeiling(up, toMs, minCeiling, REFRESH);
  const downMax = useNiceCeiling(down, toMs, minCeiling, REFRESH);
  const plotInset = (width * (firstMs - fromMs)) / span;
  const plotWidth = count > 0 ? (width * count * intervalMs) / span : width;
  const annotations = annotationsModel(
    frame.events.map((event) => ({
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
      gapBands(frame.gaps, fromMs, toMs, {
        module: "network",
        style: "duration",
      }),
    [frame.gaps, fromMs, toMs]
  );
  const bands = useMemo(
    () => gapBandsModel(gapSpecs, fromMs, toMs),
    [gapSpecs, fromMs, toMs]
  );
  const { time, resolution, values, gapNote, accessibilityValue } =
    networkReadout({
      slot: scrub.slot,
      firstMs,
      intervalMs,
      span,
      grid: frame.grid,
      count,
      up,
      down,
      gapSpecs,
      format,
    });
  return (
    <View className="gap-1.5">
      <ChartAnnotationBand
        annotations={annotations}
        widthPx={width}
        fontScale={fontScale}
        inset={0}
      />
      <DirectionCeiling
        arrow="↑"
        direction={upLabel}
        ceiling={upMax}
        format={format}
      />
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
            onAccessibilityEscape={scrub.isPinned ? scrub.clear : undefined}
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
      <DirectionCeiling
        arrow="↓"
        direction={downLabel}
        ceiling={downMax}
        format={format}
      />
      <RangeTimeAxis
        fromMs={fromMs}
        toMs={toMs}
        nowMs={frame.nowMs}
        width={width}
        scale={Math.min(1.5, fontScale)}
      />
      {time !== null && (
        <ChartReadout
          time={time}
          resolution={resolution}
          values={values}
          gapNote={gapNote}
          accent="net"
          clear={scrub.isPinned ? scrub.clear : undefined}
        />
      )}
      {time === null && hasSamples && (
        <Text variant="caption">Drag to inspect. Touch and hold to pin.</Text>
      )}
    </View>
  );
}
