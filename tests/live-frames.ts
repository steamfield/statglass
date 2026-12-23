/**
 * Live-message builders for tests that drive the host store through the mock
 * transport (`transport.push`) or the reducer (`reduceLive`).
 */
import type { LiveMsg, MetricKind, SeriesKey } from "@core/generated/types";
import type { HostLive } from "@core/live-state";
import {
  createMockTransport,
  type MockTransportOptions,
} from "@core/mock-transport";
import { act, waitFor } from "@testing-library/react";
import { expect } from "vitest";
import { type HostStore, useHostStore } from "~/stores/host-store";

type Msg<K extends LiveMsg["kind"]> = Extract<LiveMsg, { kind: K }>;
export type FrameMsg = Msg<"frame">;
export type StatusMsg = Msg<"status">;
export type LayoutMsg = Msg<"layout">;

/** A sampling `status` at 1 s, running on an adapter; `over` replaces fields. */
export function statusMsg(over: Partial<Omit<StatusMsg, "kind">> = {}) {
  const msg: StatusMsg = {
    kind: "status",
    interval_ms: 1000,
    frame_period_ms: 1000,
    paused: false,
    display_idle: false,
    on_battery: false,
    performance: "off",
    power_source: "adapter",
    primary_iface: null,
    ...over,
  };
  return msg;
}

/** A `frame` on `layoutNo`; `held` defaults to `values`, `timeline` to 0. */
export function frameMsg(
  layoutNo: number,
  tsMs: number,
  values: (number | null)[],
  {
    held = values,
    timeline = 0,
  }: { held?: (number | null)[]; timeline?: number } = {}
): FrameMsg {
  return {
    kind: "frame",
    layout_no: layoutNo,
    timeline,
    ts_ms: tsMs,
    values,
    held,
  };
}

/** Layout `layoutNo` of `series`, every kind `gauge` unless `kinds` says otherwise. */
export function layoutMsg(
  layoutNo: number,
  series: SeriesKey[],
  kinds: MetricKind[] = series.map(() => "gauge")
): LayoutMsg {
  return { kind: "layout", layout_no: layoutNo, kinds, series };
}

/**
 * Push layout `layoutNo` of `series` (every kind `gauge` unless `kinds` says
 * otherwise) and return a pusher for frames on it. Each push runs in `act()`.
 */
export function pushLayout(
  transport: { push(msg: LiveMsg): void },
  layoutNo: number,
  series: SeriesKey[],
  {
    kinds = series.map(() => "gauge"),
    timeline = 0,
  }: { kinds?: MetricKind[]; timeline?: number } = {}
) {
  act(() => transport.push(layoutMsg(layoutNo, series, kinds)));
  return (tsMs: number, values: (number | null)[], held = values) =>
    act(() =>
      transport.push(frameMsg(layoutNo, tsMs, values, { held, timeline }))
    );
}

/**
 * The frame after the newest one in `state`: one second later, on its layout
 * and timeline, every series at its held value except `overrides`.
 */
export function nextFrame(
  state: HostLive,
  overrides: Record<string, number | null> = {}
): FrameMsg {
  const layoutNo = state.layoutNo;
  const layout = layoutNo === null ? undefined : state.layouts[layoutNo];
  if (layoutNo === null || !layout) throw new Error("no live layout");
  for (const k of Object.keys(overrides))
    if (!layout.index.has(k)) throw new Error(`${k} is not in the layout`);
  const values = layout.keys.map((k) =>
    k in overrides ? (overrides[k] ?? null) : (state.held[k] ?? null)
  );
  return frameMsg(layoutNo, (state.lastTsMs ?? 0) + 1000, values, {
    timeline: state.timeline ?? 0,
  });
}

/** Drive the sampler manually, with a fresh timestamp on every frame. */
export function tickingTransport(
  options: Omit<MockTransportOptions, "autoTick" | "now"> = {}
) {
  const intervalMs = options.intervalMs ?? 1000;
  let now = Date.now();
  const transport = createMockTransport({
    ...options,
    autoTick: false,
    now: () => now,
  });
  const tick = transport.tick;
  transport.tick = () => {
    now += intervalMs;
    tick();
  };
  return transport;
}

export function captureLiveStore() {
  let store: HostStore | undefined;
  return {
    Capture() {
      store = useHostStore();
      return null;
    },
    lastTsMs: () => store?.getState().lastTsMs ?? null,
  };
}

export async function expectIdleAcrossTicks(
  transport: { tick(): void },
  live: ReturnType<typeof captureLiveStore>,
  renders: () => number,
  ticks = 3
) {
  await waitFor(() => expect(live.lastTsMs()).not.toBeNull());
  const before = renders();
  for (let i = 0; i < ticks; i++) {
    const ts = live.lastTsMs() ?? 0;
    await act(async () => transport.tick());
    expect(live.lastTsMs()).toBeGreaterThan(ts);
    expect(renders()).toBe(before);
  }
}
