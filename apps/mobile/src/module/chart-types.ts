/** Shared shapes for the module chart and its parts. */
import type { CeilingLadder } from "@core/chart-math";
import type { StreamAreaSeries } from "@core/widget-models/stream-area";

export interface ChartSeries extends StreamAreaSeries {
  label: string;
  /** The measured values behind stacked line geometry. */
  readings?: readonly (number | null)[] | undefined;
}

export type Ceiling = number | { min: number; ladder?: CeilingLadder };

/** Shared grid for the series, oldest first. All timestamps use the host clock. */
export type ChartGrid = { endMs: number; bucketMs: number } | null | undefined;

/** One series' figure at the scrubbed slot. */
export interface ChartFigure {
  key: string;
  label: string;
  step: ChartSeries["step"];
  figure: string;
  missing: boolean;
}
