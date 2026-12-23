import { cssPercent } from "@core/format";
import type { CSSProperties } from "react";
import { cn } from "~/lib/utils";
import styles from "./chart-pending.module.css";

/** Narrower than this share of the plot, the words would touch the data. */
const CAPTION_MIN_FRAC = 0.3;

/** A plot lower than this, px, has no room for the words. */
export const CAPTION_MIN_HEIGHT = 60;

/** How far down the plot its zero line is: the light is strongest there. */
const axisVar = (axis: string) => ({ "--axis": axis }) as CSSProperties;

/** The part of a plot whose history is on its way. */
export function ChartPending({
  leftFrac = 0,
  widthFrac = 1,
  axis = "100%",
  caption = true,
}: {
  leftFrac?: number;
  widthFrac?: number;
  axis?: string;
  /** Say so in words when it takes a while; off for a plot too low to hold them. */
  caption?: boolean;
}) {
  return (
    <div
      data-chart-loading
      aria-hidden="true"
      className="pointer-events-none absolute inset-y-0 overflow-hidden"
      style={{
        ...axisVar(axis),
        left: cssPercent(leftFrac, 2),
        width: cssPercent(widthFrac, 2),
      }}
    >
      <span className={styles.sweep} />
      {caption && widthFrac >= CAPTION_MIN_FRAC && (
        <span className="absolute inset-0 flex items-center justify-center text-caption text-fg-faint">
          <span
            className={cn("rounded-control bg-card px-1.5", styles.caption)}
          >
            Loading history
          </span>
        </span>
      )}
    </div>
  );
}

/** Follows the edge of data as it is uncovered; `useWipe` shows it only while that runs. */
export function WipeEdge({ axis = "100%" }: { axis?: string }) {
  return (
    <div
      data-wipe-edge
      aria-hidden="true"
      className="pointer-events-none invisible absolute inset-0"
      style={axisVar(axis)}
    >
      <div className={styles.edge} />
    </div>
  );
}
