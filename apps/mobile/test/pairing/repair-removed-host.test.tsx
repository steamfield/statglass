/** Re-pairing a hidden host while the native core is already selected. */

import type {
  HostRecord,
  PairedHost,
  PairingPreview,
} from "@core/generated/types";
import { createMockTransport } from "@core/mock-transport";
import { hostKeys } from "@core/query-keys";
import { expect, test } from "@jest/globals";
import { useTestClock as setupTestClock } from "@test/helpers/test-clock";
import { renderWithProviders } from "@test/render";
import { FakeNative, installNative, ok } from "@test/transport/fake-native";
import { ExpoRoot, router, Stack, useLocalSearchParams } from "expo-router";
import {
  act,
  fireEvent,
  getMockContext,
  screen,
  waitFor,
} from "expo-router/testing-library";
import { Text } from "react-native";
import HostsLayout from "@/app/(hosts)/_layout";
import HostsRoute from "@/app/(hosts)/index";
import FirstLaunch from "@/app/index";
import PairRoute from "@/app/pair";
import PairHostsRoute from "@/app/pair-hosts";
import { PairingProvider } from "@/session/pairing";
import { CoreProvider } from "@/transport";

const { track } = setupTestClock();

const REMOVED_HOST_ID = "removed-studio";
const PAIRING_CODE = "SGP1:studio";
const routes = getMockContext({
  _layout: () => <Stack />,
  index: FirstLaunch,
  "(hosts)/_layout": HostsLayout,
  "(hosts)/index": HostsRoute,
  "(hosts)/[host]/[module]": () => null,
  "(hosts)/[host]/index": function Destination() {
    return <Text>{useLocalSearchParams().host}</Text>;
  },
  pair: PairRoute,
  "pair-hosts": PairHostsRoute,
});

function pairingPreview(host: HostRecord): PairingPreview {
  return {
    host_id: host.id,
    name: host.display_name,
    os: host.info.os,
    user: "ci",
    targets: [{ route: "lan", host: "studio.local" }],
    code: "ABC234",
    expires_ms: Date.now() + 60_000,
    can_hand_over: true,
  };
}

/**
 * Installs a restored native core with one visible host and one hidden host.
 * @throws If the shared transport provides no host fixture.
 */
async function installRestoredCore(delayed: boolean) {
  const [fixture] = await track(
    createMockTransport({ historyRows: 2 })
  ).listHosts();
  if (!fixture) throw new Error("Expected a host fixture");
  const existing = {
    ...fixture,
    is_local: false,
    display_name: "Existing server",
  };
  const studio = { ...existing, id: REMOVED_HOST_ID, display_name: "Studio" };
  let roster = delayed ? [existing] : [existing, studio];
  const offer: PairedHost = {
    id: studio.id,
    name: studio.display_name,
    offered: [],
    unavailable: [{ id: "warehouse", name: "Warehouse", reason: "proxy_jump" }],
    units: null,
  };
  const native = new FakeNative();
  let keyChanged = true;
  native.call.mockImplementation(async (method) => {
    switch (method) {
      case "list_hosts":
        return ok(roster);
      case "list_remote_hosts":
        return ok([]);
      case "pairing_state":
        return ok({ hosts: roster.length, key_changed: keyChanged });
      case "preview_pairing":
        return ok(pairingPreview(studio));
      case "pair":
        keyChanged = false;
        native.emit("onCoreEvent", {
          event: JSON.stringify({ kind: "hosts_changed", hosts: roster }),
        });
        return ok(offer);
      default:
        return ok(null);
    }
  });
  installNative(native);
  return (present: boolean) => {
    roster = present ? [existing, studio] : [existing];
    native.emit("onCoreEvent", {
      event: JSON.stringify({ kind: "hosts_changed", hosts: roster }),
    });
  };
}

async function confirmPairing() {
  await fireEvent.press(screen.getByRole("button", { name: "Pair again" }));
  await fireEvent.press(
    await screen.findByRole("button", { name: "Paste code" })
  );
  await fireEvent.changeText(
    screen.getByLabelText("Pairing code"),
    PAIRING_CODE
  );
  await fireEvent.press(screen.getByRole("button", { name: "Preview host" }));
  await fireEvent.press(await screen.findByRole("button", { name: "Confirm" }));
}

async function rePair(delayed = false) {
  const setPresent = await installRestoredCore(delayed);
  const { client } = await renderWithProviders(
    <CoreProvider>
      <PairingProvider>
        <ExpoRoot context={routes} location="/(hosts)" />
      </PairingProvider>
    </CoreProvider>,
    { settings: { removed: [REMOVED_HOST_ID] } }
  );
  expect(
    await screen.findByRole("button", {
      name: /^Existing server, .*Needs pairing/,
    })
  ).toBeOnTheScreen();
  expect(screen.queryByRole("button", { name: /^Studio,/ })).toBeNull();

  await confirmPairing();
  await screen.findByRole("button", { name: "Continue" });
  return { client, setPresent };
}

test("Back from success keeps a re-paired machine visible", async () => {
  await rePair();
  await act(() => router.back());
  expect(
    await screen.findByRole("button", { name: /^Studio,/ })
  ).toBeOnTheScreen();
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: "Pair again" })).toBeNull()
  );
});

test("removal during handover abandons the destination even if the machine returns", async () => {
  const { setPresent } = await rePair();
  await fireEvent.press(screen.getByRole("button", { name: "Continue" }));
  await screen.findByRole("header", { name: "Also on Studio" });
  await act(() => setPresent(false));
  await act(() => setPresent(true));
  await fireEvent.press(screen.getByRole("button", { name: "Skip" }));
  expect(
    await screen.findByRole("button", { name: /^Studio,/ })
  ).toBeOnTheScreen();
  expect(screen.queryByText(REMOVED_HOST_ID)).toBeNull();
});

test("re-pairing on the selected native core restores the host and refreshes its pairing status", async () => {
  const { client } = await rePair();
  await fireEvent.press(
    await screen.findByRole("button", { name: "Continue" })
  );
  expect(
    await screen.findByRole("header", { name: "Also on Studio" })
  ).toBeOnTheScreen();
  // Capture the invalidation while Hosts is blurred and before it refetches on focus.
  const pairingWasInvalidated = client.getQueryState(
    hostKeys.pairing()
  )?.isInvalidated;
  await fireEvent.press(screen.getByRole("button", { name: "Skip" }));

  expect(await screen.findByText(REMOVED_HOST_ID)).toBeOnTheScreen();
  await act(() => router.back());
  expect(
    await screen.findByRole("button", { name: /^Studio,/ })
  ).toBeOnTheScreen();
  expect(pairingWasInvalidated).toBe(true);
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: "Pair again" })).toBeNull()
  );
});

test("a delayed initial roster opens the paired machine when it first appears", async () => {
  const { setPresent } = await rePair(true);
  await fireEvent.press(screen.getByRole("button", { name: "Continue" }));
  await fireEvent.press(await screen.findByRole("button", { name: "Skip" }));
  expect(
    await screen.findByText("Waiting for the machine to appear in Hosts.")
  ).toBeOnTheScreen();
  await act(() => setPresent(true));
  expect(await screen.findByText(REMOVED_HOST_ID)).toBeOnTheScreen();
});
