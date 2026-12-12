/**
 * The mock host's answer to `recentSamples` (D-165): raw rows from the mock ring for
 * the requested series, grouped into runs that share a sampling interval. A host in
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
 * The ring's series that any requested selector matches, once each and in
 * ring order, as `[column, key]` pairs. A selector matching nothing adds nothing.
 */
function heldColumns(
  ring: Pick<MockRing, "gen">,
  request: HostSamplesRequest
): [number, SampleSeries["key"]][] {
  return ring.gen.keys.flatMap((key, column) =>
    request.series.some((selector) => matches(key, selector))
      ? [[column, key] as [number, SampleSeries["key"]]]
      : []
  );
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
    const rows = ring.rows.filter((row) => row.ts >= request.since_ms);
    const series = heldColumns(ring, request).map(([column, key]) => ({
      key,
      runs: runsForColumn(rows, column),
    }));
    return { status: "ok", data: { series } };
  };
}
