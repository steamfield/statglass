/**
 * The mock host's answer to `recentSamples` (D-165): raw rows from the mock ring for
 * the requested series, grouped into runs that share a sampling interval. Like the
 * host it omits a series with no rows and refuses over 64 selectors. A host in
 * the `phone-old-host` scenario answers as an older host would, `remote_unsupported`.
 */
import type {
  HostSamples,
  HostSamplesRequest,
  SampleRun,
  SampleSeries,
} from "@core/generated/types";
import type { CommandResult } from "../transport/contracts";
import type { HistoryRow } from "./contracts";
import type { MockRing } from "./ring";
import { matches } from "./series";

/** The scenario whose hosts predate `recentSamples`. */
export const OLD_HOST_SCENARIO = "phone-old-host";

/**
 * Groups `rows` (oldest first) into runs of equally spaced samples for the
 * series at `column`. A run ends where the interval changes or where rows are
 * missing (a sleep gap), because a run's values sit exactly `interval_ms` apart.
 * A row that holds no value for the series is `null`, never a fill.
 */
export function runsForColumn(
  rows: readonly HistoryRow[],
  column: number
): SampleRun[] {
  const runs: SampleRun[] = [];
  let previous: HistoryRow | null = null;
  let current: SampleRun | null = null;
  for (const row of rows) {
    const continuesRun =
      current !== null &&
      previous !== null &&
      row.interval === current.interval_ms &&
      row.ts === previous.ts + current.interval_ms;
    if (continuesRun && current !== null) {
      current.values.push(row.values[column] ?? null);
    } else {
      current = {
        start_ms: row.ts,
        interval_ms: row.interval,
        values: [row.values[column] ?? null],
      };
      runs.push(current);
    }
    previous = row;
  }
  return runs;
}

/**
 * Most selectors one `recentSamples` request may carry: `MAX_SAMPLE_SELECTORS` in
 * `statglass-remote/src/host_queries.rs` (not exported to the generated types).
 */
export const MAX_SAMPLE_SELECTORS = 64;

/** Orders two strings by code unit, as Rust's `str` ordering does for ASCII. */
function compareText(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/** Rust's derived `SeriesKey` order: the metric, then the label pairs in turn. */
function compareKeys(a: SeriesSampleKey, b: SeriesSampleKey): number {
  const byMetric = compareText(a.metric, b.metric);
  if (byMetric !== 0) return byMetric;
  const shared = Math.min(a.labels.length, b.labels.length);
  for (let i = 0; i < shared; i++) {
    const [aName = "", aValue = ""] = a.labels[i] ?? [];
    const [bName = "", bValue = ""] = b.labels[i] ?? [];
    const byLabel = compareText(aName, bName) || compareText(aValue, bValue);
    if (byLabel !== 0) return byLabel;
  }
  return a.labels.length - b.labels.length;
}

type SeriesSampleKey = SampleSeries["key"];

/**
 * The ring's series that any requested selector matches, once each, as
 * `[column, key]` pairs. Like the host they follow the first selector that
 * matches them, then the key; a selector matching nothing adds nothing.
 */
function heldColumns(
  ring: Pick<MockRing, "gen">,
  request: HostSamplesRequest
): [number, SeriesSampleKey][] {
  const held = ring.gen.keys.flatMap((key, column) => {
    const order = request.series.findIndex((selector) =>
      matches(key, selector)
    );
    return order < 0 ? [] : [{ order, column, key }];
  });
  held.sort((a, b) => a.order - b.order || compareKeys(a.key, b.key));
  return held.map(({ column, key }) => [column, key]);
}

/**
 * Builds the mock transport's `recentSamples` over `ring`.
 * Rows are read at call time, so the answer follows the live ring.
 */
export function createMockRecentSamples(
  ring: Pick<MockRing, "gen" | "rows">,
  scenarios: readonly string[]
): (request: HostSamplesRequest) => Promise<CommandResult<HostSamples>> {
  const hostIsOld = scenarios.includes(OLD_HOST_SCENARIO);
  return async (request) => {
    if (hostIsOld) {
      return {
        status: "error",
        error: {
          kind: "remote_unsupported",
          message: "This host does not send recent samples",
        },
      };
    }
    if (request.series.length > MAX_SAMPLE_SELECTORS) {
      return {
        status: "error",
        error: {
          kind: "invalid_argument",
          message: `Requested ${request.series.length} recent sample selectors. Select at most ${MAX_SAMPLE_SELECTORS}.`,
        },
      };
    }
    const rows = ring.rows.filter((row) => row.ts >= request.since_ms);
    const series = heldColumns(ring, request)
      .map(([column, key]) => ({ key, runs: runsForColumn(rows, column) }))
      .filter((entry) => entry.runs.length > 0);
    return { status: "ok", data: { series } };
  };
}
