import { describe, expect, it } from "vitest";
import {
  bucketCount,
  MAX_CHART_POINTS,
  MIRROR_MAX_BARS,
  mirrorBucketMs,
  plainBucketMs,
} from "./chart-buckets";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

describe("plainBucketMs", () => {
  it("keeps the raw interval while the window fits the cap", () => {
    expect(plainBucketMs(15 * MIN, 1000)).toBe(1000);
    expect(plainBucketMs(20 * MIN, 1000)).toBe(1000);
  });

  it("widens to whole intervals once the window passes the cap", () => {
    expect(plainBucketMs(HOUR, 1000)).toBe(3000);
    expect(plainBucketMs(HOUR, 2000)).toBe(4000);
    expect(plainBucketMs(30 * MIN, 1000, 500)).toBe(4000);
  });

  it("honours a smaller cap for long history ranges", () => {
    expect(plainBucketMs(7 * DAY, 5000, 500)).toBe(1_210_000);
  });

  it("returns the interval for a window shorter than one interval", () => {
    expect(plainBucketMs(500, 1000)).toBe(1000);
  });

  it("keeps one interval when the window ratio underflows to zero", () => {
    expect(plainBucketMs(Number.MIN_VALUE, 1000)).toBe(1000);
  });

  it("defaults the cap to MAX_CHART_POINTS", () => {
    expect(MAX_CHART_POINTS).toBe(1200);
    expect(plainBucketMs(HOUR, 1000)).toBe(
      plainBucketMs(HOUR, 1000, MAX_CHART_POINTS)
    );
  });

  it.each([
    [0, 1000, 10],
    [-1, 1000, 10],
    [Number.NaN, 1000, 10],
    [HOUR, 0, 10],
    [HOUR, Number.POSITIVE_INFINITY, 10],
    [HOUR, 1000, 0],
  ])("rejects window %p, interval %p, cap %p", (w, i, c) => {
    expect(() => plainBucketMs(w, i, c)).toThrow(RangeError);
  });
});

describe("mirrorBucketMs", () => {
  it("draws one bar per sample for short windows", () => {
    expect(mirrorBucketMs(MIN, 1000)).toBe(1000);
  });

  it("keeps the desktop's widths (D-091)", () => {
    expect(mirrorBucketMs(30 * MIN, 1000)).toBe(15_000);
    expect(mirrorBucketMs(15 * MIN, 1000, 40)).toBe(23_000);
  });

  it("defaults to MIRROR_MAX_BARS", () => {
    expect(MIRROR_MAX_BARS).toBe(120);
    expect(mirrorBucketMs(HOUR, 1000)).toBe(30_000);
  });

  it.each([250, 1000, 5000, 60_000])(
    "never exceeds the bar cap at %i ms sampling",
    (intervalMs) => {
      for (const w of [5 * MIN, 15 * MIN, HOUR, 7 * DAY]) {
        const bucket = mirrorBucketMs(w, intervalMs);
        expect(bucketCount(w, bucket)).toBeLessThanOrEqual(MIRROR_MAX_BARS);
        expect(bucket % intervalMs).toBe(0);
      }
    }
  );

  it.each([
    [0, 1000, 10],
    [HOUR, -5, 10],
    [HOUR, 1000, 0],
  ])("rejects window %p, interval %p, bars %p", (w, i, b) => {
    expect(() => mirrorBucketMs(w, i, b)).toThrow(RangeError);
  });
});

describe("bucketCount", () => {
  it("rounds to the nearest whole bucket", () => {
    expect(bucketCount(30 * MIN, 15_000)).toBe(120);
    expect(bucketCount(15 * MIN, 23_000)).toBe(39);
  });

  it("is at least one", () => {
    expect(bucketCount(500, 10_000)).toBe(1);
  });

  it.each([0, Number.NaN])("rejects a bucket width of %s", (bucketMs) => {
    const count = () => bucketCount(60_000, bucketMs);
    expect(count).toThrow(RangeError);
    expect(count).toThrow(/bucketMs/);
  });

  it("identifies an invalid window separately from the width", () => {
    const count = () => bucketCount(0, 1000);
    expect(count).toThrow(RangeError);
    expect(count).toThrow(/windowMs/);
  });
});
