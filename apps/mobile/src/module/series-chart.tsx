/**
 * A module page's main chart subtree: the only part of the page that reads the live
 * ring, so a tick re-renders the chart and its notice, not the page around them.
 */
import { RING_SPAN_MS } from "@core/generated/types";
import { type ReactNode, useContext, useLayoutEffect } from "react";
import { useHostLive } from "@/data/live";
import {
  type ModuleSeries,
  type SeriesView,
  useSeriesView,
} from "@/data/module-series";
import { HistoryNotice } from "@/module/history-notice";
import { ModuleFrameChartReporter } from "@/module/module-frame";
import { ModuleNotice } from "./module-notice";
import { PreviewPlot, useRangePreview } from "./range-preview";

export type { HistoryNoticeError, SeriesView } from "@/data/module-series";

/** How a page draws from the view: one chart with the notice below, or its own layout. */
type ChartDraw =
  | { render: (view: SeriesView) => ReactNode }
  | { layout: (view: SeriesView, notice: ReactNode) => ReactNode };

/** Whether any series in the grid has a measured point. */
function hasSamples(grid: SeriesView["grid"]): boolean {
  return Object.values(grid?.values ?? {}).some((series) =>
    series.some((value) => value !== null)
  );
}

/** Whether the host's history reply clamped older events out of the list. */
function hasTruncatedEvents(data: ModuleSeries["data"]): boolean {
  return data?.clamped.some(({ kind }) => kind === "events") ?? false;
}

/**
 * Whether the module page should show the live-versus-history note: history is the
 * chart's source and either the range is one the desktop draws from history (fixed, or
 * longer than `RING_SPAN_MS`) or the host is under compact demand (connected, live
 * frames arriving, no raw rows).
 *
 * @param liveFlowing - Whether the live stream has delivered a frame and is not stale.
 */
function shouldShowHistoryNote(
  series: ModuleSeries,
  source: SeriesView["source"],
  liveFlowing: boolean
): boolean {
  if (source !== "history") return false;
  const windowMs = series.range.toMs - series.range.fromMs;
  const desktopHistoryRange = !series.range.rolling || windowMs > RING_SPAN_MS;
  return desktopHistoryRange || (series.connected && liveFlowing);
}

/**
 * Picks the chart's points from `series` (`useSeriesView`) once per tick and reports
 * source and event-truncation state to `ModuleFrame`. History and refresh notices
 * go below what `render` draws; a page that draws two
 * charts from the one view passes `layout` instead and places the notice itself.
 *
 * @param hostName - The host's display name for the notice's wording.
 * @throws {RangeError} When `series.range` is empty or reversed.
 */
export function SeriesChart({
  series,
  hostName,
  ...draw
}: {
  series: ModuleSeries;
  hostName?: string | undefined;
} & ChartDraw) {
  const view = useSeriesView(series);
  const measured = hasSamples(view.grid);
  const preview = useRangePreview({
    host: series.host,
    selection: series.read,
    span: series.range.toMs - series.range.fromMs,
    measuredWidth: series.measuredWidth,
    enabled: series.connected && series.isEnabled,
    pending: view.loading,
    frame: measured
      ? {
          view,
          gaps: series.data?.gaps ?? [],
          nowMs: Math.max(view.displayedRange.toMs, series.range.toMs),
        }
      : null,
  });
  const liveFlowing = useHostLive(
    series.host,
    (state) => state.lastFrame !== null && !state.stale
  );
  const reportChartState = useContext(ModuleFrameChartReporter);
  const showHistoryNote = shouldShowHistoryNote(
    series,
    view.source,
    liveFlowing
  );
  const eventsTruncated = hasTruncatedEvents(series.data);
  useLayoutEffect(() => {
    reportChartState?.({ showHistoryNote, eventsTruncated });
  }, [reportChartState, showHistoryNote, eventsTruncated]);
  useLayoutEffect(
    () => () => {
      reportChartState?.(null);
    },
    [reportChartState]
  );
  const notice = preview ? (
    <ModuleNotice message={preview.label} />
  ) : view.source === "history" || series.isError ? (
    <HistoryNotice
      showLoading={!view.loading}
      query={series}
      hostName={hostName}
      hasSamples={measured}
    />
  ) : null;
  const displayed = preview?.frame.view ?? view;
  return (
    <PreviewPlot.Provider value={preview?.frame ?? null}>
      {"layout" in draw ? (
        draw.layout(displayed, notice)
      ) : (
        <>
          {draw.render(displayed)}
          {notice}
        </>
      )}
    </PreviewPlot.Provider>
  );
}
