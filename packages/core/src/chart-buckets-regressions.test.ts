import { expect, it } from "vitest";
import { bucketCount, plainBucketMs } from "./chart-buckets";

it("keeps one interval when the window ratio underflows to zero", () => {
  expect(plainBucketMs(Number.MIN_VALUE, 1000)).toBe(1000);
});

it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY])(
  "bucketCount rejects bucketMs of %s",
  (bucketMs) => {
    const count = () => bucketCount(60_000, bucketMs);
    expect(count).toThrow(RangeError);
    expect(count).toThrow(/bucketMs/);
  }
);

it("bucketCount identifies an invalid window separately from the width", () => {
  const count = () => bucketCount(0, 1000);
  expect(count).toThrow(RangeError);
  expect(count).toThrow(/windowMs/);
});
