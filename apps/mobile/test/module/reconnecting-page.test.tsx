import { phoneDemoOptions } from "@core/mock/history";
import { PHONE_LAST_SEEN_MS } from "@core/mock/phone-errors";
import { createMockTransport } from "@core/mock-transport";
import { afterEach, beforeEach, expect, jest, test } from "@jest/globals";
import { openModule, setModuleClock } from "@test/helpers/module-screen";
import { act, screen } from "@testing-library/react-native";

const HOST = "remote-reconnecting";
const MODULES = ["cpu", "memory", "gpu", "network", "battery", "power"];

beforeEach(setModuleClock);
afterEach(() => {
  jest.useRealTimers();
});

const reconnectingTransport = () =>
  createMockTransport(
    phoneDemoOptions({
      scenarios: ["remote-reconnecting"],
      autoTick: false,
      historyRows: 2,
    })
  );

test.each(MODULES)(
  "%s says how old the last reading is while the host reconnects",
  async (module) => {
    await openModule(reconnectingTransport(), module, HOST);
    const notice = await screen.findByText(
      "Reconnecting · last reading 12 s ago"
    );
    expect(notice).toHaveAccessibleName("Reconnecting");
    // No line limit, so the largest Dynamic Type size wraps it.
    expect(notice.props.numberOfLines).toBeUndefined();
    await act(() => jest.advanceTimersByTimeAsync(1000));
    expect(
      screen.getByText("Reconnecting · last reading 13 s ago")
    ).toHaveAccessibleName("Reconnecting");
  }
);

test("a module page without a reading yet says Connecting", async () => {
  const transport = reconnectingTransport();
  transport.pushRemoteStatus(HOST, { last_seen_ms: null });
  await openModule(transport, "cpu", HOST);
  expect(await screen.findByText("Connecting")).toBeOnTheScreen();
});

test("a module page keeps an offline host's cause", async () => {
  const transport = reconnectingTransport();
  transport.pushRemoteStatus(HOST, {
    state: "offline",
    dialing: false,
    failure_kind: "timeout",
    last_seen_ms: PHONE_LAST_SEEN_MS,
  });
  await openModule(transport, "memory", HOST);
  expect(await screen.findByText("Offline since 14:02")).toBeOnTheScreen();
  expect(screen.queryByText(/last reading/)).toBeNull();
});
