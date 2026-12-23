import { cssPercent } from "@core/format";
import { DAY_MS } from "@core/time-grid";
import {
  gapBandsModel,
  isPendingLead,
  type PlacedGapBand,
  pendingLead,
} from "@core/widget-models/gap-band";
import {
  type HeatMatrixRow,
  heatMatrixCellAlpha,
  heatMatrixModel,
  heatScaleLegendModel,
} from "@core/widget-models/heat-matrix";
import { type CSSProperties, memo, type ReactElement, useRef } from "react";
import { useWipe } from "~/lib/motion/wipe";
import { cn } from "~/lib/utils";
import { CAPTION_MIN_HEIGHT, ChartPending, WipeEdge } from "./chart-pending";
import { type GapSpan, PlacedGapBands } from "./gap-band";
import { type Accent, accentVars } from "./lib/accent";
import { historyTicks } from "./lib/chart-labels";
import { WindowTicks } from "./window-ticks";

export type { HeatMatrixRow };

export interface HeatMatrixProps {
  /** History for this window is still arriving: draw the frame and the loading mark, no data. */
  loading?: boolean;
  rows: readonly HeatMatrixRow[];
  /** Values at `min` get the faintest tint, at `max` the strongest. */
  scale: { min: number; max: number };
  /** The right column's current value ("34%", "61°"). */
  formatNow: (v: number) => string;
  /** Label column width in px. */
  labelWidth?: number;
  bucketMs: number;
  windowMs: number;
  live?: boolean;
  /**
   * Start of the newest bucket (ms epoch). Cells are then keyed by bucket,
   * so when a column closes and the window slides, existing cells keep
   * their identity and only the new one renders. Without it cells are
   * keyed by position.
   */
  endMs?: number | null;
  accent: Accent;
  ariaLabel: string;
  /**
   * Labelled gaps drawn as one hatched band over every row.
   * Needs `endMs` to place them.
   */
  gaps?: readonly GapSpan[];
}

interface CellProps {
  v: number | null;
  /** Its bucket's history is on its way: an empty cell is not a gap. */
  pending: boolean;
  min: number;
  max: number;
}

const Cell = memo(function Cell({ v, pending, min, max }: CellProps) {
  const a = heatMatrixCellAlpha(v, min, max);
  return (
    <span
      data-gap={(a === null && !pending) || undefined}
      className={cn(
        "h-2.5 rounded-hair",
        a === null && !pending && "bg-gap-hatch-dense"
      )}
      style={
        a === null
          ? undefined
          : ({
              "--t": cssPercent(a, 0),
              background: "color-mix(in srgb, var(--a) var(--t), transparent)",
            } as CSSProperties)
      }
    />
  );
});

interface ColumnSpan {
  from: number;
  to: number;
}

const within = (spans: readonly ColumnSpan[], i: number) =>
  spans.some((span) => i >= span.from && i < span.to);

const sameSpans = (a: readonly ColumnSpan[], b: readonly ColumnSpan[]) =>
  a.length === b.length &&
  a.every((span, i) => span.from === b[i]?.from && span.to === b[i]?.to);

interface ClosedCellsProps {
  values: readonly (number | null)[];
  /** Key of the first cell; the rest count up from it. */
  firstKey: number;
  /** Buckets from each `from` up to its `to` (positions) are still on their way. */
  pending: readonly ColumnSpan[];
  min: number;
  max: number;
}

const sameCells = (a: ClosedCellsProps, b: ClosedCellsProps) =>
  a.firstKey === b.firstKey &&
  sameSpans(a.pending, b.pending) &&
  a.min === b.min &&
  a.max === b.max &&
  a.values.length === b.values.length &&
  a.values.every((v, i) => v === b.values[i]);

type CellCache = Map<
  number,
  { v: number | null; pending: boolean; el: ReactElement }
>;

/**
 * The closed columns of one row. Only the newest column changes between
 * closes, so this re-renders when a column closes (or the data changes),
 * not on every tick: a row's 1 Hz cost is one cell, not the whole window.
 * Keyed by bucket, a close renders the one new cell; the others reuse last
 * render's element, so React skips them without building an element or
 * comparing props (on a 16-core CPU page that was ~1,000 elements every 10 s).
 */
const ClosedCells = memo(function ClosedCells({
  values,
  firstKey,
  pending,
  min,
  max,
}: ClosedCellsProps) {
  const last = useRef<{ min: number; max: number; cells: CellCache }>({
    min,
    max,
    cells: new Map(),
  });
  // A new scale changes every cell's tint, so nothing cached is reusable.
  const reuse =
    last.current.min === min && last.current.max === max
      ? last.current.cells
      : null;
  const next: CellCache = new Map();
  const cells = values.map((v, i) => {
    // The bucket number (or the position, without `endMs`), not the index.
    const key = firstKey + i;
    const waits = within(pending, i);
    const prev = reuse?.get(key);
    const el =
      prev && prev.v === v && prev.pending === waits ? (
        prev.el
      ) : (
        <Cell key={key} v={v} pending={waits} min={min} max={max} />
      );
    next.set(key, { v, pending: waits, el });
    return el;
  });
  last.current = { min, max, cells: next };
  return cells;
}, sameCells);

/** A row's height with its gap, px. */
const ROW_PX = 12;

/** The columns under each pending band. */
function pendingColumns(
  loading: boolean | undefined,
  bands: readonly PlacedGapBand[],
  { leftMs, bucketMs, cols }: { leftMs: number; bucketMs: number; cols: number }
): ColumnSpan[] {
  if (loading) return [{ from: 0, to: cols }];
  return bands
    .filter((band) => band.pending)
    .map((band) => ({
      from: Math.max(0, Math.floor((band.fromMs - leftMs) / bucketMs)),
      to: Math.min(cols, Math.ceil((band.toMs - leftMs) / bucketMs)),
    }));
}

/** The plain track under the part of a row still to come. */
function PendingTrack({ frac }: { frac: number }) {
  return (
    <span
      data-wipe-cover
      aria-hidden
      className={cn("absolute inset-0 bg-track", frac === 0 && "invisible")}
      style={{ transform: `translateX(${(frac - 1) * 100}%)` }}
    />
  );
}

/**
 * A metric over time per row: one row per series, one cell per bucket,
 * alpha `0.06 + t · 0.89` of the accent where `t` is the value's place on
 * `scale`. A bucket with no samples (before app start, inside a gap) is
 * hatched, never the faintest tint. An 8 px gap separates row groups.
 * Takes a formatter, so unlike `CoreHeatmap` its props are not JSON.
 */
export function HeatMatrix({
  live = true,
  rows,
  scale,
  formatNow,
  labelWidth = 28,
  bucketMs,
  windowMs,
  endMs = null,
  accent,
  ariaLabel,
  gaps,
  loading,
}: HeatMatrixProps) {
  const model = heatMatrixModel({
    rows,
    domain: [scale.min, scale.max],
    format: formatNow,
    timeline: { bucketMs, windowMs, endMs },
    accent,
    ariaLabel,
    loading,
  });
  const { columns: cols, firstKey } = model;
  const right = (endMs ?? 0) + bucketMs;
  const left = right - cols * bucketMs;
  const bands =
    loading || endMs === null ? [] : gapBandsModel(gaps ?? [], left, right);
  const pending = pendingLead(loading, bands);
  const plotRef = useWipe<HTMLDivElement>(pending, {
    endMs: right,
    spanMs: right - left,
    stepMs: bucketMs,
    loading,
  });
  const waiting = pendingColumns(loading, bands, {
    leftMs: left,
    bucketMs,
    cols,
  });
  const ticks = historyTicks(left, right, live, 3);
  // Rows are placed explicitly so the gap band can span the cell column of
  // every row without the auto-placement flowing around it.
  const row = (k: number) => ({ gridRow: k + 1 });
  return (
    <div
      ref={plotRef}
      role="img"
      aria-busy={loading || waiting.length > 0 || undefined}
      aria-label={model.spoken}
      className="grid items-center gap-x-2.5 gap-y-0.5"
      style={{
        ...accentVars(model.accent),
        gridTemplateColumns: `${labelWidth}px minmax(0, 1fr) 40px`,
      }}
    >
      {model.mapRows((r, k) => (
        <div
          key={r.key}
          className={cn("contents", r.startsGroup && "[&>*]:mt-2")}
        >
          <span
            className="figures col-start-1 truncate text-caption text-muted-foreground"
            style={row(k)}
            title={r.title}
          >
            {r.label}
          </span>
          <div
            className="relative col-start-2 overflow-hidden rounded-hair"
            style={row(k)}
          >
            <PendingTrack frac={pending} />
            <div data-wipe className="overflow-hidden">
              <div
                className="grid gap-px"
                style={{
                  gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
                }}
              >
                <ClosedCells
                  values={r.values.slice(0, -1)}
                  firstKey={firstKey}
                  pending={waiting}
                  min={scale.min}
                  max={scale.max}
                />
                <Cell
                  v={r.values[cols - 1] ?? null}
                  pending={within(waiting, cols - 1)}
                  min={scale.min}
                  max={scale.max}
                />
              </div>
            </div>
          </div>
          <span
            className="figures col-start-3 text-right text-label"
            style={row(k)}
          >
            {r.current}
          </span>
        </div>
      ))}
      {rows.length > 0 && (
        <div
          className="pointer-events-none relative col-start-2 self-stretch overflow-x-clip"
          style={{ gridRow: `1 / ${rows.length + 1}` }}
        >
          <PlacedGapBands
            bands={bands.filter((band) => !isPendingLead(band))}
            labelPosition={right - left > DAY_MS ? "none" : "bottom"}
          />
          <WipeEdge />
          {pending > 0 && (
            <ChartPending
              widthFrac={pending}
              caption={rows.length * ROW_PX >= CAPTION_MIN_HEIGHT}
            />
          )}
        </div>
      )}
      <span className="col-start-1" style={row(rows.length)} />
      <WindowTicks
        ticks={ticks}
        className="col-start-2 pt-1.5"
        style={row(rows.length)}
      />
      <span className="col-start-3" style={row(rows.length)} />
    </div>
  );
}

/**
 * The min-to-max swatch legend that sits in a heat matrix card header.
 * `stops` are swatch alphas (0 to 1) on the `heatmapAlpha` ramp.
 */
export function HeatScaleLegend({
  accent = "cpu",
  minLabel,
  maxLabel,
  stops,
}: {
  accent?: Accent;
  minLabel?: string;
  maxLabel?: string;
  stops?: readonly number[];
}) {
  const legend = heatScaleLegendModel({ minLabel, maxLabel, stops });
  return (
    <div
      aria-hidden
      className="flex items-center gap-1"
      style={accentVars(accent)}
    >
      <span className="figures mr-1 text-caption text-muted-foreground">
        {legend.min}
      </span>
      {legend.stops.map((a) => (
        <span
          key={a}
          className="h-2.5 w-3.5 rounded-mark"
          style={{
            background: `color-mix(in srgb, var(--a) ${cssPercent(a, 0)}, transparent)`,
          }}
        />
      ))}
      <span className="figures ml-1 text-caption text-muted-foreground">
        {legend.max}
      </span>
    </div>
  );
}
