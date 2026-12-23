/** The host card's CPU plot, time axis and live reading. */
import { clamp01 } from "@core/chart-math";
import { chartRange, chartRangeLabel } from "@core/chart-range";
import { cssPercent, formatPercent, MISSING } from "@core/format";
import type { ChartWindow } from "@core/generated/types";
import { liveWindowTicks, windowWords } from "@core/live-window";
import { floorTo } from "@core/time-grid";
import { memo, useEffect, useId, useMemo, useState } from "react";
import { useHost } from "~/stores/host-store";
import { held } from "~/stores/live-selectors";
import { GapBands, type GapSpan } from "~/widgets/gap-band";
import { GapEdgeDot } from "~/widgets/gap-edge-dot";
import { Swatch } from "~/widgets/legend";
import { accentVars } from "~/widgets/lib/accent";
import { historyTicks } from "~/widgets/lib/chart-labels";
import { StreamArea } from "~/widgets/stream-area";
import { WindowTicks } from "~/widgets/window-ticks";

const PLOT_HEIGHT = 72;

function axis(window: ChartWindow) {
  const { windowMs, endMs } = chartRange(window);
  const label = chartRangeLabel(window);
  if (endMs !== null) {
    return {
      span: `${label} range`,
      ticks: historyTicks(endMs - windowMs, endMs, false, 3),
      windowMs,
    };
  }
  return {
    span: `last ${windowWords(windowMs)}`,
    ticks: liveWindowTicks(windowMs),
    windowMs,
  };
}

/** Show CPU history over the dashboard range beside the current figure. */
export const HostMetricLane = memo(function HostMetricLane({
  local = false,
  window,
  toMs,
  value,
  values,
  endMs,
  intervalMs,
  yMax,
  gaps,
  loading = false,
}: {
  local?: boolean;
  window: ChartWindow;
  /** Exclusive end of the requested history range. */
  toMs: number;
  value: string;
  values: (number | null)[];
  /** Timestamp of the last bucket on the returned grid. */
  endMs: number;
  intervalMs: number;
  yMax: number;
  gaps: readonly GapSpan[];
  /** No answer yet for this range. */
  loading?: boolean;
}) {
  const readingId = useId();
  const { span, ticks, windowMs } = useMemo(() => axis(window), [window]);
  const label = `CPU, ${span}`;
  // Store buckets can end short of the range. Place gaps against the requested bounds.
  const pending = useMemo(() => gaps.filter((gap) => gap.pending), [gaps]);
  const overlay = useMemo(
    () => (
      <>
        <GapBands
          gaps={gaps.filter((gap) => !gap.pending)}
          rangeFromMs={toMs - windowMs}
          rangeToMs={toMs}
        />
        <div data-wipe-late className="pointer-events-none absolute inset-0">
          <BoundaryDots
            values={values}
            yMax={yMax}
            loading={pending.length > 0}
          />
        </div>
      </>
    ),
    [gaps, pending, toMs, windowMs, values, yMax]
  );
  return (
    <div className="flex min-w-0 flex-col gap-1.5" style={accentVars("cpu")}>
      <div className="flex items-baseline justify-between gap-2">
        <span className="flex items-center gap-1.5 font-normal text-label text-muted-foreground">
          <Swatch step={1} size={8} />
          CPU
        </span>
        {local ? (
          <LocalCpuFigure id={readingId} label={label} />
        ) : (
          <MetricFigure id={readingId} label={label} value={value} />
        )}
      </div>
      <StreamArea
        loading={loading}
        gaps={pending}
        series={[{ key: "CPU", values, step: 1 }]}
        tEndMs={endMs}
        intervalMs={intervalMs}
        yMax={yMax}
        accent="cpu"
        height={PLOT_HEIGHT}
        gridlines={[yMax / 2]}
        ariaLabelledBy={readingId}
        overlay={overlay}
      />
      <WindowTicks ticks={ticks} />
    </div>
  );
});

function LocalCpuFigure({ id, label }: { id: string; label: string }) {
  const cpu = useHost((state) =>
    state.stale ? null : held(state, "cpu.total")
  );
  return <MetricFigure id={id} label={label} value={formatPercent(cpu)} />;
}

/** Keep the accessible current figure steady within each ten-second bucket. */
function MetricFigure({
  id,
  label,
  value,
}: {
  id: string;
  label: string;
  value: string;
}) {
  const [reading, setReading] = useState<{
    bucket: number | null;
    value: string;
  }>({ bucket: null, value });
  useEffect(() => {
    const now = Date.now();
    const bucket = floorTo(now, 10000);
    if (reading.bucket !== bucket) {
      setReading({ bucket, value });
      return;
    }
    if (reading.value === value) return;
    // Flush the last pending value even when an outage stops further ticks.
    const timer = setTimeout(
      () => setReading({ bucket: floorTo(Date.now(), 10000), value }),
      bucket + 10000 - now
    );
    return () => clearTimeout(timer);
  }, [value, reading]);
  return (
    <>
      <span className="figures-display text-figure">{value}</span>
      <span
        id={id}
        hidden
      >{`${label}, ${reading.value === MISSING ? "no live reading" : `now ${reading.value}`}.`}</span>
    </>
  );
}

/** StreamArea marks internal gaps and singleton runs; its overlay supplies outer edges. */
function BoundaryDots({
  values,
  yMax,
  loading,
}: {
  values: (number | null)[];
  yMax: number;
  /** Older values are on their way, so the first one borders no gap. */
  loading: boolean;
}) {
  const first = values.findIndex((value) => value !== null);
  let last = values.length - 1;
  while (last >= 0 && values[last] == null) last--;
  const indices: number[] = [];
  if (!loading && first > 0 && values[first + 1] != null) indices.push(first);
  if (last >= 0 && last < values.length - 1 && values[last - 1] != null)
    indices.push(last);
  return indices.map((index) => {
    const value = values[index];
    if (value == null) return null;
    const top =
      1 + (1 - clamp01(value / (yMax > 0 ? yMax : 1))) * (PLOT_HEIGHT - 2);
    return (
      <GapEdgeDot
        key={index}
        left={cssPercent(index / (values.length - 1))}
        top={top}
        color="var(--a-ink)"
      />
    );
  });
}
