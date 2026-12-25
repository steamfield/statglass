import type { HistoryRequest, LiveMsg } from "@core/generated/types";
import { MOCK_HOST_ID } from "@core/mock/fixtures";
import { createMockTransport } from "@core/mock-transport";
import { HOUR_MS } from "@core/time-grid";
import type { ScenarioName } from "./fixtures";

const NOW = 1_791_158_460_000;

async function dayPage(scenario: ScenarioName, host: string) {
  const transport = createMockTransport({
    scenarios: [scenario],
    autoTick: false,
    now: () => NOW,
  });
  try {
    const record = (await transport.listRemoteHosts()).find(
      (r) => r.config.id === host
    );
    if (!record) throw new Error(`Missing ${host}`);
    const to = NOW + 120_000;
    const request: HistoryRequest = {
      host,
      selectors: [{ metric: "cpu.total", labels: [] }],
      from_ms: to - 24 * HOUR_MS,
      to_ms: to,
      tier: "auto",
      max_points: 2000,
    };
    const page = await transport.queryHistory(request);
    if (page.status === "error") throw new Error("history failed");
    return {
      status: record.status,
      page: page.data,
      request,
      points: page.data.series[0]?.points ?? [],
    };
  } finally {
    transport.dispose();
  }
}

it("remote-syncing leaves out the span it has not copied and says so", async () => {
  const { status, page, request, points } = await dayPage(
    "remote-syncing",
    "remote-syncing"
  );
  expect(status).toMatchObject({
    state: "connected",
    sync: "catching_up",
    sync_percent: 40,
  });
  const [span] = page.unsynced;
  expect(page.unsynced).toHaveLength(1);
  expect(span).toEqual({
    from_ms: request.to_ms - 10 * HOUR_MS,
    to_ms: request.to_ms - HOUR_MS,
  });
  if (!span) return;
  const inside = points.filter((p) => p.t >= span.from_ms && p.t < span.to_ms);
  expect(inside).toEqual([]);
  expect(points.some((p) => p.t < span.from_ms)).toBe(true);
  expect(points.some((p) => p.t >= span.to_ms)).toBe(true);
  expect(page.gaps.some((g) => g.start_ms === span.from_ms)).toBe(false);
});

it("remote-reconnecting has no failure and keeps the last readings", async () => {
  const { status, page, request, points } = await dayPage(
    "remote-reconnecting",
    "remote-reconnecting"
  );
  expect(status).toMatchObject({
    state: "connecting",
    failure_kind: null,
    error: null,
    dialing: true,
  });
  expect(status.vitals.cpu_pct).not.toBeNull();
  // Last read 12 s ago, so the newest point is the last bucket before that.
  const age = request.to_ms - (points.at(-1)?.t ?? 0);
  expect(age).toBeGreaterThan(12_000);
  expect(age).toBeLessThanOrEqual(12_000 + 2 * page.bucket_ms);
  expect(page.unsynced).toEqual([]);
});

it("remote-gaps records the reasons a Linux host has", async () => {
  const { status, page } = await dayPage("remote-gaps", "remote-gaps");
  expect(status.state).toBe("connected");
  expect(new Set(page.gaps.map((g) => g.reason))).toEqual(
    new Set(["stalled", "app_not_running", "source_offline"])
  );
  expect(page.unsynced).toEqual([]);
});

it("remote-first-sync holds a new host's last minutes, then fills its last hour from the start", async () => {
  let now = NOW;
  const transport = createMockTransport({
    scenarios: ["remote-first-sync"],
    autoTick: false,
    now: () => now,
  });
  onTestFinished(() => transport.dispose());
  /** Each part still missing, in minutes before now. */
  const missingMinutes = async () => {
    const to = now + 120_000;
    const page = await transport.queryHistory({
      host: "remote-first-sync",
      selectors: [{ metric: "cpu.total", labels: [] }],
      from_ms: to - HOUR_MS,
      to_ms: to,
      tier: "auto",
      max_points: 2000,
    });
    if (page.status === "error") throw new Error("history failed");
    const points = page.data.series[0]?.points ?? [];
    expect(points.length).toBeGreaterThan(0);
    // Every minute that is not missing has readings.
    for (let minute = 1; minute <= 60; minute++) {
      const from = to - minute * 60_000;
      const missing = page.data.unsynced.some(
        (span) => from >= span.from_ms && from < span.to_ms
      );
      expect(points.some((p) => p.t >= from && p.t < from + 60_000)).toBe(
        !missing
      );
    }
    return page.data.unsynced.map(({ from_ms, to_ms }) => {
      expect(points.some((p) => p.t >= from_ms && p.t < to_ms)).toBe(false);
      return [(to - from_ms) / 60_000, (to - to_ms) / 60_000];
    });
  };
  expect(await missingMinutes()).toEqual([[60, 5]]);
  now += 3_000;
  expect(await missingMinutes()).toEqual([[44, 5]]);
  now += 6_000;
  expect(await missingMinutes()).toEqual([[12, 5]]);
  now += 6_000;
  expect(await missingMinutes()).toEqual([]);
});

it("remote-first-visit plans to wait for its history, then sends it on a new timeline", async () => {
  vi.useFakeTimers({ now: NOW });
  const transport = createMockTransport({
    scenarios: ["linux", "remote-first-visit"],
    autoTick: true,
    historyRows: 3600,
  });
  onTestFinished(() => {
    transport.dispose();
    vi.useRealTimers();
  });
  const got: LiveMsg[] = [];
  const plans = () => got.filter((msg) => msg.kind === "backfill_plan");
  const measured = (msg: LiveMsg) =>
    msg.kind === "backfill" &&
    msg.rows.some((row) => row.some((value) => value !== null));
  await transport.subscribeLive(MOCK_HOST_ID, (msg) => got.push(msg), {
    backfillMs: HOUR_MS,
  });
  // Rust's stream: two minutes of 5 s summary rows, which measured nothing.
  expect(plans()).toEqual([
    {
      kind: "backfill_plan",
      recent_rows: 25,
      earlier_start_ms: NOW - HOUR_MS,
    },
  ]);
  await vi.advanceTimersByTimeAsync(3_900);
  expect(plans()).toHaveLength(1);
  expect(got.some(measured)).toBe(false);
  expect(got.some((msg) => msg.kind === "backfill_earlier")).toBe(false);

  await vi.advanceTimersByTimeAsync(200);
  expect(plans()).toHaveLength(2);
  expect(plans()[1]).toMatchObject({ earlier_start_ms: null });
  expect(
    new Set(
      got.filter(measured).map((msg) => "timeline" in msg && msg.timeline)
    )
  ).toEqual(new Set([1]));
});
