import type { HostSamples, SeriesSelector } from "@core/generated/types";
import { historyKeys } from "../query-keys";
import { MOCK_HOST_ID, type ScenarioName, scenarioFlags } from "./fixtures";
import { createMockRecentSamples, runsForColumn } from "./recent-samples";
import { MockRing } from "./ring";

const NOW = 1_800_000_000_000;
const CPU: SeriesSelector = { metric: "cpu.total", labels: [] };

function ringWith(scenarios: ScenarioName[], historyRows: number) {
  return new MockRing(scenarioFlags(scenarios), () => NOW, { historyRows });
}

async function ask(
  ring: MockRing,
  series: SeriesSelector[],
  sinceMs: number,
  scenarios: ScenarioName[] = []
): Promise<HostSamples> {
  const result = await createMockRecentSamples(
    ring,
    scenarios
  )({ host: MOCK_HOST_ID, series, since_ms: sinceMs });
  if (result.status === "error") throw new Error(result.error.kind);
  return result.data;
}

describe("mock recentSamples", () => {
  it("answers the ring's rows since the requested time as one run", async () => {
    const ring = ringWith([], 10);
    const since = NOW - 4000;

    const { series } = await ask(ring, [CPU], since);

    expect(series).toHaveLength(1);
    expect(series[0]?.key.metric).toBe("cpu.total");
    const cpuColumn = ring.gen.keys.findIndex((k) => k.metric === "cpu.total");
    const expected = ring.rows.filter((r) => r.ts >= since);
    expect(expected).toHaveLength(5);
    expect(series[0]?.runs).toEqual([
      {
        start_ms: NOW - 4000,
        interval_ms: 1000,
        values: expected.map((r) => r.values[cpuColumn]),
      },
    ]);
  });

  it("starts a new run where the sampling interval changes", async () => {
    const ring = ringWith([], 3);
    const column = ring.gen.keys.findIndex((k) => k.metric === "cpu.total");
    const values = ring.rows[0]?.values ?? [];
    ring.pushRow(NOW + 2000, values, [], 2000);
    ring.pushRow(NOW + 4000, values, [], 2000);

    const { series } = await ask(ring, [CPU], 0);

    expect(series[0]?.runs.map((r) => [r.start_ms, r.interval_ms])).toEqual([
      [NOW - 2000, 1000],
      [NOW + 2000, 2000],
    ]);
    expect(series[0]?.runs.map((r) => r.values.length)).toEqual([3, 2]);
    expect(series[0]?.runs[1]?.values[0]).toBe(values[column]);
  });

  it("starts a new run after missing rows so values stay evenly spaced", async () => {
    const ring = ringWith(["sleep-gap"], 60);

    const { series } = await ask(ring, [CPU], 0);

    const runs = series[0]?.runs ?? [];
    expect(runs.length).toBeGreaterThan(1);
    for (const run of runs) {
      expect(run.interval_ms).toBe(1000);
    }
    const covered = runs.reduce((sum, run) => sum + run.values.length, 0);
    expect(covered).toBe(ring.rows.length);
  });

  it("returns null, not zero, where the ring holds no value", () => {
    const rows = [
      { ts: 0, interval: 1000, timeline: 0, values: [null, 5], holds: [] },
      { ts: 1000, interval: 1000, timeline: 0, values: [7, 6], holds: [] },
      { ts: 2000, interval: 1000, timeline: 0, values: [null, 6], holds: [] },
    ];

    expect(runsForColumn(rows, 0)[0]?.values).toEqual([null, 7, null]);
  });

  it("leaves out a series the ring does not hold", async () => {
    const ring = ringWith([], 5);
    const unknown: SeriesSelector = { metric: "no.such.metric", labels: [] };

    const { series } = await ask(ring, [unknown, CPU], 0);

    expect(series.map((s) => s.key.metric)).toEqual(["cpu.total"]);
  });

  it("omits a held series that has no rows since the requested time", async () => {
    const ring = ringWith([], 5);

    const { series } = await ask(ring, [CPU], NOW + 1);

    expect(series).toEqual([]);
  });

  it("orders series by the first selector that matches them, then by key", async () => {
    const ring = ringWith([], 3);
    const system: SeriesSelector = { metric: "cpu.system", labels: [] };
    const load: SeriesSelector = { metric: "cpu.load", labels: [] };

    // cpu.total precedes cpu.system and every core in the ring; the cores sit
    // in P-then-E order there, while the host sorts them by key (E before P).
    const { series } = await ask(ring, [system, load, CPU], 0);

    const names = series.map((s) =>
      [s.key.metric, ...s.key.labels.map(([, value]) => value)].join(" ")
    );
    expect(names).toEqual([
      "cpu.system",
      "cpu.load E0",
      "cpu.load E1",
      "cpu.load E2",
      "cpu.load E3",
      "cpu.load P0",
      "cpu.load P1",
      "cpu.load P2",
      "cpu.load P3",
      "cpu.load P4",
      "cpu.load P5",
      "cpu.load P6",
      "cpu.load P7",
      "cpu.load P8",
      "cpu.load P9",
      "cpu.total",
    ]);
  });

  it("accepts 64 selectors and refuses 65 with the host's invalid-argument error", async () => {
    const ring = ringWith([], 3);
    const ask64 = Array.from({ length: 64 }, () => CPU);
    const recent = createMockRecentSamples(ring, []);

    const accepted = await recent({
      host: MOCK_HOST_ID,
      series: ask64,
      since_ms: 0,
    });
    const refused = await recent({
      host: MOCK_HOST_ID,
      series: [...ask64, CPU],
      since_ms: 0,
    });

    expect(accepted.status).toBe("ok");
    expect(refused).toEqual({
      status: "error",
      error: {
        kind: "invalid_argument",
        message: "Requested 65 recent sample selectors. Select at most 64.",
      },
    });
  });

  it("answers remote_unsupported for a host in the phone-old-host scenario", async () => {
    const ring = ringWith([], 5);

    const result = await createMockRecentSamples(ring, ["phone-old-host"])({
      host: MOCK_HOST_ID,
      series: [CPU],
      since_ms: 0,
    });

    expect(result).toEqual({
      status: "error",
      error: {
        kind: "remote_unsupported",
        message: "This host does not send recent samples",
      },
    });
  });
});

describe("historyKeys.recentSamples", () => {
  it("sits under the host's history family and varies with series and time", () => {
    const key = historyKeys.recentSamples(MOCK_HOST_ID, [CPU], 5);

    expect(key.slice(0, 2)).toEqual(historyKeys.host(MOCK_HOST_ID));
    expect(key).not.toEqual(historyKeys.recentSamples(MOCK_HOST_ID, [CPU], 6));
    expect(key).not.toEqual(historyKeys.recentSamples(MOCK_HOST_ID, [], 5));
  });
});
