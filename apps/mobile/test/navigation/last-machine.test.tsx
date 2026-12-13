/** Cold launch through the native roster and the actual hosts stack. */

import { createMockTransport } from "@core/mock-transport";
import { afterEach, expect, jest, test } from "@jest/globals";
import { renderWithProviders } from "@test/render";
import { FakeNative, ok } from "@test/transport/fake-native";
import { act, waitFor } from "@testing-library/react-native";
import { ExpoRoot, Stack, useLocalSearchParams } from "expo-router";
import { fireEvent, getMockContext, screen } from "expo-router/testing-library";
import { Text } from "react-native";
import HostsLayout, { unstable_settings } from "@/app/(hosts)/_layout";
import FirstLaunch from "@/app/index";
import { PhoneSettingsProvider } from "@/data/phone-settings";
import { HostScreen } from "@/host";
import { Unlocked } from "@/lock/unlocked";
import { createNativeTransport } from "@/transport";

const routes = getMockContext({
  _layout: () => <Stack />,
  index: FirstLaunch,
  "(hosts)/_layout": { default: HostsLayout, unstable_settings },
  "(hosts)/index": () => <Text>All machines</Text>,
  "(hosts)/[host]/[module]": () => null,
  "(hosts)/[host]/index": function Machine() {
    return <Text>{String(useLocalSearchParams().host)}</Text>;
  },
});
test.each([
  [true, false, "studio", "studio"],
  [false, false, "studio", "All machines"],
  [true, true, "studio", "All machines"],
  [true, false, "removed", "All machines"],
] as const)(
  "launch preference %s, key changed %s, destination %s",
  async (openLastHost, changed, lastHost, destination) => {
    const native = new FakeNative();
    const [fixture] = await createMockTransport().listHosts();
    native.call.mockImplementation(async (method) => {
      if (method === "list_hosts")
        return ok([{ ...fixture, id: "studio", is_local: false }]);
      if (method === "pairing_state")
        return ok({ hosts: 1, key_changed: changed });
      return ok([]);
    });
    const app = (unlocked: boolean) => (
      <Unlocked.Provider value={unlocked}>
        <ExpoRoot context={routes} location="/" />
      </Unlocked.Provider>
    );
    const view = await renderWithProviders(app(false), {
      transport: createNativeTransport(native),
      settings: { openLastHost, lastHost },
    });
    expect(screen.queryByText("studio")).toBeNull();
    await view.rerender(app(true));
    expect(await screen.findByText(destination)).toBeOnTheScreen();
    if (destination === "studio") {
      await fireEvent.press(screen.getByRole("button", { name: "Back" }));
      expect(await screen.findByText("All machines")).toBeOnTheScreen();
    }
  }
);

afterEach(() => {
  jest.useRealTimers();
});
test("a machine switch survives demo and restart until the selected machine disappears", async () => {
  jest.useFakeTimers();
  const native = new FakeNative();
  const demo = createMockTransport({ autoTick: false, historyRows: 2 });
  const [fixture] = await demo.listHosts();
  if (!fixture) throw new Error("Missing demo machine");
  const studio = {
    ...fixture,
    id: "studio",
    display_name: "Studio",
    is_local: false,
  };
  const build = { ...studio, id: "build", display_name: "Builder" };
  let hosts = [studio, build];
  const call = native.call.getMockImplementation();
  native.call.mockImplementation(async (method, args) => {
    if (method === "list_hosts") return ok(hosts);
    if (method === "pairing_state")
      return ok({ hosts: hosts.length, key_changed: false });
    if (method === "list_remote_hosts") return ok([]);
    return call?.(method, args) ?? ok(null);
  });
  const transport = createNativeTransport(native);
  let saved = JSON.stringify({
    openLastHost: true,
    hostOrder: ["studio", "build"],
  });
  const storage = {
    read: () => saved,
    write: (s: string) => {
      saved = s;
    },
  };
  const appRoutes = getMockContext({
    _layout: () => <Stack />,
    index: FirstLaunch,
    "(hosts)/_layout": { default: HostsLayout, unstable_settings },
    "(hosts)/index": () => <Text>All machines</Text>,
    "(hosts)/[host]/index": HostScreen,
    "(hosts)/[host]/[module]": () => null,
  });
  const open = (path: string, isDemo = false) =>
    renderWithProviders(
      <PhoneSettingsProvider storage={storage}>
        <ExpoRoot
          context={appRoutes}
          location={new URL("statglass://" + path)}
        />
      </PhoneSettingsProvider>,
      { transport: isDemo ? demo : transport, demo: isDemo }
    );
  const remembered = (lastHost: string | null) =>
    waitFor(() =>
      expect(JSON.parse(saved)).toMatchObject({ lastHost, openLastHost: true })
    );
  const first = await open("/studio");
  await remembered("studio");
  await fireEvent.press(screen.getByRole("button", { name: "Switch machine" }));
  await fireEvent.press(screen.getByRole("button", { name: "Builder" }));
  await remembered("build");
  await first.unmount();
  const sample = await open("/" + fixture.id, true);
  await screen.findByLabelText("Hosts pager");
  await sample.unmount();
  await remembered("build");
  const restored = await open("/");
  await fireEvent.press(
    await screen.findByRole("button", { name: "Switch machine" })
  );
  expect(screen.getByRole("button", { name: "Builder" })).toBeSelected();
  hosts = [studio];
  await act(async () => {
    native.emit("onCoreEvent", {
      event: JSON.stringify({ kind: "hosts_changed", hosts }),
    });
  });
  expect(await screen.findByText("All machines")).toBeOnTheScreen();
  await remembered(null);
  expect(JSON.parse(saved).hostOrder).toEqual(["studio"]);
  await restored.unmount();
});
