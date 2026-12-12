/**
 * What a host row draws, shared by the row's data hook (`useHostSparkline`) and the row.
 * The row matches the Mac's host card body: a CPU lane, a memory meter row and the
 * card's readings (`@core/host-readings`); memory and the readings come from vitals.
 */
import type { StreamAreaData } from "@core/widget-models/stream-area";

/** The CPU lane's plot height, the Mac card's lane height. */
export const ROW_CPU_HEIGHT = 72;

/** A row's history charts: the CPU lane, a loading plot while the first reply is on its way, null with no samples. */
export interface RowCharts {
  cpu: StreamAreaData | null;
}
