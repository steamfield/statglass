/** Scrub gesture state, pinned-frame holding, and pure readout/marker helpers for module charts. */
import { nearestTime } from "@core/chart-math";
import { resolutionLabel } from "@core/format";
import { type GapBandSpec, gapExplanation } from "@core/history-state";
import * as Haptics from "expo-haptics";
import { useMemo, useState } from "react";
import {
  useCompetingGestures,
  useLongPressGesture,
  usePanGesture,
} from "react-native-gesture-handler";
import type { HistoryRange } from "@/data/history";

/** Track the scrubbed or pinned time on a chart and expose its gestures and VoiceOver actions. */
export function useChartScrub(
  times: readonly number[],
  range: HistoryRange,
  width: number,
  canPin = true
) {
  const [cursor, setCursor] = useState<number | null>(null);
  const [pinned, setPinned] = useState(false);
  const { fromMs, toMs } = range;
  const spanMs = toMs - fromMs;
  // The host can start the first bucket before the window it overlaps.
  const firstSelectableMs = Math.min(fromMs, times[0] ?? fromMs);
  const selection =
    cursor !== null && cursor >= firstSelectableMs && cursor <= toMs
      ? nearestTime(times, cursor)
      : null;
  const slot = selection === null ? -1 : times.indexOf(selection);
  const isPinned = pinned && slot >= 0;
  const clear = () => {
    setPinned(false);
    setCursor(null);
  };
  const pin = (time: number) => {
    if (!canPin) return;
    setCursor(time);
    setPinned(true);
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(
      (error: unknown) => {
        console.warn("Couldn’t play chart pin haptic", error);
      }
    );
  };
  const timeAt = (x: number) =>
    width > 0
      ? nearestTime(
          times,
          fromMs + spanMs * Math.max(0, Math.min(1, x / width))
        )
      : null;
  const scrub = (x: number) => {
    if (!isPinned) {
      setPinned(false);
      setCursor(timeAt(x));
    }
  };
  const pan = usePanGesture({
    testID: "history-pan",
    enabled: times.length > 0,
    activeOffsetX: [-5, 5],
    failOffsetY: [-10, 10],
    disableReanimated: true,
    onActivate: ({ x }) => scrub(x),
    onUpdate: ({ x }) => scrub(x),
    onDeactivate: () => {
      if (!isPinned) setCursor(null);
    },
  });
  const longPress = useLongPressGesture({
    testID: "history-pin",
    enabled: canPin && times.length > 0,
    disableReanimated: true,
    onActivate: ({ x }) => {
      const time = timeAt(x);
      if (time !== null) pin(time);
    },
  });
  const gesture = useCompetingGestures(pan, longPress);
  const togglePin = () => {
    if (isPinned) clear();
    else {
      const time = selection ?? times.at(-1);
      if (time !== undefined) pin(time);
    }
  };
  const handleAction = (name: string) => {
    if (name === "activate") return togglePin();
    if (name !== "increment" && name !== "decrement") return;
    const forward = name === "increment";
    const target =
      slot < 0
        ? forward
          ? 0
          : times.length - 1
        : Math.max(0, Math.min(times.length - 1, slot + (forward ? 1 : -1)));
    setCursor(times[target] ?? null);
  };
  return {
    gesture,
    selection,
    hasCursor: cursor !== null,
    slot,
    isPinned,
    clear,
    togglePin,
    handleAction,
    x: selection === null ? 0 : (width * (selection - fromMs)) / spanMs,
  };
}

/** The inputs a chart draws from; the pin freezes all of them together. */
export interface PinnableFrame {
  series: readonly { values: readonly unknown[] }[];
  range: HistoryRange;
  grid?: { endMs: number; bucketMs: number } | null | undefined;
}

/**
 * Whether the window changed length or switched between rolling and fixed.
 * A fresh `{ fromMs, toMs }` of the same length is not a change: the range
 * hook produces one every minute and on refetch.
 */
export function windowChanged(before: HistoryRange, after: HistoryRange) {
  return (
    before.rolling !== after.rolling ||
    before.toMs - before.fromMs !== after.toMs - after.fromMs
  );
}

/** Place the series on the shared grid: bucket count, spacing and edges, in host time. */
export function chartTimeGrid({ series, range, grid }: PinnableFrame) {
  const count = Math.max(0, ...series.map(({ values }) => values.length));
  const endMs = grid?.endMs ?? range.toMs;
  const interval =
    grid?.bucketMs ?? (range.toMs - range.fromMs) / Math.max(1, count - 1);
  const firstMs = endMs - Math.max(0, count - 1) * interval;
  return { count, endMs, interval, firstMs };
}

/** How a chart lays its buckets out, which decides where each one is hit. */
export interface PinnedFrameOptions {
  /**
   * Bars: each bucket is hit at its center, so the whole bar is one target.
   * Points (the default) are hit at the bucket's start.
   */
  barCenters?: boolean;
  disabled?: boolean;
  canPin?: boolean;
}

/**
 * The scrub domain for a chart's bucket times. Bar centers can sit past the
 * window's right edge; the domain and its width then grow by the same ratio.
 */
function scrubDomain(
  times: readonly number[],
  range: HistoryRange,
  width: number
) {
  const toMs = Math.max(range.toMs, times.at(-1) ?? range.toMs);
  const span = range.toMs - range.fromMs;
  return {
    range: { ...range, toMs },
    width: span > 0 ? (width * (toMs - range.fromMs)) / span : width,
  };
}

/**
 * Scrub the chart and, while a reading is pinned, hold the frame it was pinned on.
 * Newer frames are held back until the pin clears. A change of window length
 * or of `rolling` clears the pin and draws the new frame.
 * @returns The frame to draw, its bucket grid and times, and the scrub state.
 */
export function usePinnedFrame<Frame extends PinnableFrame>(
  live: Frame,
  width: number,
  {
    barCenters = false,
    disabled = false,
    canPin = true,
  }: PinnedFrameOptions = {}
) {
  const [frozen, setFrozen] = useState<Frame | null>(null);
  const windowSwitched =
    frozen !== null && (disabled || windowChanged(frozen.range, live.range));
  const frame = frozen !== null && !windowSwitched ? frozen : live;
  const timeGrid = chartTimeGrid(frame);
  const { count, firstMs, interval } = timeGrid;
  const offset = barCenters ? 0.5 : 0;
  const times = useMemo(
    () =>
      Array.from(
        { length: count },
        (_, i) => firstMs + (i + offset) * interval
      ),
    [count, firstMs, interval, offset]
  );
  const domain = barCenters
    ? scrubDomain(times, frame.range, width)
    : { range: frame.range, width };
  const scrub = useChartScrub(
    disabled ? [] : times,
    domain.range,
    domain.width,
    canPin || frozen !== null
  );
  // React re-renders at once when a component sets its own state while rendering.
  const frameToHold =
    scrub.isPinned && !windowSwitched ? (frozen ?? live) : null;
  if (windowSwitched || (disabled && scrub.hasCursor)) scrub.clear();
  if (frameToHold !== frozen) setFrozen(frameToHold);
  return { frame, timeGrid, times, scrub };
}

/** A hollow point marker placed on a line series at the scrubbed bucket. */
export interface ScrubMarker {
  key: string;
  step: 1 | 2 | 3 | 4;
  /** Distance from the top edge of the plot, in points. */
  top: number;
}

/**
 * Formats the grid's bucket width for a scrub readout ("1 s avg", "15 s avg").
 * Returns null when the grid has no positive finite `bucketMs` or no buckets,
 * so width text is never guessed from the requested range.
 */
export function scrubResolution(
  grid: { bucketMs: number } | null | undefined,
  count: number
): string | null {
  if (!grid || count < 1) return null;
  const { bucketMs } = grid;
  if (!Number.isFinite(bucketMs) || bucketMs <= 0) return null;
  return resolutionLabel(bucketMs);
}

/**
 * Explains a scrubbed bucket where every series is missing.
 * Uses the overlapping gap band's explanation when a gap covers the bucket,
 * and falls back to "No samples" otherwise.
 *
 * @param bucketStartMs - Start of the scrubbed bucket, in host time.
 * @param bucketMs - Bucket width in milliseconds (0 when unknown).
 */
export function scrubGapNote(
  gaps: readonly GapBandSpec[],
  bucketStartMs: number,
  bucketMs: number
): string {
  const overlapping =
    bucketMs > 0
      ? gaps.find(
          (band) =>
            band.fromMs < bucketStartMs + bucketMs && band.toMs > bucketStartMs
        )
      : gaps.find(
          (band) => band.fromMs <= bucketStartMs && band.toMs > bucketStartMs
        );
  return gapExplanation(overlapping) ?? "No samples";
}

/**
 * Y coordinate of a series value inside a plot, matching `streamAreaModel`.
 *
 * @param ceiling - Plot y ceiling; values are clamped to `[0, ceiling]`.
 * @param height - Plot height in points.
 */
export function scrubMarkerY(
  value: number,
  ceiling: number,
  height: number
): number {
  const domain = ceiling > 0 ? ceiling : 1;
  const frac = Math.max(0, Math.min(1, value / domain));
  return height - 1 - frac * (height - 2);
}

/**
 * Computes placed markers for every series with a measured value at `slot`.
 * Returns an empty list for unscrubbed, empty, or zero-height plots.
 */
export function scrubMarkers(
  series: readonly {
    key: string;
    step: 1 | 2 | 3 | 4;
    values: readonly (number | null)[];
  }[],
  slot: number,
  count: number,
  ceiling: number,
  height: number
): ScrubMarker[] {
  if (slot < 0 || count <= 0 || height <= 0) return [];
  const markers: ScrubMarker[] = [];
  for (const { key, step, values } of series) {
    const value = values[slot - (count - values.length)];
    if (value == null || !Number.isFinite(value)) continue;
    markers.push({ key, step, top: scrubMarkerY(value, ceiling, height) });
  }
  return markers;
}
