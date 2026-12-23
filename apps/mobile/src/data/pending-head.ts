import type { Gap, Module } from "@core/generated/types";
import { gapBands } from "@core/history-state";

/** Right-aligned series can start at different times. Keep every drawn value visible. */
export function firstValueMs(
  columns: readonly (readonly (number | null)[])[],
  endMs: number,
  bucketMs: number
) {
  // With no measured value the entire window is still pending.
  let first = Infinity;
  for (const values of columns) {
    const index = values.findIndex((value) => value !== null);
    if (index >= 0)
      first = Math.min(first, endMs - (values.length - 1 - index) * bucketMs);
  }
  return first;
}

/** The phone knows exactly which part is outstanding. Leave recorded gaps inside it intact. */
export function chartBands(
  fromMs: number,
  toMs: number,
  pendingUntil: number,
  gaps: readonly Gap[] = [],
  module?: Module,
  agent = false
) {
  return gapBands(gaps, fromMs, toMs, {
    ...(module && { module }),
    style: "duration",
    agent,
    copying: true,
    unsynced:
      pendingUntil > fromMs
        ? [{ from_ms: fromMs, to_ms: Math.min(toMs, pendingUntil) }]
        : [],
  });
}
