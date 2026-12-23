import type { HistoryPage } from "@core/generated/types";
import { copyPollMs, copyStaleMs } from "./copying";

const HOUR = 3_600_000;
const point = { t: 0, min: 1, avg: 1, max: 1 };
const series: HistoryPage["series"] = [
  { key: { metric: "cpu.total", labels: [] }, points: [point], hold_ms: 1000 },
];
const complete = { series, unsynced: [] };
const missing = { series, unsynced: [{ from_ms: 0, to_ms: HOUR }] };
const empty = { series: [], unsynced: [] };

it.each([
  ["no answer yet", undefined, true, false],
  ["a complete page", complete, true, false],
  ["a page missing a part, being sent", missing, true, 3_000],
  ["a page missing a part, from a host that is away", missing, false, 60_000],
  ["a page read before the first rows landed", empty, true, 3_000],
  ["a range with nothing recorded", empty, false, false],
])("reads %s again in time", (_, page, copying, ms) => {
  expect(copyPollMs(page, copying)).toBe(ms);
});

it("keeps a page fresh only once nothing is missing from it", () => {
  expect(copyStaleMs(missing, HOUR)).toBe(0);
  expect(copyStaleMs(missing, "static")).toBe(0);
  expect(copyStaleMs(empty, "static")).toBe(0);
  expect(copyStaleMs(complete, "static")).toBe("static");
  expect(copyStaleMs(undefined, HOUR)).toBe(HOUR);
});
