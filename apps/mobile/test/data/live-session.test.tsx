import { MOCK_HOST_ID } from "@core/mock/fixtures";
import { phoneCommandFailures } from "@core/mock/phone-errors";
import { createMockTransport } from "@core/mock-transport";
import { beforeEach, expect, jest, test } from "@jest/globals";
import { mockAppState } from "@test/helpers/mock-app-state";
import { renderWithProviders } from "@test/render";
import { act, fireEvent, screen, waitFor } from "@testing-library/react-native";
import { ExpoRoot, router, Stack } from "expo-router";
import { getMockContext } from "expo-router/testing-library";
import { AccessibilityInfo, View } from "react-native";
import { HostScreen } from "@/host";

const context = getMockContext({
  _layout: () => <Stack screenOptions={{ headerShown: false }} />,
  "(hosts)/_layout": () => <Stack screenOptions={{ headerShown: false }} />,
  "(hosts)/index": () => <View />,
  "(hosts)/[host]/index": HostScreen,
  "(hosts)/[host]/[module]": () => <View />,
});

beforeEach(() => {
  jest
    .spyOn(AccessibilityInfo, "isReduceMotionEnabled")
    .mockResolvedValue(true);
});

async function advance(ms: number) {
  await act(() => jest.advanceTimersByTimeAsync(ms));
}

test("a silent foreground stream goes stale and recovers on a fresh frame", async () => {
  jest.useFakeTimers();
  mockAppState();
  const transport = createMockTransport({ autoTick: false, historyRows: 2 });
  const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
  const subscribe = jest.spyOn(transport, "subscribeLive");
  try {
    const view = await renderWithProviders(
      <ExpoRoot
        context={context}
        location={new URL(`statglass:///${MOCK_HOST_ID}`)}
      />,
      { transport }
    );
    try {
      await waitFor(() => expect(transport.subscriberCount()).toBe(1));
      expect(screen.getByText("Connecting")).toBeOnTheScreen();
      await advance(1000);
      await act(() => transport.tick());
      expect(screen.getByText("Live · 1s")).toBeOnTheScreen();

      await advance(2999);
      expect(screen.queryByText("Reconnecting")).not.toBeOnTheScreen();
      await advance(1);
      expect(
        screen.getByText(/^Reconnecting · last reading /)
      ).toBeOnTheScreen();
      expect(screen.getByLabelText("Module cards")).toHaveStyle({
        opacity: 0.5,
      });
      expect(subscribe).toHaveBeenCalledTimes(1);
      await advance(3000);
      expect(subscribe).toHaveBeenCalledTimes(2);
      expect(
        screen.getByText(/^Reconnecting · last reading /)
      ).toBeOnTheScreen();

      await act(() => transport.tick());
      expect(screen.getByText("Live · 1s")).toBeOnTheScreen();
      expect(screen.getByLabelText("Module cards")).toHaveStyle({ opacity: 1 });
    } finally {
      await view.unmount();
    }
  } finally {
    transport.dispose();
    warn.mockRestore();
    jest.useRealTimers();
  }
});

test("background and blur release the stream until the focused app is active", async () => {
  jest.useFakeTimers();
  const appState = mockAppState();
  const transport = createMockTransport({ autoTick: false, historyRows: 2 });
  const subscribe = jest.spyOn(transport, "subscribeLive");
  try {
    await appState("background");
    const view = await renderWithProviders(
      <ExpoRoot
        context={context}
        location={new URL(`statglass:///${MOCK_HOST_ID}`)}
      />,
      { transport }
    );
    try {
      await advance(100);
      expect(subscribe).toHaveBeenCalledTimes(0);
      await appState("active");
      await waitFor(() => expect(transport.subscriberCount()).toBe(1));
      await act(() => transport.tick());
      expect(screen.getByText("Live · 1s")).toBeOnTheScreen();
      await appState("background");
      expect(transport.subscriberCount()).toBe(0);
      await advance(10_000);
      expect(subscribe).toHaveBeenCalledTimes(1);

      await act(() =>
        router.push({
          pathname: "/(hosts)/[host]/[module]",
          params: { host: MOCK_HOST_ID, module: "cpu" },
        })
      );
      await appState("active");
      await advance(60_000);
      expect(subscribe).toHaveBeenCalledTimes(1);
      await act(() => router.back());
      await waitFor(() => expect(transport.subscriberCount()).toBe(1));
      expect(subscribe).toHaveBeenCalledTimes(2);
      expect(
        screen.getByText(/^Reconnecting · last reading /)
      ).toBeOnTheScreen();
      await act(() => transport.tick());
      expect(screen.getByText("Live · 1s")).toBeOnTheScreen();
    } finally {
      await view.unmount();
    }
    expect(transport.subscriberCount()).toBe(0);
  } finally {
    transport.dispose();
    jest.useRealTimers();
  }
});

test("a reply that arrives in the background is released before one foreground subscription", async () => {
  jest.useFakeTimers();
  const appState = mockAppState();
  const transport = createMockTransport({ autoTick: false, historyRows: 2 });
  const original = transport.subscribeLive;
  let reply: (() => void) | undefined;
  const pending = new Promise<void>((resolve) => {
    reply = resolve;
  });
  const subscribe = jest
    .spyOn(transport, "subscribeLive")
    .mockImplementationOnce(async (...args) => {
      await pending;
      return original(...args);
    });
  try {
    const view = await renderWithProviders(
      <ExpoRoot
        context={context}
        location={new URL(`statglass:///${MOCK_HOST_ID}`)}
      />,
      { transport }
    );
    try {
      await waitFor(() => expect(subscribe).toHaveBeenCalledTimes(1));
      await appState("background");
      await act(async () => reply?.());
      expect(transport.subscriberCount()).toBe(0);
      await advance(10_000);
      expect(subscribe).toHaveBeenCalledTimes(1);
      await appState("active");
      await waitFor(() => expect(transport.subscriberCount()).toBe(1));
      expect(subscribe).toHaveBeenCalledTimes(2);
    } finally {
      await view.unmount();
    }
  } finally {
    transport.dispose();
    jest.useRealTimers();
  }
});

test("registration leaves a backgrounded phone unsubscribed until it is active", async () => {
  jest.useFakeTimers();
  const appState = mockAppState();
  const transport = createMockTransport({
    autoTick: false,
    historyRows: 2,
    scenarios: ["hosts-dashboard"],
  });
  try {
    const remotes = await transport.listRemoteHosts();
    const remote = remotes.find(({ status }) => status.state === "connected");
    const other = remotes.find(({ config }) => config.id !== remote?.config.id);
    if (!remote || !other) throw new Error("Missing remote fixtures");
    const subscribe = jest.spyOn(transport, "subscribeLive");
    const view = await renderWithProviders(
      <ExpoRoot
        context={context}
        location={new URL(`statglass:///${remote.config.id}`)}
      />,
      { transport }
    );
    try {
      await waitFor(() => expect(subscribe).toHaveBeenCalledTimes(1));
      await act(() =>
        transport.updateRemoteHost({
          ...other.config,
          name: "Renamed other host",
        })
      );
      expect(subscribe).toHaveBeenCalledTimes(1);
      await appState("background");
      await act(() =>
        transport.updateRemoteHost({
          ...remote.config,
          name: "Renamed selected host",
        })
      );
      await advance(1000);
      expect(subscribe).toHaveBeenCalledTimes(1);

      await appState("active");
      await advance(1000);
      expect(subscribe).toHaveBeenCalledTimes(2);
    } finally {
      await view.unmount();
    }
  } finally {
    transport.dispose();
    jest.useRealTimers();
  }
});

test("a connection-status read failure is shown as a local error", async () => {
  jest.useFakeTimers();
  mockAppState();
  const transport = createMockTransport({
    autoTick: false,
    historyRows: 2,
    scenarios: ["hosts-dashboard"],
  });
  try {
    const remote = (await transport.listRemoteHosts()).find(
      ({ status }) => status.state === "connected"
    );
    if (!remote) throw new Error("Missing connected remote fixture");
    const readStatus = jest.spyOn(transport, "listRemoteHosts");
    transport.failNext("listRemoteHosts", phoneCommandFailures.status);
    transport.failNext("listRemoteHosts", phoneCommandFailures.status);
    const view = await renderWithProviders(
      <ExpoRoot
        context={context}
        location={new URL(`statglass:///${remote.config.id}`)}
      />,
      { transport }
    );
    try {
      await waitFor(() => expect(readStatus).toHaveBeenCalledTimes(1));
      await advance(1100);
      expect(
        screen.getByText("Couldn’t read connection status. Network unavailable")
      ).toBeOnTheScreen();
      await fireEvent.press(
        screen.getByRole("button", { name: "Retry connection status" })
      );
      expect(await screen.findByText("Connecting")).toBeOnTheScreen();
      expect(
        screen.queryByRole("button", { name: "Retry connection status" })
      ).toBeNull();
    } finally {
      await view.unmount();
    }
  } finally {
    transport.dispose();
    jest.useRealTimers();
  }
});

test("a recovered host shows Reconnecting while its stream is still in backoff", async () => {
  jest.useFakeTimers();
  mockAppState();
  const transport = createMockTransport({
    autoTick: false,
    historyRows: 2,
    scenarios: ["hosts-dashboard"],
  });
  const log = jest.spyOn(console, "error").mockImplementation(() => {});
  try {
    const remote = (await transport.listRemoteHosts()).find(
      ({ status }) => status.state === "connected"
    );
    if (!remote) throw new Error("Missing connected remote fixture");
    const host = remote.config.id;
    transport.pushRemoteStatus(host, {
      state: "error",
      failure_kind: "authentication",
      last_seen_ms: null,
    });
    const listenForStatus = jest.spyOn(transport, "onRemoteHostsChanged");
    const subscribe = jest.spyOn(transport, "subscribeLive");
    const busy = { kind: "remote_busy", message: "Busy" } as const;
    transport.failNext("subscribeLive", busy);
    transport.failNext("subscribeLive", busy);
    const view = await renderWithProviders(
      <ExpoRoot context={context} location={new URL(`statglass:///${host}`)} />,
      { transport }
    );
    try {
      expect(
        await screen.findByText("Key not accepted by sshd")
      ).toBeOnTheScreen();
      expect(listenForStatus).toHaveBeenCalledTimes(1);
      await advance(500);
      expect(subscribe).toHaveBeenCalledTimes(1);

      await act(() =>
        transport.pushRemoteStatus(host, {
          state: "connected",
          failure_kind: null,
        })
      );
      expect(
        await screen.findByText("Reconnecting", {}, { timeout: 250 })
      ).toBeOnTheScreen();
      expect(subscribe).toHaveBeenCalledTimes(1);
      await advance(1000);
      expect(subscribe).toHaveBeenCalledTimes(2);
      expect(screen.getByText("Reconnecting")).toBeOnTheScreen();
    } finally {
      await view.unmount();
    }
  } finally {
    transport.dispose();
    log.mockRestore();
    jest.useRealTimers();
  }
});

test.each([0, 1])(
  "the machine retains timeline %i only if the watchdog returns on the same timeline, and clears it in background",
  async (timeline) => {
    jest.useFakeTimers({ now: new Date(2026, 10, 24, 14, 0) });
    const appState = mockAppState();
    const transport = createMockTransport({ autoTick: false, historyRows: 2 });
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const view = await renderWithProviders(
        <ExpoRoot
          context={context}
          location={new URL(`statglass:///${MOCK_HOST_ID}`)}
        />,
        { transport }
      );
      await waitFor(() => expect(transport.subscriberCount()).toBe(1));
      const [host] = await transport.listHosts();
      if (!host) throw new Error("Missing demo host");
      await act(() => {
        transport.push({
          kind: "layout",
          layout_no: 77,
          series: [
            { metric: "cpu.total", labels: [] },
            { metric: "mem.used", labels: [] },
          ],
          kinds: ["gauge", "gauge"],
        });
        transport.push({
          kind: "frame",
          layout_no: 77,
          timeline,
          ts_ms: Date.now() + 1000,
          values: [42, null],
          held: [42, host.info.mem_total_bytes / 4],
        });
      });
      await advance(3000);
      expect(
        screen.getByText(/^Reconnecting · last reading /)
      ).toBeOnTheScreen();
      const summary = "Last update 14:00 · CPU 42% · Memory 25%";
      expect(screen.getByText(summary)).toBeOnTheScreen();
      await advance(3000);
      // The demo host retries on its original timeline (0).
      if (timeline === 0) expect(screen.getByText(summary)).toBeOnTheScreen();
      else expect(screen.queryByText(summary)).toBeNull();
      await appState("background");
      expect(screen.queryByText(summary)).toBeNull();
      await appState("active");
      expect(screen.queryByText(summary)).toBeNull();
      await view.unmount();
    } finally {
      transport.dispose();
      warn.mockRestore();
      jest.useRealTimers();
    }
  }
);

test("a fresh connection does not relabel the previous machine frame as live", async () => {
  jest.useFakeTimers({ now: new Date(2026, 10, 24, 14, 0) });
  mockAppState();
  const transport = createMockTransport({
    autoTick: false,
    historyRows: 2,
    scenarios: ["hosts-dashboard"],
  });
  const subscribe = jest.spyOn(transport, "subscribeLive");
  try {
    const host = "remote-nas";
    const view = await renderWithProviders(
      <ExpoRoot context={context} location={new URL(`statglass:///${host}`)} />,
      { transport }
    );
    await waitFor(() =>
      expect(subscribe.mock.calls.find(([id]) => id === host)).toBeDefined()
    );
    const receive = subscribe.mock.calls.find(([id]) => id === host)?.[1];
    if (!receive) throw new Error("Expected the remote machine stream");
    const frame = {
      kind: "frame" as const,
      layout_no: 77,
      timeline: 2,
      ts_ms: Date.now(),
      values: [42],
      held: [42],
    };
    await act(() => {
      receive({
        kind: "layout",
        layout_no: 77,
        series: [{ metric: "cpu.total", labels: [] }],
        kinds: ["gauge"],
      });
      receive(frame);
    });
    await screen.findByText(/^Live ·/);
    await act(() =>
      transport.pushRemoteStatus(host, { state: "connecting", dialing: true })
    );
    const summary = "Last update 14:00 · CPU 42% · Memory —";
    await screen.findByText(summary);
    await act(() =>
      transport.pushRemoteStatus(host, { state: "connected", dialing: false })
    );
    await advance(100);
    expect(screen.queryByText(/^Live ·/)).toBeNull();
    expect(screen.getByText(summary)).toBeOnTheScreen();
    await act(() => receive({ ...frame, ts_ms: frame.ts_ms + 1, held: [29] }));
    expect(await screen.findByText(/^Live ·/)).toBeOnTheScreen();
    expect(screen.queryByText(summary)).toBeNull();
    await view.unmount();
  } finally {
    transport.dispose();
    jest.useRealTimers();
  }
});

test.each(["background", "blur", "duplicate", "backfill", "older"])(
  "old CPU data stays historical (%s)",
  async (scenario) => {
    jest.useFakeTimers();
    const appState = mockAppState();
    const transport = createMockTransport({ autoTick: false, historyRows: 0 });
    const view = await renderWithProviders(
      <ExpoRoot
        context={context}
        location={new URL(`statglass:///${MOCK_HOST_ID}`)}
      />,
      { transport }
    );
    try {
      await waitFor(() => expect(transport.subscriberCount()).toBe(1));
      const ts = Date.now();
      const layout = () =>
        transport.push({
          kind: "layout",
          layout_no: 77,
          series: [{ metric: "cpu.total", labels: [] }],
          kinds: ["gauge"],
        });
      const send = (ts_ms: number) =>
        act(() => {
          layout();
          transport.push({
            kind: "frame",
            layout_no: 77,
            timeline: 0,
            ts_ms,
            values: [42],
            held: [42],
          });
        });
      if (scenario === "backfill") {
        await act(() => {
          layout();
          transport.push({
            kind: "backfill",
            layout_no: 77,
            timeline: 0,
            start_ms: ts - 1000,
            interval_ms: 1000,
            holds_ms: [1000],
            rows: [[42]],
          });
        });
        expect(screen.getByText("Connecting")).toBeOnTheScreen();
      } else {
        await send(ts);
        expect(screen.getByText("Live · 1s")).toBeOnTheScreen();
        if (scenario === "background") {
          await appState("background");
          await appState("active");
        } else if (scenario === "blur") {
          await act(() =>
            router.push({
              pathname: "/(hosts)/[host]/[module]",
              params: { host: MOCK_HOST_ID, module: "cpu" },
            })
          );
          await act(() => router.back());
        } else await advance(2000);
        await waitFor(() => expect(transport.subscriberCount()).toBe(1));
        await send(scenario === "older" ? ts - 1000 : ts);
        if (scenario === "duplicate" || scenario === "older")
          await advance(1000);
        expect(
          screen.getByText(/^Reconnecting · last reading /)
        ).toBeOnTheScreen();
      }
      const cpu = screen.getByRole("button", { name: "CPU, —" });
      expect(cpu).toBeOnTheScreen();
      expect(cpu).toHaveAccessibilityValue({ text: /now —/ });
      await send(ts + 4000);
      expect(screen.getByText("Live · 1s")).toBeOnTheScreen();
      expect(
        screen.getByRole("button", { name: "CPU, 42%" })
      ).toBeOnTheScreen();
    } finally {
      await view.unmount();
      transport.dispose();
      jest.useRealTimers();
    }
  }
);
