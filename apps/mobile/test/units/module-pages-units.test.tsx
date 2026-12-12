import type { HostHistoryPage } from "@core/generated/types";
import { MOCK_HOST_ID } from "@core/mock/fixtures";
import { createMockTransport, type MockTransport } from "@core/mock-transport";
import { MINUTE_MS } from "@core/time-grid";
import { afterEach, beforeEach, expect, jest, test } from "@jest/globals";
import {
  layoutChart,
  MODULE_TEST_NOW as now,
  setModuleClock,
} from "@test/helpers/module-screen";
import { renderWithProviders } from "@test/render";
import { act, fireEvent, screen } from "@testing-library/react-native";
import { ExpoRoot, Stack } from "expo-router";
import { getMockContext } from "expo-router/testing-library";
import type { PhoneSettings } from "@/data/phone-settings";
import { ModuleScreen } from "@/module";
import { GIB_BITS_MAC, PairGibMac } from "./units-fixtures";

const context = getMockContext({
  _layout: () => (
    <>
      <PairGibMac />
      <Stack />
    </>
  ),
  "(hosts)/[host]/[module]": ModuleScreen,
});

beforeEach(setModuleClock);
afterEach(() => {
  jest.useRealTimers();
});

/** Rewrites the stored history the page reads, keeping the mock's own shape. */
function editHistory(
  transport: MockTransport,
  edit: (page: HostHistoryPage) => HostHistoryPage
) {
  const original = transport.hostHistory.bind(transport);
  jest.spyOn(transport, "hostHistory").mockImplementation(async (request) => {
    const reply = await original(request);
    return reply.status === "ok"
      ? { status: "ok", data: edit(reply.data) }
      : reply;
  });
}

async function openPage(
  transport: MockTransport,
  module: "memory" | "network",
  settings: Partial<PhoneSettings>
) {
  await renderWithProviders(
    <ExpoRoot
      context={context}
      location={new URL(`statglass:///${MOCK_HOST_ID}/${module}`)}
    />,
    { transport, settings }
  );
  await layoutChart();
  await act(() => jest.advanceTimersByTimeAsync(1000));
  await act(() => transport.tick());
}

/** Peaks of 18 GB used and 80 MB swap, so the peak readings are known figures. */
function withPeaks(page: HostHistoryPage): HostHistoryPage {
  return {
    ...page,
    stats: page.stats.map((stat) => {
      if (stat.key.metric === "mem.used") return { ...stat, peak: 18e9 };
      if (stat.key.metric === "mem.swap_used") return { ...stat, peak: 80e6 };
      return stat;
    }),
  };
}

test("the Memory page reads in GB with no paired Mac, its swap axis on the decimal ladder", async () => {
  const transport = createMockTransport({ autoTick: false });
  editHistory(transport, withPeaks);
  await openPage(transport, "memory", { units: null });

  expect(await screen.findByText("24 GB unified")).toBeOnTheScreen();
  expect(screen.getByLabelText("Used")).toHaveAccessibilityValue({
    text: /\d GB$/,
  });
  expect(screen.getByLabelText("Peak used")).toHaveAccessibilityValue({
    text: "18.0 GB",
  });
  expect(screen.getByLabelText("Peak swap")).toHaveAccessibilityValue({
    text: "80.0 MB",
  });
  // The mock's 512 MB of swap tops a decimal axis at 600 MB, halfway at 300 MB.
  expect(screen.getByText("300 MB")).toBeOnTheScreen();
  expect(screen.queryByText(/GiB|MiB/)).toBeNull();
});

test("the Memory page reads in GiB from a GiB Mac, its swap axis on the binary ladder", async () => {
  const transport = createMockTransport({ autoTick: false });
  editHistory(transport, withPeaks);
  await openPage(transport, "memory", { units: GIB_BITS_MAC });

  // The installed size is the size as sold, "GB" in both modes.
  expect(await screen.findByText("24 GB unified")).toBeOnTheScreen();
  expect(screen.getByLabelText("Used")).toHaveAccessibilityValue({
    text: /\d GiB$/,
  });
  expect(screen.getByLabelText("Swap")).toHaveAccessibilityValue({
    text: /\d [KMG]iB$/,
  });
  expect(screen.getByLabelText("Peak used")).toHaveAccessibilityValue({
    text: "16.8 GiB",
  });
  expect(screen.getByLabelText("Peak swap")).toHaveAccessibilityValue({
    text: "76.3 MiB",
  });
  // The same 512 MB (488 MiB) of swap tops a binary axis at 512 MiB, halfway at 256 MiB.
  expect(screen.getByText("256 MiB")).toBeOnTheScreen();
  expect(screen.queryByText("300 MB")).toBeNull();
});

test("pairing a GiB Mac later switches the open Memory page without a relaunch", async () => {
  const transport = createMockTransport({ autoTick: false });
  editHistory(transport, withPeaks);
  await openPage(transport, "memory", { units: null });
  expect(await screen.findByLabelText("Peak used")).toHaveAccessibilityValue({
    text: "18.0 GB",
  });

  await fireEvent.press(screen.getByRole("button", { name: "Pair GiB Mac" }));

  expect(screen.getByLabelText("Peak used")).toHaveAccessibilityValue({
    text: "16.8 GiB",
  });
  expect(screen.getByLabelText("Used")).toHaveAccessibilityValue({
    text: /\d GiB$/,
  });
});

/** One stored minute of 500 KB/s up and 20 MB/s down, 15 minutes ago. */
function steadyNetwork(page: HostHistoryPage): HostHistoryPage {
  const first = now - 15 * MINUTE_MS;
  return {
    ...page,
    tier: "m1",
    bucket_ms: MINUTE_MS,
    complete_to_ms: now,
    series: page.series.map(({ key }) => {
      const rate = key.metric === "net.tx_total" ? 500_000 : 20_000_000;
      return {
        key,
        hold_ms: 0,
        points: [{ t: first, min: rate, avg: rate, max: rate }],
      };
    }),
    gaps: [],
    stats: [],
  };
}

async function openNetwork(settings: Partial<PhoneSettings>) {
  const transport = createMockTransport({ autoTick: false, historyRows: 0 });
  editHistory(transport, steadyNetwork);
  await openPage(transport, "network", settings);
  await layoutChart("history-chart-plot", 270);
  return screen.getByRole("adjustable", {
    name: "Network history, upload above the line, download below",
  });
}

/** Pins the oldest bar so the chart reads out its rates. */
async function readOldestBar(chart: ReturnType<typeof screen.getByRole>) {
  await fireEvent(chart, "accessibilityAction", {
    nativeEvent: { actionName: "increment" },
  });
}

test("the Network page reads in bytes per second with no paired Mac", async () => {
  const chart = await openNetwork({ units: null });

  expect(await screen.findByText("↑ Upload · 500 KB/s")).toBeOnTheScreen();
  expect(screen.getByText("↓ Download · 20.0 MB/s")).toBeOnTheScreen();
  expect(screen.getByLabelText("Download")).toHaveAccessibilityValue({
    text: /\d [KMG]?B\/s$/,
  });
  expect(screen.getByLabelText("Upload")).toHaveAccessibilityValue({
    text: /\d [KMG]?B\/s$/,
  });
  await readOldestBar(chart);
  expect(chart).toHaveAccessibilityValue({
    text: /, Upload 500 KB\/s, Download 20\.0 MB\/s$/,
  });
  for (const row of screen.getAllByHintText("Network rate"))
    expect(row).toHaveTextContent(/\d [KMG]?B\/s$/);
});

test("the Network page reads in bits per second from a bits/s Mac", async () => {
  const chart = await openNetwork({ units: GIB_BITS_MAC });

  expect(await screen.findByText("↑ Upload · 4.0 Mb/s")).toBeOnTheScreen();
  expect(screen.getByText("↓ Download · 160 Mb/s")).toBeOnTheScreen();
  expect(screen.getByLabelText("Download")).toHaveAccessibilityValue({
    text: /\d [KMG]?b\/s$/,
  });
  expect(screen.getByLabelText("Upload")).toHaveAccessibilityValue({
    text: /\d [KMG]?b\/s$/,
  });
  expect(screen.getAllByText(/^Download .* · Upload .*/)[0]).toHaveTextContent(
    /^Download [\d.]+ [KMG]?b\/s · Upload [\d.]+ [KMG]?b\/s$/
  );
  await readOldestBar(chart);
  expect(chart).toHaveAccessibilityValue({
    text: /, Upload 4\.0 Mb\/s, Download 160 Mb\/s$/,
  });
  expect(screen.getByText("Upload · 4.0 Mb/s")).toBeOnTheScreen();
  const processes = screen.getAllByHintText("Network rate");
  expect(processes.length).toBeGreaterThan(0);
  for (const row of processes) expect(row).toHaveTextContent(/\d [KMG]?b\/s$/);
});
