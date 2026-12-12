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

test("going offline collapses the row to its status line, dropping readings, disk warning and CPU plot", async () => {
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
  // The Mac card shows its reconnect panel instead of metrics here.
  const row = await screen.findByRole("button", {
    name: "nas, Linux, Offline since 14:02",
  });
  expect(row).toHaveTextContent("nasOffline since 14:02", { exact: true });
  expect(screen.queryByText("Disk 93%")).toBeNull();
  expect(screen.queryByRole("image", hidden)).toBeNull();
  expect(screen.queryByTestId("meter-fill", hidden)).toBeNull();
  // A late cache update must not put readings back on the disconnected row.
  await act(async () => {
    client.setQueryData(hostKeys.vitals(host.id), previous);
    await jest.advanceTimersByTimeAsync(0);
  });
  expect(screen.getByRole("button")).toHaveAccessibleName(
    "nas, Linux, Offline since 14:02"
  );
  expect(screen.getByRole("button")).toHaveTextContent(
    "nasOffline since 14:02",
    { exact: true }
  );
});

test("a host needing pairing collapses to its status line", async () => {
  await renderRow(demo(), "remote-build", true);
  expect(
    await screen.findByRole("button", {
      name: "build, Linux, Needs pairing",
    })
  ).toHaveTextContent("buildNeeds pairing", { exact: true });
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
