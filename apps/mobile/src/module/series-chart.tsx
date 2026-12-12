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
