/** Host row readings, plot geometry and the grouped VoiceOver announcement. */
import { MOCK_HOST_ID } from "@core/mock/fixtures";
import {
  PHONE_LAST_SEEN_MS,
  phoneCommandFailures,
} from "@core/mock/phone-errors";
import { createMockTransport } from "@core/mock-transport";
import { hostKeys } from "@core/query-keys";
import { unwrap } from "@core/transport";
import { afterEach, beforeEach, expect, jest, test } from "@jest/globals";
import { mockAppState } from "@test/helpers/mock-app-state";
import { renderWithProviders } from "@test/render";
import { ExpoRoot } from "expo-router";
import { act, getMockContext, screen } from "expo-router/testing-library";
import { Dimensions } from "react-native";
import { useHostListUpdates } from "@/data/hosts";
import { HostRow } from "@/hosts/host-row";

const NOW = new Date(2026, 10, 24, 14, 0).getTime();
const MISSING_READINGS =
  "CPU —, Memory —, Load —, Mem pressure —, Disk —, Network —";
const NETWORK = "↓ 1.3 MB/s ↑ 148 KB/s";
const hidden = { includeHiddenElements: true };
const originalWindow = Dimensions.get("window");
const originalScreen = Dimensions.get("screen");
const phone = { width: 390, height: 844, scale: 3, fontScale: 1 };

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(NOW);
  mockAppState();
  Dimensions.set({ window: phone });
});

afterEach(() => {
  Dimensions.set({ window: originalWindow, screen: originalScreen });
  jest.useRealTimers();
});

function demo() {
  return createMockTransport({
    scenarios: ["hosts-dashboard", "phone-sparkline-gap"],
    historyRows: 2,
    autoTick: false,
  });
}

async function renderRow(
  transport: ReturnType<typeof demo>,
  id: string,
  needsPairing = false
) {
  const host = (await transport.listHosts()).find((item) => item.id === id);
  if (!host) throw new Error(`Missing mock host ${id}`);
  const context = getMockContext({
    index: function RowScreen() {
      useHostListUpdates();
      return (
        <HostRow host={host} needsPairing={needsPairing} onOpen={() => {}} />
      );
    },
  });
  const { client } = await renderWithProviders(
    <ExpoRoot context={context} location="/" />,
    {
      transport,
      demo: !needsPairing,
    }
  );
  return { host, client };
}

test("a live demo row shows the disk warning, meter and readings in VoiceOver order", async () => {
  await renderRow(demo(), "remote-nas");
  const chart = await screen.findByRole("image", {
    name: /^CPU history(?!.*loading)/,
  });
  const row = screen.getByRole("button");
  expect(row).toHaveAccessibleName(
    /^nas, Linux, Live, Disk 93%, CPU 18%, Memory 42%, Load 0\.72 of 8 cores, Mem pressure Some 0\.12%, Disk 93% 35\.0 GB free, Network ↓ 1\.3 MB\/s ↑ 148 KB\/s, CPU history over the last .+/
  );
  for (const text of [
    "Disk 93%",
    "CPU",
    "18%",
    "Memory",
    "42%",
    "Load",
    "0.72 of 8 cores",
    "Mem pressure",
    "Some 0.12%",
    "Disk",
    "93% 35.0 GB free",
    "Network",
    NETWORK,
  ]) {
    expect(screen.getByText(text)).toBeOnTheScreen();
  }
  expect(screen.getByTestId("meter-fill", hidden)).toHaveStyle({
    width: "42%",
  });
  // The memory label and value sit above a bar that spans the row.
  expect(screen.getByTestId("inline-bar-layout")).toHaveStyle({
    flexDirection: "column",
  });
  expect(chart).toHaveStyle({ height: 72 });
  expect(
    screen.queryByRole("image", {
      name: /^(Network|Memory) history/,
      ...hidden,
    })
  ).toBeNull();
});

test("going offline keeps the empty lanes, dropping readings, disk warning and CPU samples", async () => {
  const transport = demo();
  const { client, host } = await renderRow(transport, "remote-nas");
  const previous = await unwrap(transport.hostVitals(host.id));
  await screen.findByText("Disk 93%");
  await act(() =>
    transport.pushRemoteStatus("remote-nas", {
      state: "offline",
      last_seen_ms: PHONE_LAST_SEEN_MS,
    })
  );
  const row = await screen.findByRole("button", {
    name: "nas, Linux, Offline since 14:02",
  });
  const offline =
    "nasLinuxOffline since 14:02CPU—−15m−8mnowMemory—Load—Mem pressure—Disk—Network—";
  expect(row).toHaveTextContent(offline, { exact: true });
  expect(screen.queryByText("Disk 93%")).toBeNull();
  expect(screen.getByRole("image", hidden)).toHaveAccessibleName(
    "CPU history over the last 15 minutes, no readings"
  );
  expect(screen.queryByTestId("meter-fill", hidden)).toBeNull();
  // A late cache update must not put readings back on the disconnected row.
  await act(async () => {
    client.setQueryData(hostKeys.vitals(host.id), previous);
    await jest.advanceTimersByTimeAsync(0);
  });
  expect(screen.getByRole("button")).toHaveAccessibleName(
    "nas, Linux, Offline since 14:02"
  );
  expect(screen.getByRole("button")).toHaveTextContent(offline, {
    exact: true,
  });
});

test("a host needing pairing keeps empty lanes and speaks only the status", async () => {
  await renderRow(demo(), "remote-build", true);
  expect(
    await screen.findByRole("button", {
      name: "build, Linux, Needs pairing",
    })
  ).toHaveTextContent(
    "buildLinuxNeeds pairingCPU—−15m−8mnowMemory—Load—Mem pressure—Disk—Network—",
    { exact: true }
  );
});

test("the local CPU plot stays 72 points tall from loading through history", async () => {
  const transport = demo();
  transport.failNext("hostHistory", phoneCommandFailures.retryNetwork);
  await renderRow(transport, MOCK_HOST_ID);
  const loading = await screen.findByRole("image", {
    name: /^CPU history.*, loading$/,
  });
  expect(loading).toHaveStyle({ height: 72 });
  expect(screen.getByRole("button")).toHaveAccessibleName(
    `MacBook Pro, macOS, Live, CPU 18%, Memory 42%, Load 2.40 of 14 cores, Mem pressure Normal, Disk 56% 220 GB free, Network ${NETWORK}`
  );
  // The loading plot shows from the first render, so the failed read's retry delay still has to pass.
  expect(
    await screen.findByRole(
      "image",
      { name: /^CPU history(?!.*loading)/ },
      { timeout: 5000 }
    )
  ).toHaveStyle({ height: 72 });
});

test("a compact frame replaces only CPU, memory and network, retaining local context", async () => {
  const transport = demo();
  const { host } = await renderRow(transport, MOCK_HOST_ID);
  await screen.findByRole("image", { name: /^CPU history(?!.*loading)/ });
  await act(() => {
    transport.push({
      kind: "layout",
      layout_no: 99,
      series: ["cpu.total", "mem.used", "net.rx_total", "net.tx_total"].map(
        (metric) => ({ metric, labels: [] })
      ),
      kinds: ["gauge", "gauge", "gauge", "gauge"],
    });
    transport.push({
      kind: "frame",
      layout_no: 99,
      timeline: 1,
      ts_ms: NOW,
      values: [],
      held: [37, host.info.mem_total_bytes / 4, 100, 200],
    });
  });
  expect(screen.getByRole("button")).toHaveAccessibleName(
    /^MacBook Pro, macOS, Live, CPU 37%, Memory 25%, Load 2\.40 of 14 cores, Mem pressure Normal, Disk 56% 220 GB free, Network ↓ 100 B\/s ↑ 200 B\/s, CPU history/
  );
  expect(screen.getByTestId("meter-fill", hidden)).toHaveStyle({
    width: "25%",
  });
  expect(
    screen.queryByRole("image", { name: /^Network history/, ...hidden })
  ).toBeNull();
});

test("absent vitals stay blank until the local query succeeds", async () => {
  const transport = demo();
  transport.failNext("hostVitals", phoneCommandFailures.retryNetwork);
  await renderRow(transport, MOCK_HOST_ID);
  await screen.findByRole("image", { name: /^CPU history(?!.*loading)/ });
  expect(screen.getByRole("button")).toHaveAccessibleName(
    new RegExp(`^MacBook Pro, macOS, Live, ${MISSING_READINGS}, CPU history`)
  );
  await act(() => jest.advanceTimersByTimeAsync(1000));
  expect(await screen.findByText("2.40 of 14 cores")).toBeOnTheScreen();
});

test("accessibility text keeps both rates and disk free with zero capacity and no pressure", async () => {
  Dimensions.set({ window: { ...phone, fontScale: 2.35 } });
  const transport = demo();
  const vitals = await unwrap(transport.hostVitals("remote-build"));
  transport.pushRemoteStatus("remote-build", {
    vitals: { ...vitals, disk_total_bytes: 0, memory_pressure: null },
  });
  await renderRow(transport, "remote-build");
  expect(await screen.findByText("— 220 GB free")).toBeOnTheScreen();
  expect(screen.getByText(NETWORK)).toBeOnTheScreen();
  expect(screen.getByTestId("inline-bar-layout")).toHaveStyle({
    flexDirection: "column",
  });
  expect(screen.getByRole("button")).toHaveAccessibleName(
    /Load 0\.72 of 8 cores, Mem pressure —, Disk — 220 GB free, Network ↓ 1\.3 MB\/s ↑ 148 KB\/s/
  );
});

test.each([
  [2, true, "Critical memory pressure", "critical"],
  [1, true, "Disk 93%", "warning"],
  [1, false, "Memory pressure warning", "warning"],
] as const)(
  "pressure level %i and disk low %s promote only the highest priority exception",
  async (level, disk_low, headline, glyph) => {
    const transport = demo();
    const vitals = await unwrap(transport.hostVitals("remote-nas"));
    transport.pushRemoteStatus("remote-nas", {
      vitals: {
        ...vitals,
        memory_pressure: { kind: "level", level },
        disk_low,
      },
    });
    await renderRow(transport, "remote-nas");
    expect(await screen.findByText(headline)).toBeOnTheScreen();
    expect(screen.getByTestId(`status-${glyph}`, hidden)).toBeOnTheScreen();
    expect(screen.getByRole("button")).toHaveAccessibleName(
      new RegExp(
        `^nas, Linux, Live, ${headline}, CPU 18%, Memory 42%, Load 0.72 of 8 cores, Mem pressure ${level === 2 ? "Critical" : "Warn"}, Disk 93% 35.0 GB free${level === 2 ? ", Low disk space" : ""}, Network`
      )
    );
    expect(
      screen
        .queryAllByText(
          /^(Critical memory pressure|Memory pressure warning|Disk 93%)$/
        )
        .map((node) => node.props.children)
    ).toEqual([headline]);
  }
);

test("a silent summary keeps only the labeled frame for thirty seconds from receipt, even after a duplicate", async () => {
  const transport = demo();
  const { host } = await renderRow(transport, MOCK_HOST_ID);
  await screen.findByRole("image", { name: /^CPU history(?!.*loading)/ });
  const frame = {
    kind: "frame" as const,
    layout_no: 99,
    timeline: 1,
    ts_ms: NOW,
    values: [],
    held: [37, host.info.mem_total_bytes / 4, 100, 200],
  };
  await act(() => {
    transport.push({
      kind: "layout",
      layout_no: 99,
      series: ["cpu.total", "mem.used", "net.rx_total", "net.tx_total"].map(
        (metric) => ({ metric, labels: [] })
      ),
      kinds: ["gauge", "gauge", "gauge", "gauge"],
    });
    transport.push(frame);
  });
  expect(screen.getByText("37%")).toBeOnTheScreen();
  await act(() => jest.advanceTimersByTimeAsync(15_000));
  const historical =
    "MacBook Pro, macOS, Reconnecting, Last update 14:00, CPU 37%, Memory 25%";
  expect(screen.getByRole("button")).toHaveAccessibleName(historical);
  expect(screen.getByText("Last update 14:00")).toBeOnTheScreen();
  expect(screen.queryByText("2.40 of 14 cores")).toBeNull();
  await act(() => transport.push({ ...frame, held: [99, null, null, null] }));
  await act(() => jest.advanceTimersByTimeAsync(14_999));
  expect(screen.getByRole("button")).toHaveAccessibleName(historical);
  await act(() => jest.advanceTimersByTimeAsync(1));
  expect(screen.getByRole("button")).toHaveAccessibleName(
    "MacBook Pro, macOS, Reconnecting, CPU —, Memory —"
  );
  expect(screen.queryByText("37%")).toBeNull();
  await act(() =>
    transport.push({
      ...frame,
      ts_ms: NOW + 31000,
      held: [0, null, null, null],
    })
  );
  expect(screen.getByRole("button")).toHaveAccessibleName(
    /^MacBook Pro, macOS, Live, CPU 0%, Memory —/
  );
});

test("a status-only reconnect cannot revive the last summary or its disk warning", async () => {
  const transport = demo();
  const subscribe = jest.spyOn(transport, "subscribeLive");
  const { host } = await renderRow(transport, "remote-nas");
  await screen.findByText("Disk 93%");
  await screen.findByRole("image", { name: /^CPU history(?!.*loading)/ });
  const receive = subscribe.mock.calls.find(([id]) => id === host.id)?.[1];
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
      ts_ms: NOW,
      values: [37],
      held: [37],
    });
  });
  expect(screen.getByText("37%")).toBeOnTheScreen();
  await act(() =>
    transport.pushRemoteStatus(host.id, {
      state: "connecting",
      dialing: true,
      attempt: 3,
    })
  );
  await screen.findByText(/^Last update /);
  expect(screen.queryByText("Disk 93%")).toBeNull();
  await act(() =>
    transport.pushRemoteStatus(host.id, { state: "connected", dialing: false })
  );
  await act(() => jest.advanceTimersByTimeAsync(100));
  expect(screen.getByRole("button")).toHaveAccessibleName(
    /^nas, Linux, Reconnecting, Last update /
  );
  await act(() => transport.pushRemoteStatus(host.id, { state: "disabled" }));
  expect(
    await screen.findByRole("button", { name: "nas, Linux, Connection off" })
  ).toBeOnTheScreen();
  expect(screen.queryByText(/^Last update /)).toBeNull();
});

test("normal pressure stays neutral at high memory use and a failed summary field never falls back to polling", async () => {
  const transport = demo();
  const vitals = await unwrap(transport.hostVitals("remote-build"));
  transport.pushRemoteStatus("remote-build", {
    vitals: {
      ...vitals,
      memory_pct: 96,
      memory_pressure: { kind: "level", level: 0 },
      disk_low: false,
    },
  });
  const subscribe = jest.spyOn(transport, "subscribeLive");
  await renderRow(transport, "remote-build");
  await screen.findByRole("image", { name: /^CPU history(?!.*loading)/ });
  expect(screen.getByRole("button")).toHaveAccessibleName(
    /^build, Linux, Live, CPU 18%, Memory 96%, Load 0.72 of 8 cores, Mem pressure Normal/
  );
  expect(screen.queryByTestId("status-warning", hidden)).toBeNull();
  const receive = subscribe.mock.calls.find(
    ([id]) => id === "remote-build"
  )?.[1];
  if (!receive) throw new Error("Expected a remote subscription");
  await act(() => {
    receive({
      kind: "layout",
      layout_no: 77,
      series: [
        { metric: "cpu.total", labels: [] },
        { metric: "mem.used", labels: [] },
      ],
      kinds: ["gauge", "gauge"],
    });
    receive({
      kind: "frame",
      layout_no: 77,
      timeline: 1,
      ts_ms: NOW,
      values: [72, null],
      held: [72, null],
    });
  });
  await act(() => jest.advanceTimersByTimeAsync(15_000));
  expect(screen.getByRole("button")).toHaveAccessibleName(
    "build, Linux, Reconnecting, Last update 14:00, CPU 72%, Memory —"
  );
});

test.each(["paused", "display_idle"])(
  "a %s summary waits for a new frame on resume",
  async (reason) => {
    const transport = demo();
    await renderRow(transport, MOCK_HOST_ID);
    await screen.findByRole("image", { name: /^CPU history(?!.*loading)/ });
    const status = (paused: boolean) =>
      act(() =>
        transport.push({
          kind: "status",
          interval_ms: 1000,
          frame_period_ms: 1000,
          paused: paused && reason === "paused",
          display_idle: paused && reason === "display_idle",
          on_battery: false,
          performance: "off",
          power_source: "adapter",
          primary_iface: null,
        })
      );
    const send = (ts_ms: number) =>
      act(() => {
        transport.push({
          kind: "layout",
          layout_no: 77,
          series: [{ metric: "cpu.total", labels: [] }],
          kinds: ["gauge"],
        });
        transport.push({
          kind: "frame",
          layout_no: 77,
          timeline: 1,
          ts_ms,
          held: [37],
          values: [37],
        });
      });
    await send(NOW);
    expect(screen.getByText("37%")).toBeOnTheScreen();
    await status(true);
    expect(
      screen.getByText(reason === "paused" ? "Paused" : "Display asleep")
    ).toBeOnTheScreen();
    await status(false);
    await send(NOW);
    expect(screen.getByRole("button")).toHaveAccessibleName(
      "MacBook Pro, macOS, Reconnecting, CPU —, Memory —"
    );
    await send(NOW + 1000);
    expect(screen.getByRole("button")).toHaveAccessibleName(
      /^MacBook Pro, macOS, Live, CPU 37%, Memory —/
    );
  }
);
