import { expect, test } from "@jest/globals";
import { appendSummary, type Summary } from "@/data/sparkline-model";

test("retains only the open and just-closed summary buckets until history covers them", () => {
  let retained: Summary[] = [];
  for (let ts = 0; ts < 180_000; ts += 5_000) {
    retained = appendSummary(
      retained,
      { ts, timeline: 1, intervalMs: 5_000, values: [10] },
      60_000,
      -Infinity
    );
    expect(retained.length).toBeLessThanOrEqual(24);
  }
  expect(retained[0]?.ts).toBe(60_000);

  const withHistory = appendSummary(
    retained,
    { ts: 180_000, timeline: 1, intervalMs: 5_000, values: [10] },
    60_000,
    175_000
  );
  expect(withHistory.map(({ ts }) => ts)).toEqual([180_000]);
});
