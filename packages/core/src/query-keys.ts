/**
 * Centralised TanStack Query keys (architecture.md "History: TanStack Query",
 * infra 2). Never build a key inline: invalidation relies on these prefixes.
 * Every key starts with its family and the host, so `historyKeys.host(id)`
 * drops one host's history and `historyKeys.all` every host's.
 */
import type {
  HeatmapMetric,
  HistoricalUsageMetric,
  HostId,
  Module,
  SeriesSelector,
  Settings,
  Tier,
  UsageKey,
} from "@core/generated/types";
import { HOUR_MS } from "./time-grid";

/**
 * A history window. `endMs: null` follows now (Live); a number is a window
 * the user stepped back to. `bucketMs` is the width the range is read at:
 * 7d and 30d pick it from the plot width, and a resize across a step of
 * that ladder reads again.
 */
export interface RangeSpec {
  windowMs: number;
  endMs: number | null;
  bucketMs: number;
}

export type TierKey = Tier | "auto";

export const historyKeys = {
  all: ["history"] as const,
  hostHistory: (
    host: HostId,
    series: readonly SeriesSelector[],
    range: { windowMs: number } | { fromMs: number; toMs: number },
    budget: number,
    eventsFor: Module | null = null
  ) =>
    [
      ...historyKeys.host(host),
      "host-history",
      series,
      "windowMs" in range
        ? (["window", range.windowMs] as const)
        : (["bounds", range.fromMs, range.toMs] as const),
      budget,
      eventsFor,
    ] as const,
  recent: (hostId: HostId, windowMs: number) =>
    [...historyKeys.host(hostId), "recent", windowMs] as const,
  moduleSeries: (
    hostId: HostId,
    keys: readonly string[],
    windowMs: number,
    endMs: number,
    points: number,
    fixed = false
  ) =>
    [
      ...historyKeys.host(hostId),
      "module-series",
      keys,
      windowMs,
      endMs,
      points,
      fixed,
    ] as const,
  diskIo: (
    hostId: HostId,
    device: string | null,
    fromMs: number,
    toMs: number,
    maxPoints: number
  ) =>
    [
      ...historyKeys.host(hostId),
      "disk-io",
      device,
      fromMs,
      toMs,
      maxPoints,
    ] as const,
  host: (hostId: HostId) => [...historyKeys.all, hostId] as const,
  /** Raw live-ring rows for `series` since `sinceMs` on the host's clock (D-165). */
  recentSamples: (
    hostId: HostId,
    series: readonly SeriesSelector[],
    sinceMs: number
  ) =>
    [...historyKeys.host(hostId), "recent-samples", series, sinceMs] as const,
  range: (hostId: HostId, module: Module, range: RangeSpec, tier: TierKey) =>
    [...historyKeys.host(hostId), module, range, tier] as const,
  /**
   * Stored processes for one Timeline bucket. 10 s, 1 min and 15 min buckets
   * can share a start, so the width is part of the key.
   */
  processesAt: (hostId: HostId, bucketT: number, bucketMs: number) =>
    [...historyKeys.host(hostId), "processes-at", bucketT, bucketMs] as const,
  /**
   * Per-app network bytes over `[fromMs, toMs)` (D-089). Under the history
   * family, so a Network history or retention change refetches it.
   */
  networkByApp: (hostId: HostId, fromMs: number, toMs: number) =>
    [...historyKeys.host(hostId), "network-by-app", fromMs, toMs] as const,
  /**
   * Per-app use over `[fromMs, toMs)`, the top `limit` by `by` (D-093,
   * D-099). Not stored history, but cleared with it, so it sits in the
   * family a clear invalidates.
   */
  historicalUsage: (
    hostId: HostId,
    fromMs: number,
    toMs: number,
    by: HistoricalUsageMetric,
    appNames: readonly string[]
  ) =>
    [
      ...historyKeys.historicalUsageRange(hostId, fromMs, toMs),
      by,
      appNames,
    ] as const,
  /** Every `historicalUsage` answer over one range, whatever it ranks by. */
  historicalUsageRange: (hostId: HostId, fromMs: number, toMs: number) =>
    [...historyKeys.host(hostId), "durable-usage", fromMs, toMs] as const,
  usageProcessRange: (hostId: HostId, fromMs: number, toMs: number) =>
    [...historyKeys.host(hostId), "durable-processes", fromMs, toMs] as const,
  usageProcesses: (
    hostId: HostId,
    fromMs: number,
    toMs: number,
    by: HistoricalUsageMetric,
    appName: string
  ) =>
    [
      ...historyKeys.host(hostId),
      "durable-processes",
      fromMs,
      toMs,
      by,
      appName,
    ] as const,
  usageByApp: (
    hostId: HostId,
    by: UsageKey,
    limit: number,
    fromMs: number,
    toMs: number
  ) =>
    [
      ...historyKeys.host(hostId),
      "usage-by-app",
      by,
      limit,
      fromMs,
      toMs,
    ] as const,
  /**
   * The top `limit` apps by `by` over `[fromMs, toMs)`, per 10 s bucket.
   * In the history family for the same reason as `usageByApp`.
   */
  usageSeries: (
    hostId: HostId,
    by: UsageKey,
    limit: number,
    fromMs: number,
    toMs: number
  ) =>
    [
      ...historyKeys.host(hostId),
      "usage-series",
      by,
      limit,
      fromMs,
      toMs,
    ] as const,
  /** Average, peak and integral of unlabelled series over `[fromMs, toMs)`. */
  seriesStats: (
    hostId: HostId,
    metrics: readonly string[],
    fromMs: number,
    toMs: number
  ) =>
    [
      ...historyKeys.host(hostId),
      "series-stats",
      metrics.join(","),
      fromMs,
      toMs,
    ] as const,
  /**
   * The 30-day heatmap: `hourStartMs` is the start of the current local
   * hour, so the key moves each hour (the newest cell closes) and at local
   * midnight (a new row), and fetches again then, never per tick.
   */
  heatmap: (
    hostId: HostId,
    metric: HeatmapMetric,
    hourStartMs: number,
    days: number
  ) =>
    [
      ...historyKeys.host(hostId),
      "heatmap",
      metric,
      hourStartMs,
      days,
    ] as const,
  /**
   * Detector and alert events over `spanMs` ending at `endMs` (`null`
   * follows now). `event-recorded` merges into every list under
   * `allEvents`, so a live view never refetches for a new one.
   */
  events: (hostId: HostId, spanMs: number, endMs: number | null) =>
    [...historyKeys.allEvents(hostId), spanMs, endMs] as const,
  allEvents: (hostId: HostId) =>
    [...historyKeys.host(hostId), "events"] as const,
  /** End of the latest sleep gap, for the machine header's "last wake". */
  lastWake: (hostId: HostId) =>
    [...historyKeys.host(hostId), "last-wake"] as const,
  /**
   * Gaps over the ring's hour, for the module pages' live charts. `paused`
   * is in the key so a pause or resume fetches again rather than leaving a
   * stale open "Paused" gap over new samples.
   */
  ringGaps: (
    hostId: HostId,
    paused: boolean,
    windowMs = HOUR_MS,
    endMs: number | null = null
  ) =>
    [
      ...historyKeys.host(hostId),
      "ring-gaps",
      paused,
      windowMs,
      endMs,
    ] as const,
};

export const hostKeys = {
  localRr: (hostId: HostId) => [...hostKeys.all, hostId, "local-rr"] as const,
  vitals: (hostId: HostId) => [...hostKeys.all, hostId, "vitals"] as const,
  diskIoDevices: (hostId: HostId) =>
    ["hosts", hostId, "disk-io-devices"] as const,
  sshConfig: () => ["ssh-config"] as const,
  all: ["hosts"] as const,
  list: () => [...hostKeys.all, "list"] as const,
  remote: () => [...hostKeys.all, "remote"] as const,
  /** The phone's pairing state (a changed key reads "Needs pairing"). */
  pairing: () => [...hostKeys.all, "pairing"] as const,
  updates: (hostId: HostId) => [...hostKeys.all, hostId, "updates"] as const,
  alertRules: (hostId: HostId) =>
    [...hostKeys.all, hostId, "alert-rules"] as const,
  /** The dashboard host-update notice the user dismissed (D-123). */
  updateNotice: () => [...hostKeys.all, "update-notice"] as const,
  detail: (hostId: HostId) => [...hostKeys.all, hostId, "record"] as const,
  capabilities: (hostId: HostId) =>
    [...hostKeys.all, hostId, "capabilities"] as const,
  historySize: (hostId: HostId) =>
    [...hostKeys.all, hostId, "history-size"] as const,
  /** Measured cost per day; under `historySize`, so the same changes refetch it. */
  historyGrowth: (hostId: HostId) =>
    [...hostKeys.historySize(hostId), "growth"] as const,
  /** Low-disk pause and size-limit trim; the event keeps it current. */
  historyHealth: (hostId: HostId) =>
    [...hostKeys.all, hostId, "history-health"] as const,
  sensorDump: (hostId: HostId) =>
    [...hostKeys.all, hostId, "sensor-dump"] as const,
  addressesAll: ["hosts", "addresses"] as const,
  addresses: (hostId: HostId) => [...hostKeys.addressesAll, hostId] as const,
};

export const appKeys = {
  /** `get_window_appearance`, kept current by its event. */
  appearance: ["app", "appearance"] as const,
  /** Build-time features (D-065); fixed for the life of the app. */
  edition: ["app", "edition"] as const,
  /** The `statglass` command's link on PATH (D-126). */
  cliLink: ["app", "cli-link"] as const,
  pairedDevices: ["app", "paired-devices"] as const,
  /**
   * The alert destinations and their last deliveries, kept current by
   * `alert-destinations-changed` rather than read again.
   */
  alertDestinations: ["app", "alert-destinations"] as const,
};

/** True for a query key that starts with `prefix`. */
function startsWith(key: readonly unknown[], prefix: readonly unknown[]) {
  return prefix.every((part, i) => key[i] === part);
}

const same = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);

/** Each module's on/off switch; the menu bar style changes no fetched data. */
const enabled = (s: Settings) =>
  Object.fromEntries(
    Object.entries(s.modules).map(([id, m]) => [id, m?.enabled])
  );

/**
 * Which cached queries a settings change makes stale, as a predicate over
 * query keys, per changed section:
 *
 * - `history` (retention, size limit): what history exists, its size on
 *   disk and the trim notice: every history key, history size and health.
 * - `modules`: a module switched off or on adds or closes a
 *   `module_disabled` gap and changes the series count: every history key
 *   and history size. Only `enabled` counts; the menu bar style does not.
 * - `sampling` (interval, slow on battery): rows per hour, so the size
 *   projection only; recorded history does not change.
 *
 * Units, appearance, the general switches and onboarding change no
 * fetched data. With no previous settings to compare against, every section
 * counts as changed.
 */
export function settingsInvalidation(
  prev: Settings | null,
  next: Settings
): (queryKey: readonly unknown[]) => boolean {
  const history = prev === null || !same(prev.history, next.history);
  const modules = prev === null || !same(enabled(prev), enabled(next));
  const sampling = prev === null || !same(prev.sampling, next.sampling);
  return (key) => {
    if (startsWith(key, historyKeys.all)) return history || modules;
    if (startsWith(key, hostKeys.all)) {
      const part = key[2];
      if (part === "history-size") return history || modules || sampling;
      if (part === "history-health") return history;
      return false;
    }
    return false;
  };
}

/**
 * Docker reads. Stored container history sits in the history family under
 * the host (`[...historyKeys.host(host), "docker", engine, …]`); storage and
 * cleanup operations belong to the local engine, under `dockerKeys.all`.
 */
export const dockerKeys = {
  all: ["docker"] as const,
  /** The local engine's current snapshot, read without a live stream. */
  snapshot: () => [...dockerKeys.all, "snapshot"] as const,
  comparison: (
    host: HostId,
    engine: string,
    from: number,
    to: number,
    metric: "cpu" | "memory",
    project: string | null,
    selected: readonly string[] | null,
    generation: number
  ) =>
    [
      ...historyKeys.host(host),
      "docker",
      engine,
      "comparison",
      from,
      to,
      metric,
      project,
      selected,
      generation,
    ] as const,
  storage: (engine: string, generation: number) =>
    [...dockerKeys.all, "storage", engine, generation] as const,
  operationRefresh: (engine: string) =>
    [...dockerKeys.all, "operation-refresh", engine] as const,
  operation: (engine: string) =>
    [...dockerKeys.all, "operation", engine] as const,
  retained: (
    host: HostId,
    engine: string | null,
    search: string,
    offset: number,
    generation: number
  ) =>
    [
      ...historyKeys.host(host),
      "docker",
      "retained",
      engine,
      search,
      offset,
      generation,
    ] as const,
  detail: (
    host: HostId,
    engine: string,
    container: string,
    generation: number
  ) =>
    [
      ...historyKeys.host(host),
      "docker",
      engine,
      container,
      "detail",
      generation,
    ] as const,
  history: (
    host: HostId,
    engine: string,
    container: string | null,
    from: number,
    to: number,
    generation: number
  ) =>
    [
      ...historyKeys.host(host),
      "docker",
      engine,
      container,
      "history",
      from,
      to,
      generation,
    ] as const,
  events: (
    host: HostId,
    engine: string,
    container: string | null,
    from: number,
    to: number,
    generation: number,
    beforeId: string | null
  ) =>
    [
      ...historyKeys.host(host),
      "docker",
      engine,
      container,
      "events",
      from,
      to,
      generation,
      beforeId,
    ] as const,
};

/**
 * Disk space reports (plan/disk-space-report.md), kept by Rust per host
 * while the dashboard exists; a remote host answers over its session
 * (D-117). Subtrees are keyed by report and folder, so a new scan never
 * shows the previous report's breakdown.
 */
export const diskSpaceKeys = {
  all: ["disk-space"] as const,
  host: (hostId: HostId) => ["disk-space", hostId] as const,
  volumes: (hostId: HostId) => ["disk-space", hostId, "volumes"] as const,
  status: (hostId: HostId) => ["disk-space", hostId, "status"] as const,
  /** The report read after any scan. */
  reports: (hostId: HostId) => ["disk-space", hostId, "report"] as const,
  /** `settledScan`: the scan the report was read after, so its end reads again. */
  report: (hostId: HostId, settledScan: number | null) =>
    ["disk-space", hostId, "report", settledScan] as const,
  /** `live` while the scan runs: the finished tree is fetched again once. */
  subtree: (
    hostId: HostId,
    report: number,
    node: number | null,
    live: boolean
  ) => ["disk-space", hostId, "subtree", report, node, live] as const,
  largest: (hostId: HostId, report: number) =>
    ["disk-space", hostId, "largest", report] as const,
  /** The last boot-volume scan's largest folders, kept between launches. */
  highlights: (hostId: HostId) => ["disk-space", hostId, "highlights"] as const,
};

/*
 * Identity predicates for a held placeholder: `(previous, next)` says whether
 * the answer under `previous` may stand in while `next` loads. Every key
 * starts with its family and host, so each predicate checks the host first;
 * a held answer never crosses a host switch. Positions are read only here,
 * beside the builders that set them.
 */
type Key = readonly unknown[];

/** Same value at each of `at` (arrays by content). */
function sameAt(previous: Key, next: Key, at: readonly number[]): boolean {
  return at.every((i) => same(previous[i], next[i]));
}

/** Same family and host: what every hold needs. */
export const sameHost = (previous: Key, next: Key) =>
  sameAt(previous, next, [0, 1]);

/** A live module chart whose end moved: same series, window and points. */
export const sameModuleSeries = (previous: Key, next: Key) =>
  sameAt(previous, next, [0, 1, 2, 3, 4, 6]) &&
  previous[7] === false &&
  next[7] === false;

/** Live ring gaps over the same window; a pause or resume may hold. */
export const sameRingGaps = (previous: Key, next: Key) =>
  sameAt(previous, next, [0, 1, 2, 4]) &&
  previous[5] === null &&
  next[5] === null;

/** The same device's I/O over a window of the same span. */
export const sameDiskIo = (previous: Key, next: Key) =>
  sameAt(previous, next, [0, 1, 2, 3]) &&
  Number(previous[5]) - Number(previous[4]) ===
    Number(next[5]) - Number(next[4]);

/**
 * Recorded app use, or one app's recorded processes, over a rolling window
 * that moved: same kind, metric, apps and span.
 */
export const sameUsageWindow = (previous: Key, next: Key) =>
  sameAt(previous, next, [0, 1, 2, 5, 6]) &&
  Number(previous[4]) - Number(previous[3]) ===
    Number(next[4]) - Number(next[3]);

/** The same heatmap metric; another metric is drawn on another scale. */
export const sameHeatmapMetric = (previous: Key, next: Key) =>
  sameAt(previous, next, [0, 1, 2, 3]);

/** Another folder of the same disk space report. */
export const sameSpaceReport = (previous: Key, next: Key) =>
  sameAt(previous, next, [0, 1, 2, 3]);

/** The same Docker container's history or events (engine, container, kind). */
export const sameDockerContainer = (previous: Key, next: Key) =>
  sameAt(previous, next, [0, 1, 2, 3, 4, 5]);

/**
 * The same engine's comparison of one metric; CPU and memory are drawn on
 * different scales. Another project or selection may hold.
 */
export const sameDockerComparison = (previous: Key, next: Key) =>
  sameAt(previous, next, [0, 1, 2, 3, 4, 7]);
