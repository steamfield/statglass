/** The Memory page's swap chart, its floor on the memory unit's ladder, and its empty notice. */
import { type ByteUnits, formatBytes } from "@core/format";
import type { Event } from "@core/generated/types";
import { type ComponentProps, useCallback } from "react";
import {
  type ModuleSeries,
  type SeriesView,
  useSeriesView,
} from "@/data/module-series";
import { type Ceiling, ModuleChart } from "@/module/module-chart";
import { ModuleNotice } from "@/module/module-notice";

const SWAP_CHART_HEIGHT = 110;
const NO_EVENTS: readonly Event[] = [];
/** The desktop's swap floors: 128 MiB on the binary ladder, 100 MB on the decimal one. */
const BINARY_SWAP_FLOOR = 128 * 1024 ** 2;
const DECIMAL_SWAP_FLOOR = 100e6;

/** Chart props the Memory page's used and swap charts share. */
export type ChartCommon = Pick<
  ComponentProps<typeof ModuleChart>,
  | "gaps"
  | "range"
  | "nowMs"
  | "grid"
  | "clockOffsetMs"
  | "loading"
  | "module"
  | "accent"
>;

/**
 * The swap chart's autoscaled ceiling: its floor and ladder follow the memory unit,
 * so a GiB axis steps 128 MiB, 256 MiB… and a GB axis 100 MB, 200 MB…, as on the desktop.
 */
export function swapCeiling(bytes: ByteUnits): Ceiling {
  return bytes === "GiB"
    ? { min: BINARY_SWAP_FLOOR, ladder: "binary" }
    : { min: DECIMAL_SWAP_FLOOR, ladder: "decimal" };
}

/** The swap chart; reads its own points so the history notice stays with the used chart. */
export function SwapChart({
  series,
  chartProps,
  bytes,
}: {
  series: ModuleSeries;
  chartProps: (view: SeriesView) => ChartCommon;
  bytes: ByteUnits;
}) {
  const view = useSeriesView(series);
  const format = useCallback(
    (value: number) => formatBytes(value, { units: bytes }),
    [bytes]
  );
  const swap = view.grid?.values["mem.swap_used"] ?? [];
  const hasSwapSamples = swap.some((value) => value !== null);
  return (
    <>
      <ModuleChart
        {...chartProps(view)}
        series={
          hasSwapSamples
            ? [{ key: "mem.swap_used", label: "Used", step: 1, values: swap }]
            : []
        }
        ceiling={swapCeiling(bytes)}
        format={format}
        events={NO_EVENTS}
        height={SWAP_CHART_HEIGHT}
        label="Swap used"
      />
      {series.isSuccess && !hasSwapSamples && (
        <ModuleNotice message="No swap samples in this range" />
      )}
    </>
  );
}
