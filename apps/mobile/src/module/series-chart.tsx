/**
 * A module page's main chart subtree: the only part of the page that reads the live
 * ring, so a tick re-renders the chart and its notice, not the page around them.
 */
import type { ReactNode } from "react";
import {
  type ModuleSeries,
  type SeriesView,
  useSeriesView,
} from "@/data/module-series";
import { HistoryNotice } from "@/module/history-notice";

export type { HistoryNoticeError, SeriesView } from "@/data/module-series";

/** Whether any series in the grid has a measured point. */
function hasSamples(grid: SeriesView["grid"]): boolean {
  return Object.values(grid?.values ?? {}).some((series) =>
    series.some((value) => value !== null)
  );
}

/**
 * Picks the chart's points from `series` (`useSeriesView`), draws them with `render`,
 * and shows the history notice below it only while history is the chart's source: a
 * chart drawn from the ring shows no history loading line or read error.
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
