import { phoneDemoOptions } from "@core/mock/history";
import { PHONE_LAST_SEEN_MS } from "@core/mock/phone-errors";
import { createMockTransport } from "@core/mock-transport";
import { afterEach, beforeEach, expect, jest, test } from "@jest/globals";
import { mockAppState } from "@test/helpers/mock-app-state";
import { renderWithProviders } from "@test/render";
import { act, screen, waitFor } from "@testing-library/react-native";
import { ExpoRoot, Stack } from "expo-router";
import { getMockContext } from "expo-router/testing-library";
import { AccessibilityInfo, Dimensions, View } from "react-native";
import { HostScreen } from "@/host";

const NOW = new Date(2026, 10, 24, 14, 0).getTime();
const RECONNECTING_HOST = "remote-reconnecting";
const context = getMockContext({
  _layout: () => <Stack />,
  "(hosts)/index": () => <View />,
  "(hosts)/[host]/index": HostScreen,
});
const advance = (ms: number) => act(() => jest.advanceTimersByTimeAsync(ms));

beforeEach(() => {
  jest.useFakeTimers({ now: NOW });
  mockAppState();
});

afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

/** React Native's Jest setup shares one announcement mock, so drop earlier tests' calls. */
const watchAnnouncements = () =>
  jest.spyOn(AccessibilityInfo, "announceForAccessibility").mockClear();

/** Opens the scenario's Linux host, whose link dropped 12 s ago. */
async function openReconnectingHost(
  status: Parameters<
    ReturnType<typeof createMockTransport>["pushRemoteStatus"]
  >[1] = {}
) {
  const transport = createMockTransport(
    phoneDemoOptions({
      scenarios: ["remote-reconnecting"],
      autoTick: false,
      historyRows: 2,
    })
  );
  transport.pushRemoteStatus(RECONNECTING_HOST, status);
  await openHost(transport, RECONNECTING_HOST);
  return transport;
}

function openHost(
  transport: ReturnType<typeof createMockTransport>,
  host: string
) {
  return renderWithProviders(
    <ExpoRoot context={context} location={new URL(`statglass:///${host}`)} />,
    { transport }
  );
}

test("a reconnecting host ages its last reading on screen and is announced once", async () => {
  const announce = watchAnnouncements();
  await openReconnectingHost();
  const pill = await screen.findByText("Reconnecting · last reading 12 s ago");
  expect(pill).toHaveAccessibleName("Reconnecting");
  for (let second = 13; second <= 22; second++) {
    await advance(1000);
    expect(
      screen.getByText(`Reconnecting · last reading ${second} s ago`)
    ).toHaveAccessibleName("Reconnecting");
  }
  expect(announce.mock.calls).toEqual([["Reconnecting"]]);
});

test("a host without a reading yet says Connecting", async () => {
  await openReconnectingHost({ last_seen_ms: null });
  expect(await screen.findByText("Connecting")).toBeOnTheScreen();
  await advance(3000);
  expect(screen.queryByText(/last reading/)).toBeNull();
});

test("an offline host keeps its cause instead of an age", async () => {
  await openReconnectingHost({
    dialing: false,
    failure_kind: "unreachable",
    last_seen_ms: PHONE_LAST_SEEN_MS,
    clock_offset_ms: 0,
  });
  expect(await screen.findByText("Offline since 14:02")).toBeOnTheScreen();
  expect(screen.queryByText(/last reading/)).toBeNull();
});

test("a drop keeps the held readings, ages them in the host's clock and is announced once from silence to redial", async () => {
  const announce = watchAnnouncements();
  jest.spyOn(console, "warn").mockImplementation(() => {});
  const transport = createMockTransport({
    scenarios: ["hosts-dashboard"],
    autoTick: false,
    historyRows: 2,
  });
  const host = "remote-build";
  const clockAheadMs = 120_000;
  transport.pushRemoteStatus(host, { clock_offset_ms: clockAheadMs });
  const subscribe = jest.spyOn(transport, "subscribeLive");
  await openHost(transport, host);
  await waitFor(() =>
    expect(subscribe.mock.calls.some(([id]) => id === host)).toBe(true)
  );
  const receive = subscribe.mock.calls.find(([id]) => id === host)?.[1];
  if (!receive) throw new Error("Expected the host's live stream");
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
      timeline: 2,
      ts_ms: Date.now() + clockAheadMs,
      values: [42],
      held: [42],
    });
  });
  await screen.findByText(/^Live ·/);

  await advance(3000);
  expect(
    screen.getByText("Reconnecting · last reading 3 s ago")
  ).toBeOnTheScreen();
  await act(() =>
    transport.pushRemoteStatus(host, { state: "connecting", dialing: false })
  );
  await advance(1000);
  await act(() => transport.pushRemoteStatus(host, { dialing: true }));
  await advance(1000);
  expect(
    screen.getByText("Reconnecting · last reading 5 s ago")
  ).toBeOnTheScreen();
  expect(screen.getByText(/ · CPU 42% · /)).toBeOnTheScreen();
  expect(announce.mock.calls).toEqual([["Reconnecting"]]);
});

test("the pill wraps its longest text at the largest Dynamic Type size", async () => {
  jest
    .spyOn(Dimensions, "get")
    .mockReturnValue({ width: 390, height: 844, scale: 3, fontScale: 3.12 });
  await openReconnectingHost({
    last_seen_ms: NOW - 59 * 60_000,
    clock_offset_ms: 0,
  });
  const pill = await screen.findByText(
    "Reconnecting · last reading 59 min ago"
  );
  expect(pill.props.numberOfLines).toBeUndefined();
  expect(pill.props.maxFontSizeMultiplier).toBeUndefined();
});
