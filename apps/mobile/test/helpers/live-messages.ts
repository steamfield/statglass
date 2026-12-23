import type { LiveMsg, LiveStatus } from "@core/generated/types";

export function statusMessage(
  intervalMs = 1000,
  overrides: Partial<LiveStatus> = {}
): Extract<LiveMsg, { kind: "status" }> {
  return {
    kind: "status",
    interval_ms: intervalMs,
    frame_period_ms: intervalMs,
    paused: false,
    display_idle: false,
    on_battery: false,
    performance: "off",
    power_source: "adapter",
    primary_iface: null,
    ...overrides,
  };
}

export function cpuFrame(
  layout_no: number,
  timeline: number,
  ts_ms: number,
  value: number
): Extract<LiveMsg, { kind: "frame" }> {
  return {
    kind: "frame",
    layout_no,
    timeline,
    ts_ms,
    values: [value],
    held: [value],
  };
}
