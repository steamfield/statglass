/** The Network history chart's axes: the time axis below and each direction's ceiling caption. */
import { timeTicks, valueTicks } from "@core/chart-math/axis-ticks";
import { useMemo } from "react";
import { AXIS_CHAR_SCALE, TimeAxis } from "@/module/module-chart";
import { Text } from "@/ui/text";

/** Time ticks under the mirrored bars. */
export function NetworkTimeAxis({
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

/** "↑ Upload · 8 Mb/s": one direction's ceiling, formatted in the network unit. */
export function DirectionCeiling({
  arrow,
  direction,
  ceiling,
  format,
}: {
  arrow: string;
  direction: string;
  ceiling: number;
  /** Formats a rate in bytes per second, in the viewer's network unit. */
  format: (bytesPerSecond: number) => string;
}) {
  const value = valueTicks(ceiling, format, { count: 2 }).at(-1)?.label;
  return <Text variant="axis">{`${arrow} ${direction} · ${value}`}</Text>;
}
