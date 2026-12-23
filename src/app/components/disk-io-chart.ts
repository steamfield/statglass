import type { TimeRange } from "@core/brush";
import { formatRate } from "@core/format";
import type { DiskIoPage } from "@core/generated/types";
import { gapBands } from "@core/history-state";
import { spanWords } from "@core/live-window";
import { DAY_MS, floorTo } from "@core/time-grid";
import { useMemo } from "react";
import { useHostRecord } from "~/hooks/use-host-record";
import type { MirrorChartProps } from "./charts/mirror-chart";

const PENDING_BUCKETS = 60;

/** Stands in for the range until it is known: a live one waits for the host's first row to say when "now" is. */
export function provisionalRange(
  windowMs: number,
  fixedEndMs: number | null
): TimeRange {
  const toMs = fixedEndMs ?? Date.now();
  return { fromMs: toMs - windowMs, toMs };
}

/** An empty page over `range`, so the plots stand in place while the first answer is on its way. */
export function pendingDiskIoPage({ fromMs, toMs }: TimeRange): DiskIoPage {
  return {
    from_ms: fromMs,
    to_ms: toMs,
    tier: "s10",
    bucket_ms: Math.max(1, Math.ceil((toMs - fromMs) / PENDING_BUCKETS)),
    points: [],
    gaps: [],
    read_bytes: null,
    write_bytes: null,
    read_covered_ms: 0,
    write_covered_ms: 0,
  };
}

/**
 * Read/write chart props from backend Disk I/O buckets, right-aligned to the
 * requested range with explicit gaps. A null fixed end follows live time;
 * callers own the query resolution and interaction/geometry overrides.
 */
export function useDiskIoReadWriteChart(
  page: DiskIoPage,
  range: TimeRange,
  fixedEndMs: number | null
) {
  // An empty page has no buckets to line up with: its axis is the range asked for.
  const first =
    page.points.length === 0
      ? range.fromMs
      : floorTo(range.fromMs, page.bucket_ms);
  const count = Math.max(1, Math.ceil((range.toMs - first) / page.bucket_ms));
  const windowMs = range.toMs - range.fromMs;
  const dates = windowMs >= DAY_MS;
  const points = useMemo(() => {
    const byTime = new Map(page.points.map((p) => [p.t, p]));
    return Array.from(
      { length: count },
      (_, i) => byTime.get(first + i * page.bucket_ms) ?? null
    );
  }, [page.points, page.bucket_ms, count, first]);
  const agent = useHostRecord()?.info.os === "linux";
  const gaps = useMemo(
    () => gapBands(page.gaps, first, range.toMs, { module: "disk", agent }),
    [page.gaps, first, range.toMs, agent]
  );
  const chart: MirrorChartProps = {
    up: points.map((p) => p?.read_bps ?? null),
    down: points.map((p) => p?.write_bps ?? null),
    firstMs: first,
    bucketMs: page.bucket_ms,
    windowMs,
    fixedEndMs,
    subject: "Disk I/O",
    upLabel: "Read",
    downLabel: "Write",
    span: spanWords(windowMs, fixedEndMs),
    format: formatRate,
    minCeiling: 1e6,
    accent: "disk",
    upHeight: 48,
    downHeight: 48,
    gaps,
    brush: false,
    dateLabels: dates,
  };
  return { points, first, count, windowMs, dates, gaps, chart };
}
