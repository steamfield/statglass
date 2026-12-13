/** Cold launch through the native roster and the actual hosts stack. */
import { createMockTransport } from "@core/mock-transport";
import { expect, test } from "@jest/globals";
import { renderWithProviders } from "@test/render";
import { FakeNative, ok } from "@test/transport/fake-native";
import { ExpoRoot, Stack, useLocalSearchParams } from "expo-router";
import { fireEvent, getMockContext, screen } from "expo-router/testing-library";
import { Text } from "react-native";
import HostsLayout, { unstable_settings } from "@/app/(hosts)/_layout";
import FirstLaunch from "@/app/index";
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
