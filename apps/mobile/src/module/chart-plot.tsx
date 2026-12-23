/** The scrubbable plot: gridlines, the series area at its true offset, crosshair and markers. */
import type { AxisTick } from "@core/chart-math/axis-ticks";
import type { Accent } from "@core/widget-models/tokens";
import { useColorScheme, View } from "react-native";
import { GestureDetector } from "react-native-gesture-handler";
import { ChartLight } from "@/widgets/chart-pending";
import { type Wipe, WipeData } from "@/widgets/lib/wipe";
import { StreamArea, StreamGrid } from "@/widgets/stream-area";
import { ScrubMarkers } from "./chart-readout";
import type { ScrubMarker, usePinnedFrame } from "./chart-scrub";
import type { ChartSeries } from "./chart-types";

type Scrub = ReturnType<typeof usePinnedFrame>["scrub"];

interface ChartPlotProps {
  scrub: Scrub;
  wipe: Wipe;
  label: string;
  loading: boolean;
  preview: boolean;
  empty: boolean;
  /** Accessibility value text for the scrubbed reading. */
  reading: { text: string } | undefined;
  markers: readonly ScrubMarker[];
  series: readonly ChartSeries[];
  yTicks: readonly AxisTick[];
  yMax: number;
  accent: Accent;
  height: number;
  width: number;
  fromMs: number;
  span: number;
  drawSeries: boolean;
  /** Start of the shared grid's first bucket, in host time. */
  gridLeft: number;
  count: number;
  endMs: number;
  interval: number;
}

/** Gesture surface over the stream area; owns the crosshair. */
export function ChartPlot({
  scrub,
  wipe,
  label,
  loading,
  preview,
  empty,
  reading,
  markers,
  series,
  yTicks,
  yMax,
  accent,
  height,
  width,
  fromMs,
  span,
  drawSeries,
  gridLeft,
  count,
  endMs,
  interval,
}: ChartPlotProps) {
  const scheme = useColorScheme() ?? "light";
  const crosshairLeft = Math.max(0, Math.min(width - 1, scrub.x));
  return (
    <GestureDetector gesture={scrub.gesture}>
      <View
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel={label}
        accessibilityHint={
          empty
            ? undefined
            : "Swipe up or down to read samples. Double tap to pin or clear a reading."
        }
        accessibilityValue={reading}
        accessibilityState={{ busy: loading || preview, disabled: empty }}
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
        style={{ height }}
      >
        <View
          pointerEvents="none"
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        >
          <StreamGrid
            yMax={yMax}
            scheme={scheme}
            showBaseline
            showCeiling={false}
            height={height}
            gridlines={yTicks.slice(1).map(({ value }) => value)}
          />
          <WipeData wipe={wipe}>
            <View style={{ height }}>
              {drawSeries && (
                <View
                  className="absolute top-0"
                  style={{
                    left: (width * (gridLeft - fromMs)) / span,
                    width: (width * Math.max(1, count - 1) * interval) / span,
                  }}
                >
                  <StreamArea
                    variant="spark"
                    series={[...series]}
                    tEndMs={endMs}
                    intervalMs={interval}
                    yMax={yMax}
                    accent={accent}
                    height={height}
                  />
                </View>
              )}
            </View>
          </WipeData>
          <ChartLight wipe={wipe} accent={accent} height={height} />
        </View>
        {scrub.slot >= 0 && (
          <>
            <View
              accessible={false}
              pointerEvents="none"
              className={
                scrub.isPinned
                  ? "absolute inset-y-0 w-0.5 bg-foreground"
                  : "absolute inset-y-0 w-px bg-foreground"
              }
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
  );
}
