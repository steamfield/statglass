import { type RefObject, useLayoutEffect, useRef } from "react";
import { motionEase, motionMs } from "./tokens";

const at = (frac: number) => `translateX(${frac * 100}%)`;

function animate(
  el: Element,
  frames: Keyframe[],
  timing: KeyframeAnimationOptions
) {
  if (typeof el.animate === "function") el.animate(frames, timing);
}

function uncover(plot: HTMLElement, from: number, to: number) {
  const timing = {
    duration: motionMs("wipe", plot),
    easing: motionEase("tick", plot),
    id: "wipe",
  };
  for (const clip of plot.querySelectorAll("[data-wipe]")) {
    animate(clip, [{ transform: at(from) }, { transform: at(to) }], timing);
    if (clip.firstElementChild)
      animate(
        clip.firstElementChild,
        [{ transform: at(-from) }, { transform: at(-to) }],
        timing
      );
  }
  for (const cover of plot.querySelectorAll("[data-wipe-cover]"))
    animate(
      cover,
      [
        { transform: at(from - 1), visibility: "visible" },
        { transform: at(to - 1), visibility: "visible" },
      ],
      timing
    );
  for (const edge of plot.querySelectorAll("[data-wipe-edge]"))
    animate(
      edge,
      [
        { transform: at(from), opacity: 1, visibility: "visible" },
        { transform: at(to), opacity: 0, visibility: "visible" },
      ],
      timing
    );
}

function fadeIn(plot: HTMLElement, selector: string, delay: number) {
  for (const el of plot.querySelectorAll(selector))
    animate(el, [{ opacity: 0 }, { opacity: 1 }], {
      duration: motionMs("enter", plot),
      delay,
      fill: "backwards",
      id: "wipe-fade",
    });
}

/** Shows the data between `to` and `from`, after `waitedMs` of loading. */
function arrive(plot: HTMLElement, from: number, to: number, waitedMs: number) {
  const duration = motionMs("wipe", plot);
  if (duration === 0) return;
  if (from === 1 && waitedMs < motionMs("fast", plot)) {
    fadeIn(plot, "[data-wipe]", 0);
    return;
  }
  uncover(plot, from, to);
  if (from === 1) fadeIn(plot, "[data-wipe-late]", duration / 2);
}

/** A plot's time axis: its end, its length and the time between two values. */
export interface WipeAxis {
  endMs: number;
  spanMs: number;
  stepMs: number;
  /** No first answer yet, so the axis may still move. */
  loading?: boolean | undefined;
}

/**
 * Ref for a chart's plot box. When the part of the plot still loading shrinks, the new
 * data is uncovered from its right edge toward the past, behind a soft light:
 *
 * - `[data-wipe]` clips the data. It slides one way and its only child the other, so the
 *   data stays still and only `transform` animates.
 * - `[data-wipe-cover]` stands in for data still to come (a heat row's track). It leaves
 *   to the left as the data's edge passes.
 * - `[data-wipe-edge]` is the light, hidden except while the wipe runs.
 * - `[data-wipe-late]` holds marks that explain the data (gaps, annotations). After a
 *   first load they fade in once the data is there.
 *
 * An answer that came before the loading sweep started gets a short fade instead.
 * Nothing stays on the elements afterwards, so nothing can replay.
 *
 * Marks outside the element count when a `data-wipe-root` ancestor holds them.
 *
 * In a chart that scrolls, the part still loading also shrinks as it moves out on the
 * left. No data came with that, so nothing is uncovered.
 *
 * @param pending - Share of the plot still loading, from its left edge.
 * @param axis - The plot's time axis, to tell data that came from data that scrolled.
 */
export function useWipe<T extends HTMLElement>(
  pending: number,
  { endMs, spanMs, stepMs, loading = false }: WipeAxis
): RefObject<T | null> {
  const ref = useRef<T>(null);
  const previous = useRef<{
    pending: number;
    edgeMs: number;
    sinceMs: number;
  } | null>(null);
  // When the data drawn now starts. Whatever ends the first load is new data.
  const edgeMs = loading
    ? Number.POSITIVE_INFINITY
    : endMs - (1 - pending) * spanMs;
  useLayoutEffect(() => {
    const last = previous.current;
    if (last?.pending === pending) {
      last.edgeMs = edgeMs;
      return;
    }
    const now = performance.now();
    const sinceMs = last && last.pending > 0 ? last.sinceMs : now;
    previous.current = { pending, edgeMs, sinceMs };
    const plot =
      ref.current?.closest<HTMLElement>("[data-wipe-root]") ?? ref.current;
    if (!plot || !last || pending >= last.pending) return;
    if (last.edgeMs - edgeMs > stepMs / 2)
      arrive(plot, last.pending, pending, now - sinceMs);
  }, [pending, edgeMs, stepMs]);
  return ref;
}
