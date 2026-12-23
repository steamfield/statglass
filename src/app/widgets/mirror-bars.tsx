import { cssPercent } from "@core/format";
import {
  type MirrorBarsData,
  mirrorBarsModel,
} from "@core/widget-models/mirror-bars";
import { useWipe } from "~/lib/motion/wipe";
import { cn } from "~/lib/utils";
import { CAPTION_MIN_HEIGHT, ChartPending, WipeEdge } from "./chart-pending";
import { accentVars, rampColor } from "./lib/accent";
import styles from "./lib/scroll-layer.module.css";
import { useTickScroll } from "./lib/use-tick-scroll";

/** Props of the mirrored bars: the shared data contract. */
export type MirrorBarsProps = MirrorBarsData & {
  /** Share of the plot, from its left edge, whose history is still on its way. */
  pendingFrac?: number;
  /** Any part of the plot is still on its way, not only the leading one. */
  busy?: boolean;
};

/**
 * Mirrored bars: up above a 1 px axis in the accent at ramp
 * step 2, down below in step 1. A missing sample leaves an empty slot, never a
 * zero-height bar that reads as "idle". Direction is in the aria-label and in
 * the surrounding stat labels (↑ UPLOAD, ↓ DOWNLOAD), never color alone.
 */
export function MirrorBars(data: MirrorBarsProps) {
  const {
    intervalMs,
    tEndMs,
    accent,
    upHeight = 18,
    downHeight = 30,
    loading,
    pendingFrac = 0,
    busy = false,
  } = data;
  const pending = loading ? 1 : pendingFrac;
  const axis = `${upHeight + 1}px`;
  const { slots: n, up, down, ariaLabel } = mirrorBarsModel(data);
  const plotRef = useWipe<HTMLDivElement>(pending, {
    endMs: tEndMs ?? 0,
    spanMs: n * intervalMs,
    stepMs: intervalMs,
    loading,
  });
  const shift = cssPercent(1 / n);
  const upRef = useTickScroll<HTMLDivElement>(tEndMs, intervalMs, shift);
  const downRef = useTickScroll<HTMLDivElement>(tEndMs, intervalMs, shift);
  const slots = Array.from({ length: n }, (_, i) => i);
  // Slot keys are positions in the window, not data identity: the window
  // scrolls by a transform, so the same slot index is reused each tick.
  return (
    <div
      ref={plotRef}
      role="img"
      aria-busy={pending > 0 || busy || undefined}
      aria-label={ariaLabel}
      className="relative overflow-hidden"
      style={accentVars(accent)}
    >
      {/* The axis is frame, not data: it stays put while the bars arrive. */}
      <div
        className="absolute inset-x-0 h-px bg-axis"
        style={{ top: upHeight }}
      />
      <div data-wipe className="overflow-hidden">
        <div data-bars className="flex flex-col gap-px">
          <div
            ref={upRef}
            className={cn("flex items-end gap-0.5", styles.layer)}
            style={{ height: upHeight }}
          >
            {slots.map((i) => (
              <span
                key={i}
                data-gap={(!loading && up[i] == null) || undefined}
                className="flex-1 rounded-t-hair"
                style={{
                  height: up[i] ?? 0,
                  background: rampColor(2),
                }}
              />
            ))}
          </div>
          <div
            ref={downRef}
            className={cn("flex items-start gap-0.5", styles.layer)}
            style={{ height: downHeight }}
          >
            {slots.map((i) => (
              <span
                key={i}
                data-gap={(!loading && down[i] == null) || undefined}
                className="flex-1 rounded-b-hair bg-(--a)"
                style={{ height: down[i] ?? 0 }}
              />
            ))}
          </div>
        </div>
      </div>
      <WipeEdge axis={axis} />
      {pending > 0 && (
        <ChartPending
          widthFrac={pending}
          axis={axis}
          caption={upHeight + downHeight >= CAPTION_MIN_HEIGHT}
        />
      )}
    </div>
  );
}
