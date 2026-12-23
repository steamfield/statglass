/**
 * What a host row draws, shared by the row's data hook (`useHostSparkline`) and the row.
 * The row matches the Mac's host card body: a CPU lane, a memory meter row and the
 * card's readings (`@core/host-readings`); memory and the readings come from vitals.
 */
import type { HostVitals } from "@core/generated/types";
import type { StreamAreaData } from "@core/widget-models/stream-area";
import type { UpdateReceipt } from "@/data/last-update";

/** The CPU lane's plot height, the Mac card's lane height. */
export const ROW_CPU_HEIGHT = 72;

/** The latest compact summary's readings, as the row's headline values. */
export type RowLatest = Pick<
  HostVitals,
  "cpu_pct" | "memory_pct" | "net_rx_bps" | "net_tx_bps"
>;

/** A row's history chart and the state of the reads behind it. */
export interface RowCharts {
  /** The CPU lane: a loading plot while the first reply is on its way, otherwise always a plot (empty with no samples). */
  cpu: StreamAreaData;
  /** The three window labels under the plot, oldest first, as on the Mac card. */
  cpuTicks: readonly string[];
  /** The latest summary's readings; undefined until one arrives. Memory is null while the host's capacity is unknown. */
  latest: RowLatest | undefined;
  /** The row's history read is out; a row not yet asked for isn't pending. */
  pending: boolean;
  /** Visible, unlocked and expecting readings or a reconnect. */
  monitoring: boolean;
  /** Host time of the last summary, kept while the host reconnects. */
  lastFrameTs: number | null;
  /** Connected again, but the displayed compact frame predates the dial. */
  awaitingFrame: boolean;
  /** Bound display-only fallbacks even if another stream is still healthy. */
  graceMs: number;
  /** Three missed summaries or three failed reconnect attempts. */
  stale: boolean;
  retained: UpdateReceipt | null;
  idle: boolean;
  /** The host reports its sampler paused. */
  paused: boolean;
  /** The history read failed (an old host without history is not an error); null otherwise. */
  error: unknown;
  /** The summary subscription failed after its retries; null otherwise. */
  summaryError: unknown;
}
