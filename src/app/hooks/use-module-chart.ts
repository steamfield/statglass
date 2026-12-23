import { seriesRange } from "@core/chart-math";
import type { Module } from "@core/generated/types";
import { RING_SPAN_MS } from "@core/generated/types";
import { type GapBandSpec, pendingToFirstRow } from "@core/history-state";
import { spanWords } from "@core/live-window";
import { useGapBands } from "~/hooks/use-gap-bands";
import { useModuleEnd } from "~/hooks/use-module-end";
import { useModuleSeries } from "~/hooks/use-module-series";
import type { WindowSeries } from "~/hooks/use-window-series";
import { historyTicks } from "~/widgets/lib/chart-labels";

/** A module history chart's x ticks, oldest to "now", unless a card says otherwise. */
const DEFAULT_X_TICKS = 5;

/** What a module page's history chart draws over, from `useModuleChart`. */
export interface ModuleChart {
  series: WindowSeries;
  gaps: GapBandSpec[];
  /** Whether the chart is brushable (its points line up with 10 s buckets). */
  brush: boolean;
  /** The range follows now; false once its end is fixed. */
  live: boolean;
  /** The range's fixed end, or null while it follows now. */
  endMs: number | null;
  /** "last 15 minutes" or "selected dates", for titles and labels. */
  span: string;
  xTicks: string[];
  windowMs: number;
}

/** When the first drawn value of any series is, null while there is none. */
function firstValueMs({ values, tEndMs, intervalMs }: WindowSeries) {
  let first: number | null = null;
  for (const column of Object.values(values)) {
    const index = column.findIndex((value) => value !== null);
    if (index === -1) continue;
    const ms = tEndMs - (column.length - 1 - index) * intervalMs;
    if (first === null || ms < first) first = ms;
  }
  return first;
}

/**
 * The series, gap bands, span words and x ticks of one module history chart
 * over the module range (D-091). With `brush` the series is read on the
 * brush's buckets (D-099); the owner wraps the card in `brushScopeProps`.
 * A card narrower than about 400 px passes fewer `ticks`, so the dated labels
 * of a fixed range of a day or more don't run into each other.
 */
export function useModuleChart(
  keys: readonly string[],
  windowMs: number,
  module: Module,
  {
    brush = false,
    ticks = DEFAULT_X_TICKS,
  }: { brush?: boolean; ticks?: number } = {}
): ModuleChart {
  const endMs = useModuleEnd();
  const series = useModuleSeries(keys, windowMs, { brush });
  const bands = useGapBands(module);
  const live = endMs === null;
  const gaps =
    live && windowMs <= RING_SPAN_MS
      ? pendingToFirstRow(bands, firstValueMs(series))
      : bands;
  // Before the first answer the axis already spans the range the chart will show.
  const { fromMs, toMs } =
    series.tEndMs === 0
      ? { fromMs: (endMs ?? 0) - windowMs, toMs: endMs ?? 0 }
      : seriesRange(series);
  return {
    series,
    gaps,
    brush,
    live,
    endMs,
    span: spanWords(windowMs, endMs),
    xTicks: historyTicks(fromMs, toMs, live, ticks),
    windowMs,
  };
}
