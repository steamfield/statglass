/** Host page card states the Mac's popover cards show: read failure, compact Power, address lines. */
import { MOCK_HOST_ID } from "@core/mock/fixtures";
import { fail, ok } from "@core/mock/protocol";
import { createMockTransport, type MockTransport } from "@core/mock-transport";
import { afterEach, beforeEach, expect, jest, test } from "@jest/globals";
import { mockAppState } from "@test/helpers/mock-app-state";
import { renderWithProviders } from "@test/render";
import { act, fireEvent, screen, waitFor } from "@testing-library/react-native";
import { ExpoRoot } from "expo-router";
import { getMockContext } from "expo-router/testing-library";
import { useHostLiveSubscription } from "@/data/live";
import { LiveCard } from "@/host/live-card";

const start = Date.UTC(2026, 10, 24, 15, 2, 8);
const READ_FAILED = /^Sensor read failed/;

type CardName = "cpu" | "power" | "network";

async function renderCard(
  card: CardName,
  {
    compact = false,
    includeBattery = true,
    transport = createMockTransport({ autoTick: false, historyRows: 30 }),
  }: {
    compact?: boolean;
    includeBattery?: boolean;
    transport?: MockTransport;
  } = {}
) {
  function Screen() {
    useHostLiveSubscription(MOCK_HOST_ID);
    return (
      <LiveCard
        card={card}
        host={MOCK_HOST_ID}
        compact={compact}
        stale={false}
        totalBytes={null}
        includeBattery={includeBattery}
        macOs
        onOpen={() => {}}
        onToggleDensity={() => {}}
      />
    );
  }
  await renderWithProviders(
    <ExpoRoot context={getMockContext({ index: Screen })} location="/" />,
    { transport }
  );
  await waitFor(() => expect(transport.subscriberCount()).toBe(1));
  await act(() => transport.tick());
  return transport;
}

function tickTimes(transport: MockTransport, count: number) {
  return act(async () => {
    for (let i = 0; i < count; i++) transport.tick();
  });
}

beforeEach(() => {
  jest.useFakeTimers({ now: start });
  mockAppState();
});
afterEach(() => {
  jest.useRealTimers();
});

test("a CPU card whose collector stopped says so and names the last good reading", async () => {
  const transport = await renderCard("cpu");
  expect(screen.queryByText(READ_FAILED)).toBeNull();

  transport.setReadFailing("cpu.total", true);
  await tickTimes(transport, 5);
  expect(
    await screen.findByText(/^Sensor read failed · last value \d/)
  ).toBeOnTheScreen();

  transport.setReadFailing("cpu.total", false);
  await tickTimes(transport, 2);
  expect(screen.queryByText(READ_FAILED)).toBeNull();
});

test("a host that stopped sending frames shows no read-failure notice", async () => {
  const transport = await renderCard("cpu");
  transport.setReadFailing("cpu.total", true);
  await tickTimes(transport, 5);
  await screen.findByText(READ_FAILED);

  // No more frames: the phone's watchdog replaces the silent subscription.
  jest.spyOn(console, "warn").mockImplementation(() => {});
  await act(() => jest.advanceTimersByTimeAsync(120_000));
  expect(screen.queryByText(READ_FAILED)).toBeNull();
});

test("compact Power draws the system-power trace and the battery meter", async () => {
  await renderCard("power", { compact: true });
  expect(
    await screen.findByRole("image", { name: /^System power/ })
  ).toBeOnTheScreen();
  expect(
    screen.getByTestId("meter-track", { includeHiddenElements: true })
  ).toBeOnTheScreen();
});

test("compact Power on a host without a battery has the trace and no meter", async () => {
  await renderCard("power", { compact: true, includeBattery: false });
  expect(
    await screen.findByRole("image", { name: /^System power/ })
  ).toBeOnTheScreen();
  expect(
    screen.queryByTestId("meter-track", { includeHiddenElements: true })
  ).toBeNull();
});

test("expanded Power draws no compact trace", async () => {
  await renderCard("power");
  expect(screen.queryByRole("image", { name: /^System power/ })).toBeNull();
});

test("expanded Network shows the local and public address lines", async () => {
  await renderCard("network");
  expect(await screen.findByText("IPv4 192.168.1.24")).toBeOnTheScreen();
  expect(screen.getByText("Public IP 203.0.113.42")).toBeOnTheScreen();
});

test("compact Network leaves the address lines out and never asks for them", async () => {
  const transport = createMockTransport({ autoTick: false, historyRows: 30 });
  const asked = jest.fn(transport.networkAddresses);
  transport.networkAddresses = asked;
  await renderCard("network", { compact: true, transport });
  await act(() => jest.advanceTimersByTimeAsync(100));
  expect(screen.queryByText(/^IPv4/)).toBeNull();
  expect(screen.queryByText(/^Public IP/)).toBeNull();
  expect(asked).not.toHaveBeenCalled();
});

test("a host that can't answer the addresses query shows no address lines", async () => {
  const transport = createMockTransport({ autoTick: false, historyRows: 30 });
  transport.networkAddresses = async () =>
    fail({
      kind: "remote_unsupported",
      message: "Addresses are not available",
    });
  await renderCard("network", { transport });
  await act(() => jest.advanceTimersByTimeAsync(100));
  expect(screen.queryByText(/^IPv4/)).toBeNull();
  expect(screen.queryByText(/^Public IP/)).toBeNull();
  expect(screen.queryByText("Addresses unavailable")).toBeNull();
});

test("a host with no local address shows no placeholder lines", async () => {
  const transport = createMockTransport({ autoTick: false, historyRows: 30 });
  transport.networkAddresses = async () =>
    ok({
      interface: null,
      link_mbps: null,
      ipv4: [],
      ipv6: [],
      public_ip: { state: "pending" },
      as_of_ms: start,
    });
  await renderCard("network", { transport });
  await act(() => jest.advanceTimersByTimeAsync(100));
  expect(screen.queryByText(/^IPv4/)).toBeNull();
  expect(screen.queryByText(/^Public IP/)).toBeNull();
  expect(screen.queryByText(/…/)).toBeNull();
});

test("a failed addresses read says addresses are unavailable", async () => {
  const transport = createMockTransport({ autoTick: false, historyRows: 30 });
  transport.networkAddresses = async () =>
    fail({ kind: "internal", message: "Address service broke" });
  await renderCard("network", { transport });
  expect(await screen.findByText("Addresses unavailable")).toBeOnTheScreen();
});

const unreachable = {
  kind: "remote_unreachable",
  message: "Network unavailable",
} as const;

test("a card whose first history read failed shows a notice and retries it", async () => {
  const transport = createMockTransport({ autoTick: false, historyRows: 30 });
  const working = transport.hostHistory;
  const failing = jest.fn(async () => fail(unreachable));
  transport.hostHistory = failing;
  await renderCard("cpu", { transport });
  const retry = await screen.findByRole("button", { name: "Retry" });
  expect(failing).toHaveBeenCalled();

  transport.hostHistory = working;
  await fireEvent.press(retry);
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull()
  );
});

test("a failed history refresh that kept the last good reply shows nothing", async () => {
  const transport = createMockTransport({ autoTick: false, historyRows: 30 });
  await renderCard("cpu", { transport });
  await act(() => jest.advanceTimersByTimeAsync(100));
  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();

  const refresh = jest.fn(async () => fail(unreachable));
  transport.hostHistory = refresh;
  // Frames keep arriving while the rolling window moves past the cache time.
  for (let second = 0; second < 75 && refresh.mock.calls.length === 0; second++)
    await act(async () => {
      transport.tick();
      await jest.advanceTimersByTimeAsync(1000);
    });
  expect(refresh).toHaveBeenCalled();
  await act(() => jest.advanceTimersByTimeAsync(100));
  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  expect(screen.queryByText(/history/i)).toBeNull();
});
