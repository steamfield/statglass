/** The Network history chart's ceiling captions, one per direction. */
import { valueTicks } from "@core/chart-math/axis-ticks";
import { Text } from "@/ui/text";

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
