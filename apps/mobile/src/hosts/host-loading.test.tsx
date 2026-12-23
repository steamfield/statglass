import {
  PHONE_LAST_SEEN_MS,
  phoneCommandFailures,
} from "@core/mock/phone-errors";
import { NO_READINGS } from "@core/mock/remote-network-scenarios";
import { createMockTransport } from "@core/mock-transport";
import { hostKeys } from "@core/query-keys";
import { afterEach, beforeEach, expect, jest, test } from "@jest/globals";
import { mockAppState } from "@test/helpers/mock-app-state";
import { renderWithProviders } from "@test/render";
import { ExpoRoot, Stack } from "expo-router";
import {
  act,
  fireEvent,
  getMockContext,
  screen,
} from "expo-router/testing-library";
import { Dimensions } from "react-native";
import HostsRoute from "@/app/(hosts)/index";
import { useHostListUpdates } from "@/data/hosts";
import { HostRow } from "./host-row";

const now = new Date(2026, 10, 24, 14, 0).getTime();
const id = "remote-build";
const demo = () =>
  createMockTransport({
    scenarios: ["hosts-dashboard", "phone-sparkline-gap"],
    historyRows: 2,
    autoTick: false,
  });
type Demo = ReturnType<typeof demo>;
const advance = (ms: number) => act(() => jest.advanceTimersByTimeAsync(ms));
beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(now);
});
afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

const textAt = (fontScale: number) =>
  jest
    .spyOn(Dimensions, "get")
    .mockReturnValue({ width: 390, height: 844, scale: 3, fontScale });

async function mount(transport: Demo) {
  mockAppState();
  const host = (await transport.listHosts()).find((record) => record.id === id);
  if (!host) throw new Error("Missing build fixture");
  const context = getMockContext({
    index: function Row() {
      useHostListUpdates();
      return <HostRow host={host} needsPairing={false} onOpen={() => {}} />;
    },
  });
  return renderWithProviders(<ExpoRoot context={context} location="/" />, {
    transport,
    demo: true,
  });
}

/** Mounts the whole hosts list with only the build host left in it. */
async function mountList(transport: Demo) {
  const removed = (await transport.listHosts())
    .map((h) => h.id)
    .filter((host) => host !== id);
  const context = getMockContext({
    _layout: () => <Stack />,
    index: HostsRoute,
  });
  await renderWithProviders(<ExpoRoot context={context} location="/" />, {
    transport,
    demo: true,
    settings: { removed },
  });
  await screen.findByText("build");
  await fireEvent(screen.getByLabelText("Hosts list"), "viewableItemsChanged", {
    viewableItems: [{ key: id }],
  });
}

const row = () => screen.getByRole("button");
const plot = () => screen.getByRole("image");
const readings = () => screen.getByTestId("host-readings");
const live =
  /^build, Linux, Live, CPU 18%, Memory 42%, Load 0\.72 of 8 cores, Mem pressure Some 0\.12%, Disk 56% 220 GB free, Network ↓ 1\.3 MB\/s ↑ 148 KB\/s, CPU history/;
const held = /^Reconnecting · last reading .+ ago$/;
const attention =
  "Needs attention · StatGlass agent isn’t running · Retrying at 14:05";

async function fail(transport: Demo, attempt: number) {
  await act(() =>
    transport.pushRemoteStatus(id, {
      state: "connecting",
      failure_kind: "agent_not_running",
      error: `Connection failed ${attempt}`,
      last_seen_ms: PHONE_LAST_SEEN_MS,
      attempt,
      next_attempt_ms: now + 300_000,
      clock_offset_ms: 0,
    })
  );
  await advance(10);
}

async function reconnect(transport: Demo) {
  await act(() =>
    transport.pushRemoteStatus(id, {
      state: "connected",
      failure_kind: null,
      error: null,
      attempt: 0,
      next_attempt_ms: null,
    })
  );
  await advance(10);
}

function fullReadings() {
  expect(readings()).toHaveStyle({ opacity: 1 });
  expect(plot()).toHaveAccessibleName(
    "CPU history over the last 15 minutes, gaps in history"
  );
  for (const value of [
    "18%",
    "42%",
    "0.72 of 8 cores",
    "Some 0.12%",
    "56% 220 GB free",
    "↓ 1.3 MB/s ↑ 148 KB/s",
  ])
    expect(screen.getByText(value)).toBeOnTheScreen();
}

test("two failed dials keep the whole row until the third, then a new sample restores it", async () => {
  const transport = demo();
  const subscription = jest.spyOn(transport, "subscribeLive");
  await mount(transport);
  await screen.findByRole("button", { name: live });
  fullReadings();
  await fail(transport, 1);
  expect(screen.getByText(held)).toBeOnTheScreen();
  fullReadings();
  await fail(transport, 2);
  fullReadings();
  await fail(transport, 3);
  expect(row()).toHaveAccessibleName(`build, Linux, ${attention}`);
  expect(readings()).toHaveStyle({ opacity: 0.5 });
  expect(plot()).toHaveAccessibleName(
    "CPU history over the last 15 minutes, no readings"
  );
  expect(screen.queryByText("18%")).toBeNull();
  transport.failNext("hostVitals", phoneCommandFailures.retryNetwork);
  transport.failNext("hostHistory", phoneCommandFailures.retryNetwork);
  await reconnect(transport);
  expect(readings()).toHaveStyle({ opacity: 0.5 });
  // tick() advances the local mock only. Feed the remote's current receiver.
  const receive = subscription.mock.lastCall?.[1];
  if (!receive) throw new Error("Expected a remote subscription");
  await act(() => {
    receive({
      kind: "layout",
      layout_no: 77,
      series: [{ metric: "cpu.total", labels: [] }],
      kinds: ["gauge"],
    });
    receive({
      kind: "frame",
      layout_no: 77,
      timeline: 1,
      ts_ms: now,
      held: [37],
      values: [37],
    });
  });
  await screen.findByText("Live");
  expect(readings()).toHaveStyle({ opacity: 1 });
  expect(screen.getByText("37%")).toBeOnTheScreen();
  expect(screen.queryByText("0.72 of 8 cores")).toBeNull();
  expect(plot()).toHaveAccessibleName(
    "CPU history over the last 15 minutes, loading"
  );
  await advance(1100);
  expect(plot()).toHaveAccessibleName(
    "CPU history over the last 15 minutes, gaps in history"
  );
  expect(row()).toHaveAccessibleName(
    /^build, Linux, Live, CPU 37%, Memory —, Load 0\.72 of 8 cores/
  );
});

test("recovery inside grace holds the plot and grid through both new reads", async () => {
  const transport = demo();
  await mount(transport);
  await screen.findByRole("button", { name: live });
  await fail(transport, 1);
  fullReadings();
  transport.failNext("hostVitals", phoneCommandFailures.retryNetwork);
  transport.failNext("hostHistory", phoneCommandFailures.retryNetwork);
  await reconnect(transport);
  fullReadings();
  await advance(1100);
  expect(row()).toHaveAccessibleName(live);
  await fail(transport, 1);
  fullReadings();
});

test("a stopped cadence before the disconnect event and a failed first poll after redial keep the row", async () => {
  const transport = demo();
  const subscription = jest.spyOn(transport, "subscribeLive");
  await mount(transport);
  await screen.findByRole("button", { name: live });
  const receive = subscription.mock.lastCall?.[1];
  if (!receive) throw new Error("Missing stream");
  await act(() =>
    receive({
      kind: "status",
      frame_period_ms: 0,
      interval_ms: 0,
      paused: false,
      display_idle: false,
      on_battery: false,
      performance: "off",
      power_source: "adapter",
      primary_iface: null,
    })
  );
  fullReadings();
  await fail(transport, 1);
  transport.failNext("hostVitals", phoneCommandFailures.retryNetwork);
  transport.failNext("hostVitals", phoneCommandFailures.retryNetwork);
  await reconnect(transport);
  await advance(1100);
  fullReadings();
});

test("refresh and a brief background leave the latest compact frame and its deadline intact", async () => {
  const transport = demo();
  const subscription = jest.spyOn(transport, "subscribeLive");
  const appState = mockAppState();
  await mountList(transport);
  await screen.findByRole("button", { name: live });
  const receive = subscription.mock.lastCall?.[1];
  if (!receive) throw new Error("Missing stream");
  await act(() => {
    receive({
      kind: "layout",
      layout_no: 1,
      series: [{ metric: "cpu.total", labels: [] }],
      kinds: ["gauge"],
    });
    receive({
      kind: "frame",
      layout_no: 1,
      timeline: 1,
      ts_ms: now,
      held: [49],
      values: [49],
    });
  });
  await advance(5000);
  expect(screen.getByText("49%")).toBeOnTheScreen();
  const control = screen.container.queryAll(
    (node) => node.type === "RCTRefreshControl"
  )[0];
  if (!control) throw new Error("Missing refresh control");
  await fireEvent(control, "refresh");
  expect(screen.getByText("49%")).toBeOnTheScreen();
  await appState("background");
  await act(() =>
    transport.pushRemoteStatus(id, {
      state: "offline",
      demand: null,
      failure_kind: null,
      error: null,
    })
  );
  await advance(5000);
  await appState("active");
  await act(() =>
    transport.pushRemoteStatus(id, {
      state: "connecting",
      demand: "compact",
      dialing: true,
    })
  );
  await advance(10);
  expect(screen.getByText("49%")).toBeOnTheScreen();
  expect(readings()).toHaveStyle({ opacity: 1 });
  expect(plot()).toHaveAccessibleName(/gaps in history$/);
  await advance(5000);
  expect(readings()).toHaveStyle({ opacity: 0.5 });
  expect(screen.getByText(held)).toBeOnTheScreen();
});

test("a native empty reply before the first new frame keeps the last vitals", async () => {
  const transport = demo();
  await mount(transport);
  await screen.findByRole("button", { name: live });
  await fail(transport, 1);
  transport.pushRemoteStatus(id, {
    vitals: { ...NO_READINGS, cores: null, as_of_ms: now },
  });
  await reconnect(transport);
  await advance(100);
  fullReadings();
  expect(screen.getByText("Reconnecting")).toBeOnTheScreen();
});

test("failed polls without cached vitals still exhaust grace after redial", async () => {
  const transport = demo();
  const { client } = await mount(transport);
  await screen.findByRole("button", { name: live });
  await fail(transport, 1);
  for (let i = 0; i < 6; i++)
    transport.failNext("hostVitals", phoneCommandFailures.retryNetwork);
  await reconnect(transport);
  await advance(1100);
  for (let i = 0; i < 2; i++) {
    fullReadings();
    await act(async () => {
      const read = client.invalidateQueries({ queryKey: hostKeys.vitals(id) });
      await jest.advanceTimersByTimeAsync(1100);
      await read;
    });
  }
  expect(screen.getByText(/^Vitals unavailable/)).toBeOnTheScreen();
  expect(screen.queryByText("0.72 of 8 cores")).toBeNull();
});

test("a failed history read after redial leaves the whole plot in place", async () => {
  const transport = demo();
  await mount(transport);
  await screen.findByRole("button", { name: live });
  await fail(transport, 1);
  transport.failNext("hostHistory", phoneCommandFailures.retryNetwork);
  transport.failNext("hostHistory", phoneCommandFailures.retryNetwork);
  await reconnect(transport);
  await advance(1100);
  fullReadings();
});

function sendCpu(
  receive: Parameters<Demo["subscribeLive"]>[1] | undefined,
  ts_ms: number,
  value: number
) {
  if (!receive) throw new Error("Expected a remote subscription");
  return act(() => {
    receive({
      kind: "layout",
      layout_no: 77,
      series: [{ metric: "cpu.total", labels: [] }],
      kinds: ["gauge"],
    });
    receive({
      kind: "frame",
      layout_no: 77,
      timeline: 1,
      ts_ms,
      held: [value],
      values: [value],
    });
  });
}

test("a status-only redial cannot relabel a held frame as live", async () => {
  const transport = demo();
  const subscription = jest.spyOn(transport, "subscribeLive");
  await mount(transport);
  await screen.findByRole("button", { name: live });
  await sendCpu(subscription.mock.lastCall?.[1], now, 37);
  await fail(transport, 1);
  await reconnect(transport);
  await advance(100);
  expect(row()).toHaveAccessibleName(
    /^build, Linux, Reconnecting, CPU 37%, Memory —, Load 0.72/
  );
  expect(readings()).toHaveStyle({ opacity: 1 });
  await sendCpu(subscription.mock.lastCall?.[1], now + 5000, 42);
  expect(row()).toHaveAccessibleName(
    /^build, Linux, Live, CPU 42%, Memory —, Load 0.72/
  );
});

test("a dropped row ages its last frame in the host's clock and keeps VoiceOver's label still", async () => {
  const transport = demo();
  const clockAheadMs = 120_000;
  transport.pushRemoteStatus(id, { clock_offset_ms: clockAheadMs });
  const subscription = jest.spyOn(transport, "subscribeLive");
  await mount(transport);
  await screen.findByRole("button", { name: live });
  await sendCpu(subscription.mock.lastCall?.[1], now + clockAheadMs, 37);
  await act(() =>
    transport.pushRemoteStatus(id, { state: "connecting", dialing: true })
  );
  for (const second of [1, 2, 3]) {
    await advance(1000);
    expect(
      screen.getByText(`Reconnecting · last reading ${second} s ago`)
    ).toBeOnTheScreen();
    expect(row()).toHaveAccessibleName(
      /^build, Linux, Reconnecting, CPU 37%, Memory —, Load 0\.72/
    );
  }
  expect(readings()).toHaveStyle({ opacity: 1 });
});

test("at the largest Dynamic Type size the status wraps and the row grows for it", async () => {
  textAt(3.12);
  const transport = demo();
  await mount(transport);
  await screen.findByRole("button", { name: live });
  await fireEvent(row(), "layout", {
    nativeEvent: { layout: { width: 362, height: 900 } },
  });
  await fail(transport, 1);
  expect(screen.getByText(held).props.numberOfLines).toBeUndefined();
  expect(row()).toHaveStyle({ minHeight: 900 });
  expect(row()).not.toHaveStyle({ height: 900 });
});

test("a Linux row names the agent in its gaps", async () => {
  const transport = demo();
  const hostHistory = transport.hostHistory.bind(transport);
  jest.spyOn(transport, "hostHistory").mockImplementation(async (request) => {
    const reply = await hostHistory(request);
    if (reply.status === "error") return reply;
    const stopped = {
      start_ms: now - 10 * 60_000,
      end_ms: now - 5 * 60_000,
      module: null,
      reason: "app_not_running",
    } as const;
    return { status: "ok", data: { ...reply.data, gaps: [stopped] } };
  });
  mockAppState();
  await mountList(transport);
  await screen.findByRole("button", { name: live });
  await fireEvent(plot(), "layout", {
    nativeEvent: { layout: { width: 300, height: 72 } },
  });
  expect(
    screen.getByLabelText("Agent wasn’t running", {
      includeHiddenElements: true,
    })
  ).toBeOnTheScreen();
});

test("stale readings keep their visible timestamp even with a subscription error", async () => {
  const transport = demo();
  const subscription = jest.spyOn(transport, "subscribeLive");
  await mount(transport);
  await screen.findByRole("button", { name: live });
  await sendCpu(subscription.mock.lastCall?.[1], now, 37);
  await fail(transport, 3);
  transport.failNext("subscribeLive", phoneCommandFailures.revokedKey);
  await reconnect(transport);
  await advance(100);
  expect(row()).toHaveAccessibleName(
    /Last update 14:00, CPU 37%, Memory —, Live summaries unavailable/
  );
  expect(screen.getByText("Last update 14:00")).toBeOnTheScreen();
});

test("a successful poll resets the streak of failed vitals polls", async () => {
  const transport = demo();
  const { client } = await mount(transport);
  await screen.findByRole("button", { name: live });
  const poll = async (fail: boolean) => {
    if (fail) {
      transport.failNext("hostVitals", phoneCommandFailures.retryNetwork);
      transport.failNext("hostVitals", phoneCommandFailures.retryNetwork);
    }
    await act(async () => {
      const read = client.invalidateQueries({ queryKey: hostKeys.vitals(id) });
      await jest.advanceTimersByTimeAsync(1100);
      await read;
    });
  };
  for (const failed of [true, true, false, true, true]) {
    await poll(failed);
    expect(row()).toHaveAccessibleName(live);
    fullReadings();
  }
  await poll(true);
  expect(screen.getByText(/^Vitals unavailable/)).toBeOnTheScreen();
  expect(screen.queryByText("0.72 of 8 cores")).toBeNull();
  await poll(false);
  fullReadings();
});

test("pending status reserves the whole card through connecting, live, retry, long warning and offline", async () => {
  textAt(1);
  const transport = demo();
  transport.pushRemoteStatus(id, { state: "connecting", last_seen_ms: null });
  transport.failNext("listRemoteHosts", phoneCommandFailures.statusEndpoint);
  await mount(transport);
  await screen.findByText("Loading status…");
  // Jest has no Yoga. Supply the native first measurement, then read the
  // actual slot and text bounds sent back to the platform in every state.
  await fireEvent(row(), "layout", {
    nativeEvent: { layout: { width: 362, height: 316 } },
  });
  function checkSlot(label: string | RegExp) {
    expect(row()).toHaveStyle({ height: 316 });
    expect(screen.getByText(label).props.numberOfLines).toBe(1);
    expect(plot()).toHaveStyle({ height: 72 });
    for (const field of [
      "CPU",
      "Memory",
      "Load",
      "Mem pressure",
      "Disk",
      "Network",
    ])
      expect(screen.getByText(field)).toBeOnTheScreen();
  }
  checkSlot("Loading status…");
  await advance(1100);
  checkSlot("Connecting");
  await reconnect(transport);
  await screen.findByRole("button", { name: live });
  checkSlot("Live");
  await fail(transport, 1);
  checkSlot(held);
  await fail(transport, 3);
  checkSlot(attention);
  await act(() =>
    transport.pushRemoteStatus(id, {
      state: "offline",
      failure_kind: null,
      next_attempt_ms: null,
    })
  );
  await screen.findByText("Offline since 14:02");
  checkSlot("Offline since 14:02");
});

test("a host that never connects stops loading after three missed periods", async () => {
  const transport = demo();
  transport.pushRemoteStatus(id, { state: "connecting", last_seen_ms: null });
  await mount(transport);
  await screen.findByText("Connecting");
  await advance(10000);
  expect(plot()).toHaveAccessibleName(/, loading$/);
  await advance(5000);
  expect(plot()).toHaveAccessibleName(/, no readings$/);
  expect(readings()).toHaveStyle({ opacity: 0.5 });
  expect(row()).toHaveAccessibleName("build, Linux, Connecting");
});

test.each(["missing", "failed"])(
  "%s status keeps its fallback and full row",
  async (kind) => {
    const transport = demo();
    if (kind === "missing")
      jest.spyOn(transport, "listRemoteHosts").mockResolvedValue([]);
    else {
      transport.failNext(
        "listRemoteHosts",
        phoneCommandFailures.statusEndpoint
      );
      transport.failNext(
        "listRemoteHosts",
        phoneCommandFailures.statusEndpoint
      );
    }
    await mount(transport);
    await screen.findByText("Status unavailable", {}, { timeout: 2000 });
    expect(row()).toHaveAccessibleName(
      kind === "missing"
        ? "build, Linux, Status unavailable"
        : "build, Linux, Status unavailable, Status endpoint unavailable."
    );
    expect(plot()).toHaveStyle({ height: 72 });
    expect(screen.getByText("Network")).toBeOnTheScreen();
  }
);

test("the range precedes Settings in the hosts header", async () => {
  mockAppState();
  const context = getMockContext({
    _layout: () => <Stack />,
    index: HostsRoute,
  });
  await renderWithProviders(<ExpoRoot context={context} location="/" />, {
    transport: demo(),
    demo: true,
  });
  await screen.findByRole("button", { name: "Settings" });
  const controls = screen.container.queryAll((node) =>
    ["History range", "Settings"].includes(node.props.accessibilityLabel)
  );
  expect(controls.map((control) => control.props.accessibilityLabel)).toEqual([
    "History range",
    "Settings",
  ]);
});
