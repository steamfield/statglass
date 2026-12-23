import { formatPercent } from "@core/format";
import { MOCK_HOST_ID } from "@core/mock/fixtures";
import {
  PHONE_CLOCK_OFFSET_MS,
  PHONE_LAST_SEEN_MS,
  phoneCommandFailures,
} from "@core/mock/phone-errors";
import { ok } from "@core/mock/protocol";
import { createMockTransport } from "@core/mock-transport";
import { unwrap } from "@core/transport";
import { afterEach, beforeEach, expect, jest, test } from "@jest/globals";
import { demo, NOW, renderHosts } from "@test/helpers/hosts-list";
import { mockAppState } from "@test/helpers/mock-app-state";
import { pullToRefresh } from "@test/helpers/native-tree";
import { FakeNative, ok as nativeOk } from "@test/transport/fake-native";
import { router } from "expo-router";
import { act, fireEvent, screen, waitFor } from "expo-router/testing-library";
import { AccessibilityInfo } from "react-native";
import { createNativeTransport } from "@/transport/native-transport";

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(NOW);
  mockAppState();
});

afterEach(() => {
  jest.useRealTimers();
});

test("shows local and remote hosts in phone order with OS, statuses and headline readings", async () => {
  const transport = demo();
  const records = await transport.listHosts();
  const { cpu_pct, memory_pct } = await unwrap(
    transport.hostVitals(MOCK_HOST_ID)
  );
  transport.pushRemoteStatus("remote-build", {
    state: "connecting",
    error: null,
  });
  transport.pushRemoteStatus("remote-offline", {
    last_seen_ms: PHONE_LAST_SEEN_MS,
    clock_offset_ms: PHONE_CLOCK_OFFSET_MS,
  });
  await renderHosts(transport, {
    demoHostOrder: ["remote-build"],
    hostNames: { "remote-build": "Build server" },
  });

  const build = await screen.findByRole("button", {
    name: "Build server, Linux, Connecting",
  });
  expect(
    screen.getAllByRole("button", { name: /, Linux|, macOS/ })
  ).toHaveLength(records.length);
  expect(screen.getAllByRole("button", { name: /, Linux|, macOS/ })[0]).toBe(
    build
  );
  expect(
    await screen.findByRole("button", {
      name: new RegExp(
        `macOS, Live, CPU ${formatPercent(cpu_pct)}, Memory ${formatPercent(memory_pct)}`
      ),
    })
  ).toBeOnTheScreen();
  expect(
    screen.getByRole("button", {
      name: "offline, Linux, Offline since 14:02",
    })
  ).toBeOnTheScreen();
  // The Mac's Hosts card words for a host with automatic connections off.
  expect(screen.getByText("Connection off")).toBeOnTheScreen();
  expect(
    screen.getByRole("button", { name: /^studio, macOS, Connection off/ })
  ).toBeOnTheScreen();
  expect(
    screen.getByRole("button", {
      name: /legacy, Linux, Needs attention · Incompatible StatGlass connection/,
    })
  ).toBeOnTheScreen();
  expect(screen.getByText("Demo")).toBeOnTheScreen();
  await fireEvent.press(build);
  expect(
    await screen.findByRole("header", { name: "Details for remote-build" })
  ).toBeOnTheScreen();
});

test("updates status from transport events and pull to refresh retries only visible offline hosts", async () => {
  const transport = demo();
  const retry = jest.spyOn(transport, "retryRemoteHost");
  const list = jest.spyOn(transport, "listHosts");
  const vitals = jest.spyOn(transport, "hostVitals");
  const history = jest.spyOn(transport, "hostHistory");
  await renderHosts(transport, { removed: ["remote-nas"] });
  expect(
    await screen.findByRole("button", { name: /build, Linux, Live/ })
  ).toBeOnTheScreen();
  await act(() => {
    transport.pushRemoteStatus("remote-build", {
      state: "connecting",
      error: null,
    });
    transport.pushRemoteStatus("remote-nas", { state: "offline" });
  });
  expect(
    await screen.findByRole("button", { name: /build, Linux, Connecting/ })
  ).toBeOnTheScreen();
  vitals.mockClear();
  history.mockClear();
  await pullToRefresh();
  expect(
    await screen.findByRole("button", { name: /offline, Linux, Live/ })
  ).toBeOnTheScreen();
  expect(retry.mock.calls).toEqual([["remote-offline"]]);
  expect(list).toHaveBeenCalledTimes(2);
  expect(vitals).toHaveBeenCalledWith("remote-offline");
  expect(history).toHaveBeenCalledWith(
    expect.objectContaining({ host: "remote-offline" })
  );
});

test.each([false, true])(
  "reports and logs every failed host retry (multiple failures: %s)",
  async (multiple) => {
    const transport = demo();
    if (multiple)
      transport.pushRemoteStatus("remote-build", { state: "offline" });
    const { retryTimeout, retryNetwork } = phoneCommandFailures;
    if (multiple) transport.failNext("retryRemoteHost", retryNetwork);
    transport.failNext("retryRemoteHost", retryTimeout);
    const warn = jest
      .spyOn(console, "warn")
      .mockImplementation(() => undefined);
    await renderHosts(transport, {
      hostNames: {
        "remote-build": "Build server",
        "remote-offline": "Lab server",
      },
    });
    await screen.findByRole("button", { name: /Lab server, Linux, Offline/ });
    await pullToRefresh();

    const summary = multiple
      ? "Couldn't reconnect 2 hosts"
      : "Couldn't reconnect Lab server: The host timed out.";
    expect(
      await screen.findByRole("alert", { name: summary })
    ).toBeOnTheScreen();
    const logged = [["remote-offline", retryTimeout]];
    if (multiple) {
      expect(
        screen.getByText("Build server: The network is unreachable.")
      ).toBeOnTheScreen();
      expect(
        screen.getByText("Lab server: The host timed out.")
      ).toBeOnTheScreen();
      logged.push(["remote-build", retryNetwork]);
    }
    expect(warn.mock.calls).toHaveLength(logged.length);
    for (const [id, error] of logged) {
      expect(warn).toHaveBeenCalledWith(
        expect.any(String),
        id,
        expect.objectContaining({ error })
      );
    }
  }
);

test("shows Needs pairing on every row when this iPhone's key changed", async () => {
  const transport = demo();
  jest
    .spyOn(transport, "pairingState")
    .mockResolvedValue(ok({ hosts: 6, key_changed: true }));
  const records = await transport.listHosts();
  await renderHosts(transport, undefined, false);
  await screen.findByRole("button", {
    name: "MacBook Pro, macOS, Needs pairing",
  });
  expect(
    screen.getAllByRole("button", { name: /, Needs pairing$/ })
  ).toHaveLength(records.length);
  expect(transport.demand()).toEqual([]);
});

test("reports a failed pairing-state read and clears the error on refresh", async () => {
  const transport = createMockTransport({ historyRows: 2 });
  transport.failNext("pairingState", phoneCommandFailures.registry);
  transport.failNext("pairingState", phoneCommandFailures.registry);
  await renderHosts(transport, undefined, false);
  const alert = { name: /Couldn’t check pairing.*Host registry unavailable/ };
  expect(
    await screen.findByRole("alert", alert, { timeout: 5_000 })
  ).toBeOnTheScreen();
  await pullToRefresh();
  expect(screen.queryByRole("alert", alert)).toBeNull();
});

test("returns to welcome when the native registry loses its last host", async () => {
  const mock = createMockTransport({
    scenarios: ["hosts-dashboard"],
    historyRows: 2,
  });
  let hosts = (await mock.listHosts()).filter(
    ({ id }) => id === "remote-build"
  );
  const native = new FakeNative();
  const delayed = Promise.withResolvers<string>();
  let delayRoster = false;
  let requested = false;
  native.call.mockImplementation(async (method) => {
    if (method === "list_hosts") {
      if (delayRoster) {
        requested = true;
        return delayed.promise;
      }
      return nativeOk(hosts);
    }
    if (method === "list_remote_hosts") return nativeOk([]);
    if (method === "pairing_state")
      return nativeOk({ hosts: hosts.length, key_changed: false });
    return nativeOk(null);
  });
  await renderHosts(createNativeTransport(native), undefined, false);
  await screen.findByRole("button", {
    name: /^build, Linux, Status unavailable/,
  });
  await fireEvent.press(screen.getByRole("button", { name: "Settings" }));
  delayRoster = true;
  await act(() => router.back());
  await waitFor(() => expect(requested).toBe(true));
  await act(() => {
    const oldRoster = nativeOk(hosts);
    hosts = [];
    native.emit("onCoreEvent", {
      event: JSON.stringify({ kind: "hosts_changed", hosts }),
    });
    delayed.resolve(oldRoster);
  });
  expect(
    await screen.findByRole("header", { name: "StatGlass" })
  ).toBeOnTheScreen();
});

test("loads registry changes on return from a different screen", async () => {
  const transport = demo();
  const [remote] = await transport.listRemoteHosts();
  if (!remote) throw new Error("Expected a demo remote host");
  await renderHosts(transport);
  expect(
    await screen.findByRole("button", {
      name: new RegExp(`^${remote.config.name},`),
    })
  ).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole("button", { name: "Settings" }));
  await act(() =>
    transport.updateRemoteHost({ ...remote.config, name: "Updated host" })
  );
  await act(() => router.back());
  expect(
    await screen.findByRole("button", { name: /^Updated host,/ })
  ).toBeOnTheScreen();
});

test("retries a protocol-coded failure when the transport is still retrying", async () => {
  const transport = demo();
  const retry = jest.spyOn(transport, "retryRemoteHost");
  transport.pushRemoteStatus("remote-build", {
    state: "connecting",
    failure_kind: "protocol",
    error: "Codec error",
    last_seen_ms: NOW,
    clock_offset_ms: 0,
  });
  await renderHosts(transport);
  expect(
    await screen.findByRole("button", {
      name: /build, Linux, Needs attention · Couldn’t read host response/,
    })
  ).toBeOnTheScreen();
  await pullToRefresh();
  expect(
    await screen.findByRole("button", { name: /build, Linux, Live/ })
  ).toBeOnTheScreen();
  expect(retry).toHaveBeenCalledWith("remote-build");
});

test("a failed status read replaces stale Live and explains the failure", async () => {
  const transport = demo();
  await renderHosts(transport);
  expect(
    await screen.findByRole("button", { name: /build, Linux, Live/ })
  ).toBeOnTheScreen();
  transport.failNext("listRemoteHosts", phoneCommandFailures.statusEndpoint);
  transport.failNext("listRemoteHosts", phoneCommandFailures.statusEndpoint);
  await act(() =>
    transport.pushRemoteStatus("remote-build", { state: "offline" })
  );
  expect(
    await screen.findByRole(
      "button",
      { name: /build, Linux, Status unavailable.*Status endpoint unavailable/ },
      { timeout: 5_000 }
    )
  ).toBeOnTheScreen();
  expect(
    screen.queryByRole("button", { name: /build, Linux, Live/ })
  ).toBeNull();
});

test("offers the demo and pairing when the transport has no hosts", async () => {
  const transport = createMockTransport();
  await renderHosts(transport, { removed: [MOCK_HOST_ID] });
  expect(
    await screen.findByRole("header", { name: "No hosts yet" })
  ).toBeOnTheScreen();
  expect(
    screen.getByRole("button", { name: "Try demo hosts" })
  ).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole("button", { name: "Add a host" }));
  expect(
    await screen.findByRole("header", { name: "Pairing screen" })
  ).toBeOnTheScreen();
});

test("shows a failed host read as an error and recovers on refresh", async () => {
  const transport = createMockTransport();
  transport.failNext("listHosts", phoneCommandFailures.registry);
  transport.failNext("listHosts", phoneCommandFailures.registry);
  await renderHosts(transport);
  expect(
    await screen.findByRole(
      "alert",
      { name: /Host registry unavailable/ },
      { timeout: 5_000 }
    )
  ).toBeOnTheScreen();
  expect(screen.queryByRole("header", { name: "No hosts yet" })).toBeNull();
  await pullToRefresh();
  expect(
    await screen.findByRole("button", { name: /macOS, Live/ })
  ).toBeOnTheScreen();
});

test("redirects a direct hosts link to first launch before a transport is picked", async () => {
  await renderHosts();
  expect(
    await screen.findByRole("header", { name: "StatGlass" })
  ).toBeOnTheScreen();
});

test("announces only the status of a host that needs attention", async () => {
  const transport = createMockTransport({ scenarios: ["host-unreachable"] });
  await renderHosts(transport);
  expect(
    await screen.findByRole("button", {
      name: "unreachable, Linux, Needs attention · Host unreachable",
    })
  ).toBeOnTheScreen();
});

test("shows the phone offline once only while every listed remote waits for the network", async () => {
  const announce = jest.spyOn(AccessibilityInfo, "announceForAccessibility");
  const transport = createMockTransport({
    scenarios: ["phone-errors"],
    historyRows: 2,
  });
  const visible = ["phone-local-offline", "phone-timeout"];
  const hidden = (await transport.listHosts())
    .filter(({ id }) => !visible.includes(id))
    .map(({ id }) => id);
  await renderHosts(transport, { removed: hidden });
  expect(await screen.findByText("Waiting for network")).toBeOnTheScreen();
  expect(screen.queryByText("This iPhone is offline")).toBeNull();

  await act(() =>
    transport.pushRemoteStatus("phone-timeout", {
      state: "connecting",
      waiting_for_network: true,
    })
  );
  expect(await screen.findByText("This iPhone is offline")).toBeOnTheScreen();
  expect(screen.getAllByText("This iPhone is offline")).toHaveLength(1);
  expect(announce).toHaveBeenCalledTimes(1);
  expect(announce).toHaveBeenCalledWith("This iPhone is offline");
  expect(screen.getAllByText("Waiting for network")).toHaveLength(2);
});

test("shows the next agent retry in host time beside its short reason", async () => {
  const transport = createMockTransport({
    scenarios: ["phone-errors"],
    historyRows: 2,
  });
  await renderHosts(transport);
  expect(
    await screen.findByText(
      "Needs attention · StatGlass agent isn’t running · Retrying at 14:05"
    )
  ).toBeOnTheScreen();
});

/** The latest row history request's window and column count. */
