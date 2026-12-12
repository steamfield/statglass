/**
 * A module page's main chart subtree: the only part of the page that reads the live
 * ring, so a tick re-renders the chart and its notice, not the page around them.
 */
import { RING_SPAN_MS } from "@core/generated/types";
import { type ReactNode, useContext, useEffect } from "react";
import { useHostLive } from "@/data/live";
import {
  type ModuleSeries,
  type SeriesView,
  useSeriesView,
} from "@/data/module-series";
import { HistoryNotice } from "@/module/history-notice";
import { ModuleFrameChartReporter } from "@/module/module-frame";

export type { HistoryNoticeError, SeriesView } from "@/data/module-series";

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
 * Whether the module page should show the live-versus-history note: active when
 * history is the chart's source over a desktop history range (> 1 h or fixed),
 * under compact demand (live frames with no raw rows), or once history loaded.
 */
function shouldShowHistoryNote(
  series: ModuleSeries,
  source: SeriesView["source"],
  hasLiveFrame: boolean
): boolean {
  if (source !== "history") return false;
  const windowMs = series.range.toMs - series.range.fromMs;
  const desktopHistoryRange = !series.range.rolling || windowMs > RING_SPAN_MS;
  return desktopHistoryRange || hasLiveFrame || series.isSuccess;
}

/**
 * Picks the chart's points from `series` (`useSeriesView`), draws them with `render`,
 * reports source and event-truncation state to `ModuleFrame`, and shows the history
 * notice below it only while history is the chart's source.
 *
 * @param hostName - The host's display name for the notice's wording.
 * @throws {RangeError} When `series.range` is empty or reversed.
 */
export function SeriesChart({
  series,
  hostName,
  render,
}: {
  series: ModuleSeries;
  hostName?: string | undefined;
  render: (view: SeriesView) => ReactNode;
}) {
  const view = useSeriesView(series);
  const hasLiveFrame = useHostLive(
    series.host,
    (state) => state.lastFrame !== null
  );
  const reportChartState = useContext(ModuleFrameChartReporter);
  const showHistoryNote = shouldShowHistoryNote(
    series,
    view.source,
    hasLiveFrame
  );
  const eventsTruncated = hasTruncatedEvents(series.data);
  useEffect(() => {
    reportChartState?.({
      source: view.source,
      showHistoryNote,
      eventsTruncated,
    });
  }, [reportChartState, view.source, showHistoryNote, eventsTruncated]);
  useEffect(
    () => () => {
      reportChartState?.(null);
    },
    [reportChartState]
  );
  return (
    <>
      {render(view)}
      {view.source === "history" && (
        <HistoryNotice
          query={series}
          hostName={hostName}
          hasSamples={hasSamples(view.grid)}
        />
      )}
    </>
  );
}
