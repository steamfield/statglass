/**
 * History states shared by every history chart (plan 4.17): gap
 * bands and their labels by reason (the Timeline and module charts both use
 * these), the "collecting" threshold for a range that is
 * mostly empty, the banner text when the store is unavailable, and the
 * low-disk and size-limit notices (D-057, D-059).
 */

import { formatClock, formatDuration, monthName } from "@core/format";
import type {
  CommandError,
  Gap,
  HistoryHealth,
  Module,
  UnsyncedSpan,
} from "@core/generated/types";
import { sizeLimitLabel } from "@core/history-projection";
import { commandError } from "./command-error";
import { MINUTE_MS } from "./time-grid";

/**
 * How often the store's writer commits (`statglass_store::DEFAULT_COMMIT_INTERVAL`,
 * D-070), generated from Rust. Stored processes and heatmap hours newer than
 * this may not be readable yet; `query_history` answers through now (D-092).
 */
export { HISTORY_COMMIT_MS } from "@core/generated/types";

const MODULE_LABEL: Partial<Record<Module, string>> = {
  cpu: "CPU",
  gpu: "GPU",
  memory: "Memory",
  power: "Power",
  sensors: "Sensor",
  network: "Network",
  disk: "Disk",
  battery: "Battery",
};

/**
 * How a closed sleep gap names its span: `clock` gives both times, where
 * they fit (1h: "Asleep 11:02–11:31 · not interpolated");
 * `duration` gives the length, for wide ranges (24h: "Asleep
 * 5h 15m · no samples").
 */
export type GapLabelStyle = "clock" | "duration";

/**
 * The band label for one gap (plan 4.17): "Asleep 11:02–11:31 · not
 * interpolated", "StatGlass wasn’t running", "Paused", "CPU sampling off". An open
 * sleep gap (asleep now) has no end, so it says when it started. A reason
 * this build does not know (`unknown`, or one a newer engine added) is still
 * a gap and gets the generic label. `agent` is set for a Linux host, where
 * the headless agent records instead of the app.
 */
export function gapLabel(
  gap: Gap,
  style: GapLabelStyle = "clock",
  agent = false
): string {
  // A string switch: the engine may send reasons newer than these bindings.
  const reason: string = gap.reason;
  switch (reason) {
    case "sleep":
      if (gap.end_ms === null)
        return `Asleep since ${formatClock(gap.start_ms)}`;
      return style === "clock"
        ? `Asleep ${formatClock(gap.start_ms)}–${formatClock(gap.end_ms)} · not interpolated`
        : `Asleep ${formatDuration(gap.end_ms - gap.start_ms)} · no samples`;
    case "app_not_running":
      return agent ? "Agent wasn’t running" : "StatGlass wasn’t running";
    case "paused":
      return "Recording paused here";
    case "module_disabled": {
      const name = gap.module ? MODULE_LABEL[gap.module] : undefined;
      return `${name ?? "Module"} sampling off`;
    }
    case "clock_changed":
      return "Clock changed";
    case "write_failed":
      return "History write failed";
    case "stalled":
      return "Too busy to sample";
    case "truncated":
      return "History pruned";
    case "source_offline":
      return "Host offline";
    default:
      return "No samples";
  }
}

/**
 * One gap per span. Each chart or lane queries its own history page, so the
 * same whole-host gap can come back once per page; two gaps with the same
 * reason and module that overlap are one gap, kept with the later end (an
 * open gap wins).
 */
export function dedupeGaps(gaps: readonly Gap[]): Gap[] {
  const out: Gap[] = [];
  const sorted = [...gaps].sort((a, b) => a.start_ms - b.start_ms);
  for (const g of sorted) {
    const same = out.find(
      (k) =>
        k.reason === g.reason &&
        k.module === g.module &&
        g.start_ms <= (k.end_ms ?? Infinity) &&
        (g.end_ms ?? Infinity) >= k.start_ms
    );
    if (!same) {
      out.push({ ...g });
    } else if (same.end_ms !== null) {
      same.end_ms = g.end_ms === null ? null : Math.max(same.end_ms, g.end_ms);
    }
  }
  return out;
}

export interface GapBandSpec {
  fromMs: number;
  toMs: number;
  /** Visible label and accessible name. */
  label: string;
  /** `unsynced`: not a gap, history this Mac has not copied yet. */
  reason: Gap["reason"] | "unsynced";
  /** Original duration before clipping; null while the gap is open. */
  closedDurationMs: number | null;
  showCaption: boolean;
  /** Unsynced history that is being copied right now: a chart draws it as loading. */
  pending?: boolean;
  /** Set for a module-scoped gap (`module_disabled`): it covers that module only. */
  module: Module | null;
}

export interface GapBandOptions {
  /**
   * The module the chart shows: keep whole-host gaps and this module's
   * gaps. Omitted (the Timeline, one band row over every lane) keeps all.
   */
  module?: Module;
  style?: GapLabelStyle;
  /** The host records with the headless agent (Linux). */
  agent?: boolean;
  /** The page's spans still to be copied (`HistoryPage.unsynced`), oldest first. */
  unsynced?: readonly UnsyncedSpan[];
  /** The host is connected and sending those spans now. */
  copying?: boolean;
}

/**
 * The parts of an unsynced span no band covers: a recorded gap says more than
 * "not here yet", so it keeps its own label. `bands` are in time order.
 */
function unsyncedBands(
  { from_ms, to_ms }: UnsyncedSpan,
  bands: readonly GapBandSpec[],
  fromMs: number,
  toMs: number,
  copying: boolean
): GapBandSpec[] {
  const out: GapBandSpec[] = [];
  const end = Math.min(toMs, to_ms);
  let start = Math.max(fromMs, from_ms);
  const add = (to: number) => {
    if (to <= start) return;
    out.push({
      fromMs: start,
      toMs: to,
      label: copying ? "Loading history" : "Not synced yet",
      reason: "unsynced",
      ...(copying && { pending: true }),
      closedDurationMs: null,
      showCaption: true,
      module: null,
    });
  };
  for (const band of bands) {
    if (band.fromMs >= end) break;
    add(Math.min(band.fromMs, end));
    start = Math.max(start, band.toMs);
  }
  add(end);
  return out;
}

/**
 * Bands over `[fromMs, toMs)`, deduplicated, clipped to the range and in
 * time order; an open gap (asleep now, paused now) runs to the range end.
 * History still to arrive (`unsynced`) fills in around them.
 */
export function gapBands(
  gaps: readonly Gap[],
  fromMs: number,
  toMs: number,
  {
    module,
    style = "clock",
    agent = false,
    unsynced = [],
    copying = false,
  }: GapBandOptions = {}
): GapBandSpec[] {
  const out: GapBandSpec[] = [];
  for (const g of dedupeGaps(gaps)) {
    if (module !== undefined && g.module !== null && g.module !== module) {
      continue;
    }
    const start = Math.max(fromMs, g.start_ms);
    const end = Math.min(toMs, g.end_ms ?? toMs);
    if (end <= start) continue;
    out.push({
      fromMs: start,
      toMs: end,
      label: gapLabel(g, style, agent),
      reason: g.reason,
      closedDurationMs: g.end_ms === null ? null : g.end_ms - g.start_ms,
      showCaption:
        g.reason !== "paused" ||
        (g.end_ms !== null && g.end_ms - g.start_ms >= 5_000),
      module: g.module,
    });
  }
  out.sort((a, b) => a.fromMs - b.fromMs);
  if (unsynced.length === 0) return out;
  const missing = unsynced.flatMap((span) =>
    unsyncedBands(span, out, fromMs, toMs, copying)
  );
  return [...out, ...missing].sort((a, b) => a.fromMs - b.fromMs);
}

/** A drawn value this close before a pending band counts as its edge, not as older data. */
const EDGE_SLACK_MS = MINUTE_MS;

/**
 * Pending bands for a chart drawn from the live ring: the ring takes the copied hour in
 * one go, so loading runs to its first row, wherever the copy has got to. Recorded gaps
 * before that row keep their own bands.
 *
 * @param firstMs - The chart's first drawn value, or null when it draws none.
 */
export function pendingToFirstRow(
  bands: GapBandSpec[],
  firstMs: number | null
): GapBandSpec[] {
  const lead = bands.find((band) => band.pending);
  if (!lead || firstMs === null || lead.toMs === firstMs) return bands;
  // Older data comes before the hole: it is not the chart's lead.
  if (firstMs < lead.fromMs - EDGE_SLACK_MS) return bands;
  const gaps = bands.filter((band) => !band.pending);
  const span = { from_ms: lead.fromMs, to_ms: firstMs };
  return [
    ...gaps,
    ...unsyncedBands(span, gaps, lead.fromMs, firstMs, true),
  ].sort((a, b) => a.fromMs - b.fromMs);
}

/**
 * Proposed threshold (plan 4.17): a range is "collecting" while the recorded
 * span inside it is under a quarter of the range.
 */
export const COLLECTING_FRACTION = 0.25;

/**
 * True when history in `[fromMs, toMs]` starts so late that the chart would
 * be mostly empty. `recordedFromMs` is the first recorded sample, `null`
 * when there is none yet.
 */
export function isCollecting(
  recordedFromMs: number | null,
  fromMs: number,
  toMs: number
): boolean {
  const range = toMs - fromMs;
  if (range <= 0) return false;
  if (recordedFromMs === null) return true;
  const recorded = toMs - Math.max(fromMs, recordedFromMs);
  return recorded < range * COLLECTING_FRACTION;
}

/** "started 22:36 · 1 sample/s" for a collecting chart's header. */
export function collectingHeader(
  recordedFromMs: number,
  intervalMs: number
): string {
  const perSecond = 1000 / intervalMs;
  const rate =
    perSecond >= 1
      ? `${Number.isInteger(perSecond) ? perSecond : perSecond.toFixed(1)} sample/s`
      : `1 sample/${Math.round(intervalMs / 1000)}s`;
  return `started ${formatClock(recordedFromMs)} · ${rate}`;
}

/** What the unavailable banner says, and whether "Reset history" can help. */
export interface HistoryUnavailable {
  message: string;
  /**
   * `reset_history` moves the file aside and starts an empty one. It cannot
   * help while another StatGlass holds the file (`locked`), nor with a single
   * failed query (`store`), so the banner offers it only for the rest.
   */
  canReset: boolean;
}

const LIVE = "Live values still work.";

const tooNew = (found: number, supported: number): HistoryUnavailable => ({
  message: `History was written by a newer version of StatGlass (format ${found}; this version reads up to ${supported}). ${LIVE}`,
  canReset: true,
});

const corrupt = (): HistoryUnavailable => ({
  message: `The history file is damaged. ${LIVE}`,
  canReset: true,
});

/**
 * The banner for a history command's error, or null for errors that are
 * not about the store (unknown host, a bad argument, a busy writer worth
 * a retry). Reasons are read as strings: a newer engine may add one, and
 * it is still "unavailable" with a reset on offer.
 */
export function historyUnavailable(
  error: CommandError
): HistoryUnavailable | null {
  switch (error.kind) {
    case "history_unavailable": {
      const reason = error.reason ?? null;
      const kind: string | null = reason?.kind ?? null;
      if (reason?.kind === "too_new") {
        return tooNew(reason.found, reason.supported);
      }
      if (kind === "corrupt") return corrupt();
      if (kind === "locked") {
        return {
          message: `History is unavailable: another copy of StatGlass has the history file open. Quit it, then reopen StatGlass. ${LIVE}`,
          canReset: false,
        };
      }
      if (reason?.kind === "failed") {
        return {
          message: `History is unavailable: ${reason.message}. ${LIVE}`,
          canReset: true,
        };
      }
      return { message: `History is unavailable. ${LIVE}`, canReset: true };
    }
    case "store_corrupt":
      return corrupt();
    case "store_too_new":
      return tooNew(error.found, error.supported);
    case "store":
      return {
        message: `History is unavailable: ${error.message}. ${LIVE}`,
        canReset: false,
      };
    default:
      return null;
  }
}

/**
 * What the Apps card says when `query_network_by_app` fails (D-089): the
 * store's own banner text where there is one, otherwise a line per kind.
 */
export function networkByAppFailure(error: CommandError): string {
  const store = historyUnavailable(error);
  if (store) return store.message;
  switch (error.kind) {
    case "remote_host":
      return "Per-app network history is kept only for this Mac.";
    case "unknown_host":
      return "This host is no longer connected.";
    case "store_busy":
      return "History is busy. App totals will load on the next refresh.";
    default:
      return "message" in error
        ? `Couldn't load app totals: ${error.message}.`
        : "Couldn't load app totals.";
  }
}

/**
 * The toast after `clear_history` fails. A typed error means nothing was
 * deleted; a rejected call never answered, so the outcome is unknown.
 */
export function clearHistoryFailure(error: unknown): string {
  return commandError(error) === null
    ? "Couldn't confirm history was cleared. Check its size on disk."
    : "Couldn't clear history. Nothing was deleted.";
}

/** The toast after `reset_history` fails, by error kind. */
export function resetHistoryFailure(error: unknown): string {
  const typed = commandError(error);
  const locked =
    typed?.kind === "store_busy" ||
    (typed?.kind === "history_unavailable" && typed.reason?.kind === "locked");
  if (locked) {
    return "Another copy of StatGlass has the history file open. Quit it and try again.";
  }
  return "Couldn't reset history.";
}

/** "Sep 12 14:02" in the viewer's zone. */
function dayTime(ms: number): string {
  const d = new Date(ms);
  return `${monthName(d)} ${d.getDate()} ${formatClock(ms)}`;
}

/**
 * A notice about the store itself. A warning means history is not being
 * kept as asked (disk almost full, or over the limit even at one day); info
 * explains why history starts later than the retention says.
 */
export interface HistoryNotice {
  kind: "warning" | "info";
  text: string;
}

/**
 * The notices for `health`. With `fromMs` (a chart's range start) the trim
 * note is shown only when the range reaches back before where history now
 * starts, so a 24 h chart does not mention a trim it cannot see. Without it
 * (Settings) every notice is shown.
 */
export function historyHealthNotices(
  health: HistoryHealth,
  fromMs?: number
): HistoryNotice[] {
  const out: HistoryNotice[] = [];
  if (health.low_disk_paused) {
    out.push({
      kind: "warning",
      text: "History paused: disk almost full. 10-second detail resumes when space frees up; minute history and live values continue.",
    });
  }
  const trimmed = health.trimmed_before_ms;
  const limit =
    health.trimmed_limit_bytes === null
      ? "the size limit"
      : sizeLimitLabel(Math.round(health.trimmed_limit_bytes / 1e6));
  if (!health.cap_met) {
    out.push({
      kind: "warning",
      text: `History is over ${limit} even with only the last day kept.`,
    });
  } else if (trimmed !== null && (fromMs === undefined || trimmed > fromMs)) {
    out.push({
      kind: "info",
      text: `History trimmed to stay under ${limit}. It starts ${dayTime(trimmed)}.`,
    });
  }
  return out;
}

/** Gap explanations are presentation copy, shared by pointer and keyboard readouts. */
export const PAUSE_EXPLANATION =
  "Recording was paused during this interval. No samples were collected.";
export function gapExplanation(
  gap: { reason?: string | undefined; label: string } | undefined
): string | null {
  return gap ? (gap.reason === "paused" ? PAUSE_EXPLANATION : gap.label) : null;
}
