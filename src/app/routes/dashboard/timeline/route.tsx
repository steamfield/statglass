import type { TimeRange } from "@core/brush";
import { recordedDate, relativeWindow, windowEnding } from "@core/chart-range";
import { commandError, errorTone } from "@core/command-error";
import type { ModuleCap } from "@core/generated/types";
import { historyUnavailable } from "@core/history-state";
import { failureReason } from "@core/remote-errors";
import { DAY_MS } from "@core/time-grid";
import { ArrowLeft, DownloadIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  HistoricalUsageCard,
  type HistoricalUsageSort,
} from "~/components/historical-usage-card";
import { HistoryNotices } from "~/components/history-notices";
import { HistoryRangeControl } from "~/components/history-range-control";
import { InlineMessage } from "~/components/inline-message";
import { PageHeader } from "~/components/page-header";
import { Button } from "~/components/ui/button";
import { WindowControl } from "~/components/window-control";
import { useEvents } from "~/hooks/use-events";
import { useHistoryHealth } from "~/hooks/use-history-health";
import { useHostRecord } from "~/hooks/use-host-record";
import { useRangeNavigation } from "~/hooks/use-range-navigation";
import { useSeriesStats } from "~/hooks/use-series-stats";
import { useUnits } from "~/hooks/use-units";
import { DashboardBanners, DashboardBody } from "~/lib/dashboard-shell";
import { useHostClock } from "~/lib/host-clock";
import { DockerTimelineLane } from "~/routes/dashboard/containers/_components/docker-timeline-lane";
import { useHost } from "~/stores/host-store";
import { HeatmapCard } from "./_components/heatmap-card";
import { LanesCard } from "./_components/lanes-card";
import { useExportCsv } from "./_hooks/use-export-csv";
import { type TimelineView, useTimelineData } from "./_hooks/use-timeline-data";
import { LANES } from "./_lib/lanes";
import { SUMMARY_METRICS } from "./_lib/summaries";
import { presentationSpan, SPAN_MS } from "./_lib/time";

const available = (cap: ModuleCap | undefined) =>
  cap !== undefined && typeof cap === "object" && "available" in cap;

/**
 * Timeline (plan 4.6): six stacked lanes over the last hour, 24
 * hours, 7 days or 30 days, from history through now (D-092), with
 * gap bands, Sleep and Wake markers and a synced crosshair; Export CSV of
 * what is shown; and the 30-day heatmap, whose cells open their hour here.
 * A heatmap cell older than 7 days opens 6 hours, a span with no preset:
 * the range control shows none selected and Live returns to 24h.
 */
export default function TimelineRoute() {
  const clock = useHostClock();
  const navigation = useRangeNavigation();
  const view: TimelineView = navigation.range ?? {
    windowMs: DAY_MS,
    endMs: null,
  };
  const span = presentationSpan(view.windowMs);
  const live = view.endMs === null;
  const [compare, setCompare] = useState(false);
  const [appSort, setAppSort] = useState<HistoricalUsageSort>({
    by: "cpu",
    dir: "desc",
  });
  useEffect(() => {
    if (live) setCompare(false);
  }, [live]);
  const comparisonAllowed = canCompare(view);
  const comparing = compare && comparisonAllowed;
  const caps = useHost((s) => s.capabilities);
  const units = useUnits();
  const agent = useHostRecord()?.info.os === "linux";

  // Lanes for modules the host has; a module switched off keeps its lane
  // and shows its gap.
  const lanes = useMemo(
    () => LANES.filter((l) => !caps || available(caps.modules[l.module])),
    [caps]
  );
  const [plotPx, setPlotPx] = useState(0);
  const data = useTimelineData(view, lanes, plotPx);
  const summaries = useSeriesStats(
    SUMMARY_METRICS,
    navigation.range ? { fromMs: data.fromMs, toMs: data.toMs } : null
  );
  const previousSummaries = useSeriesStats(
    SUMMARY_METRICS,
    comparing
      ? { fromMs: data.fromMs - (data.toMs - data.fromMs), toMs: data.fromMs }
      : null
  );
  const events = useEvents(view.windowMs, view.endMs);
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const history = useHistoryHealth();
  const queryError = commandError(data.error);
  // An unavailable store shows the banner; any other read error says so.
  const otherError = nonHistoryError(data.error);

  const { exportCsv, exporting } = useExportCsv();
  const topRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  // The heatmap sits below the lanes: bring them into view, and move focus
  // up with them so the keyboard and a screen reader follow.
  const selectRange = (range: TimeRange) =>
    navigation.apply({
      absolute: { from_ms: range.fromMs, to_ms: range.toMs },
    });
  const openHour = (next: {
    span: keyof typeof SPAN_MS;
    endMs: number | null;
  }) => {
    void navigation.apply(windowEnding(next.endMs, SPAN_MS[next.span]));
    topRef.current?.scrollIntoView({ block: "start" });
    headingRef.current?.focus({ preventScroll: true });
  };

  const step = (direction: -1 | 1) => {
    const toMs = data.toMs + direction * view.windowMs;
    if (direction === 1 && toMs >= clock())
      void navigation.apply(relativeWindow(view.windowMs));
    else selectRange({ fromMs: Math.max(0, toMs - view.windowMs), toMs });
  };

  return (
    <div ref={topRef} className="flex flex-col gap-4">
      <PageHeader
        title="Timeline"
        headingRef={headingRef}
        subtitle={
          <>
            {live ? "Live · " : "Recorded · "}
            <span className="figures">
              {recordedDate(data.fromMs)} to {recordedDate(data.toMs)}
            </span>
            {" · "}
            {timezone}
          </>
        }
        actions={
          <>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={!navigation.canBack || navigation.pending}
                onClick={navigation.back}
              >
                <ArrowLeft />
                Back
              </Button>
              <HistoryRangeControl
                picker={
                  <WindowControl
                    onApply={(value) => void navigation.apply(value)}
                  />
                }
                live={live}
                pending={navigation.pending}
                onPrevious={() => step(-1)}
                onNext={() => step(1)}
                onLive={navigation.live}
              />
              <Button
                variant="outline"
                size="sm"
                aria-pressed={comparing}
                disabled={!comparisonAllowed || navigation.pending}
                onClick={() => setCompare((value) => !value)}
              >
                Compare previous interval
              </Button>
            </div>
            <Button
              variant="outline"
              size="sm"
              disabled={exporting || lanes.length === 0}
              onClick={() =>
                void exportCsv({
                  windowMs: view.windowMs,
                  fromMs: data.fromMs,
                  toMs: data.toMs,
                  lanes,
                })
              }
            >
              <DownloadIcon />
              Export CSV
            </Button>
          </>
        }
      />
      <DashboardBanners />
      <DashboardBody>
        <HistoryNotices
          health={history.health}
          error={queryError ?? history.error}
          fromMs={data.fromMs}
        />
        {otherError && (
          <p
            role={errorTone(otherError) === "error" ? "alert" : "status"}
            className="rounded-tile border border-border bg-card px-4 py-3 font-normal text-body text-fg-subtle"
          >
            History could not be read.{" "}
            {failureReason(otherError, "Please try again.")} Live values still
            work.{" "}
            <Button
              variant="ghost"
              size="sm"
              disabled={data.loading}
              onClick={data.retry}
            >
              Retry recorded detail
            </Button>
          </p>
        )}

        <LanesCard
          lanes={data.lanes}
          gaps={data.gaps}
          unsynced={data.unsynced}
          agent={agent}
          copying={data.copying}
          events={events}
          fromMs={data.fromMs}
          toMs={data.toMs}
          bucketMs={data.bucketMs}
          resolution={data.resolution}
          span={span}
          live={live}
          units={units}
          summaries={summaries.data}
          summaryError={summaries.isError}
          previousSummaries={previousSummaries.data}
          comparing={comparing}
          rankBy={appSort.by}
          onRank={(by) => setAppSort({ by, dir: "desc" })}
          onPlotWidth={setPlotPx}
          onSelectRange={selectRange}
          selectionKey={`${view.windowMs}:${view.endMs}`}
          selectionNowMs={clock()}
          retainedFromMs={history.health?.trimmed_before_ms ?? 0}
          loading={data.loading || navigation.pending}
          failed={data.error !== null}
        />

        <TimelineSummaryNotes
          comparing={comparing}
          previous={previousSummaries}
          current={summaries.data}
          fromMs={data.fromMs}
          toMs={data.toMs}
          timezone={timezone}
        />
        <HistoricalUsageCard
          range={
            navigation.range ? { fromMs: data.fromMs, toMs: data.toMs } : null
          }
          by={appSort.by}
          sort={appSort}
          onSortChange={setAppSort}
          compare={comparing}
          rolling={live}
        />
        <DockerTimelineLane from={data.fromMs} to={data.toMs} />
        <HeatmapCard units={units} onOpen={openHour} />
      </DashboardBody>
    </div>
  );
}

function TimelineSummaryNotes({
  comparing,
  previous: previousSummaries,
  current,
  fromMs,
  toMs,
  timezone,
}: {
  comparing: boolean;
  previous: ReturnType<typeof useSeriesStats>;
  current: ReturnType<typeof useSeriesStats>["data"];
  fromMs: number;
  toMs: number;
  timezone: string;
}) {
  return (
    <>
      {" "}
      {comparing && previousSummaries.isError && (
        <InlineMessage tone={errorTone(previousSummaries.error)}>
          Previous summaries could not be read.{" "}
          <Button
            variant="ghost"
            size="sm"
            onClick={() => void previousSummaries.refetch()}
          >
            Retry previous summaries
          </Button>
        </InlineMessage>
      )}
      {current && (current.from_ms !== fromMs || current.to_ms !== toMs) && (
        <p className="text-label text-muted-foreground">
          Summary bucket coverage: {recordedDate(current.from_ms)} to{" "}
          {recordedDate(current.to_ms)} · {timezone}.
        </p>
      )}
      {comparing && previousSummaries.data && (
        <p className="text-label text-muted-foreground">
          Previous summary bucket coverage:{" "}
          {recordedDate(previousSummaries.data.from_ms)} to{" "}
          {recordedDate(previousSummaries.data.to_ms)} · {timezone}.
        </p>
      )}
    </>
  );
}

/** A read failure other than an unavailable store, including a rejected call. */
function nonHistoryError(error: Error | null): Error | null {
  const typed = commandError(error);
  return error && !(typed && historyUnavailable(typed)) ? error : null;
}

function canCompare(view: TimelineView) {
  return view.endMs !== null && view.endMs >= 2 * view.windowMs;
}
