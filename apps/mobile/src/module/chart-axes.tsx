/** Time and value axes for module charts and heatmaps. */
import { type AxisTick, timeTicks } from "@core/chart-math/axis-ticks";
import { CHART_CAPTION_CHAR_WIDTH_PX } from "@core/widget-models/chart-annotation";
import { useMemo } from "react";
import { View } from "react-native";
import { Text } from "@/ui/text";

/** Multiplier for iOS axis text width estimates over the shared caption size. */
export const AXIS_CHAR_SCALE = 1.4;
/** Space between the value axis and the plot. */
export const AXIS_GAP = 8;

/** Estimated rendered width of an axis label at the given font scale. */
export const axisLabelWidth = (label: string, fontScale: number) =>
  label.length * CHART_CAPTION_CHAR_WIDTH_PX * fontScale * AXIS_CHAR_SCALE;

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

/**
 * Time axis over a window in host time: ticks for `fromMs` to `toMs`, labelled
 * relative to `nowMs`, spaced for `width` points of plot at text `scale`.
 */
export function RangeTimeAxis({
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

/** Vertical value axis, labels right-aligned beside the plot. */
export function ValueAxis({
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
