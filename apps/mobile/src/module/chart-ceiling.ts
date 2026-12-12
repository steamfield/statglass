/** The y-axis ceiling a module chart draws against. */
import { niceCeiling } from "@core/chart-math";
import type { Ceiling, ChartSeries } from "./chart-types";

/** A fixed ceiling as given, or a nice ceiling above the series' peak. */
export function chartCeiling(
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
