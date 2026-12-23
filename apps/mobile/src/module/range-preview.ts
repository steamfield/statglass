/** Keep one committed plot while a different range loads, outside the history cache. */
import type { Gap, HostId, SeriesSelector } from "@core/generated/types";
import { historyGrid } from "@core/history-grid";
import { windowLabel } from "@core/live-window";
import { createContext, useLayoutEffect, useMemo, useRef } from "react";
import { useWindowDimensions } from "react-native";
import type { HistoryRange, ModuleRead, useHostHistory } from "@/data/history";
import { useHostLive } from "@/data/live";
import { usePhoneTransport } from "@/data/transport-context";
import { useWipe } from "@/widgets/lib/wipe";

/** Retained plot metadata. The requested range still owns events and statistics. */
export const PreviewPlot = createContext<{
  gaps: readonly Gap[];
  nowMs: number;
} | null>(null);

/** Keep the old plot readable until the requested window arrives. */
export function useRangeWipe(loading: boolean, preview: boolean) {
  return useWipe(loading || preview ? 1 : 0, preview);
}

/** Only a committed, drawable range in the same visible session may stand in for a pending one. */
export function useRangePreview<T>({
  host,
  selection,
  span,
  enabled,
  pending,
  frame,
  measuredWidth,
}: {
  host: HostId;
  selection: ModuleRead | readonly SeriesSelector[];
  span: number;
  measuredWidth: number;
  enabled: boolean;
  pending: boolean;
  frame: T | null;
}) {
  const transport = usePhoneTransport();
  const { width, height, fontScale } = useWindowDimensions();
  const stream = useHostLive(host, (s) => s.stream);
  const timeline = useHostLive(host, (s) => s.timeline);
  const stale = useHostLive(host, (s) => s.stale);
  const active = enabled && !stale;
  // A new scope invalidates the committed plot before the next paint.
  const scope = useMemo(
    () => ({
      host,
      selection,
      transport,
      stream,
      timeline,
      width,
      height,
      fontScale,
      measuredWidth,
    }),
    [
      host,
      selection,
      transport,
      stream,
      timeline,
      width,
      height,
      fontScale,
      measuredWidth,
    ]
  );
  const previous = useRef<{
    scope: typeof scope;
    span: number;
    frame: T;
  } | null>(null);
  const saved = previous.current;
  const preview =
    active && pending && saved?.scope === scope && saved.span !== span
      ? saved
      : null;
  useLayoutEffect(() => {
    if (!preview)
      previous.current =
        active && !pending && frame !== null ? { scope, span, frame } : null;
  });
  return preview
    ? {
        frame: preview.frame,
        label: `Showing ${windowLabel(preview.span)} · loading ${windowLabel(span)}`,
      }
    : null;
}

/** Historical plots that do not use the module ring, such as cores or sensor rows. */
export function useHistoryPlot(
  host: HostId,
  selection: readonly SeriesSelector[],
  range: HistoryRange,
  measuredWidth: number,
  query: ReturnType<typeof useHostHistory>,
  keys: readonly string[],
  breakAtGaps = false
) {
  const data = query.data;
  const target = useMemo(() => {
    if (!data) return null;
    const { page, range } = data;
    const grid = historyGrid(page, keys, range.fromMs, range.toMs, breakAtGaps);
    return { range, grid, gaps: page.gaps };
  }, [data, keys, breakAtGaps]);
  const drawable = useMemo(
    () =>
      Object.values(target?.grid?.values ?? {}).some((row) =>
        row.some((value) => value !== null)
      ),
    [target]
  );
  const preview = useRangePreview({
    host,
    selection,
    span: range.toMs - range.fromMs,
    measuredWidth,
    enabled: query.isEnabled,
    pending: query.isPending,
    frame:
      drawable && target
        ? { ...target, nowMs: Math.max(range.toMs, target.range.toMs) }
        : null,
  });
  const plot = preview?.frame ?? target;
  return {
    preview,
    grid: plot?.grid ?? null,
    gaps: plot?.gaps,
    displayedRange: plot?.range ?? range,
    loading: query.isPending && !preview,
    nowMs: preview?.frame.nowMs ?? Math.max(range.toMs, plot?.range.toMs ?? 0),
  };
}
