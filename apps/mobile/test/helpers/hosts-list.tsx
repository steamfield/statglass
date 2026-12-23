import type { HostRecord } from "@core/generated/types";
import type { ScenarioName } from "@core/mock/fixtures";
import { createMockTransport } from "@core/mock-transport";
import { hostKeys } from "@core/query-keys";
import { expect } from "@jest/globals";
import { showRows } from "@test/helpers/native-tree";
import { renderWithProviders } from "@test/render";
import { ExpoRoot, Stack, useLocalSearchParams } from "expo-router";
import { getMockContext, screen, waitFor } from "expo-router/testing-library";
import HostsLayout from "@/app/(hosts)/_layout";
import HostsRoute from "@/app/(hosts)/index";
import FirstLaunch from "@/app/index";
import type { PhoneSettings } from "@/data/phone-settings";
import type { PhoneTransport } from "@/data/seam";
import { Text } from "@/ui/text";

export const NOW = new Date(2026, 10, 24, 14, 0).getTime();

function HostDetails() {
  const { host } = useLocalSearchParams();
  return <Text variant="title">{`Details for ${host}`}</Text>;
}

const routes = getMockContext({
  _layout: () => <Stack />,
  index: FirstLaunch,
  "(hosts)/_layout": HostsLayout,
  "(hosts)/index": HostsRoute,
  "(hosts)/[host]/index": HostDetails,
  "(hosts)/[host]/[module]": HostDetails,
  "settings/index": () => <Text variant="title">Settings screen</Text>,
  pair: () => <Text variant="title">Pairing screen</Text>,
  demo: () => <Text variant="title">Demo entry</Text>,
});

export async function renderHosts(
  transport?: PhoneTransport,
  settings?: Partial<PhoneSettings>,
  demo = true
) {
  const result = await renderWithProviders(
    <ExpoRoot context={routes} location="/(hosts)" />,
    {
      ...(transport ? { transport } : {}),
      ...(settings ? { settings } : {}),
      demo,
    }
  );
  if (transport) {
    await screen.findByLabelText("Hosts list");
    await waitFor(
      () => expect(screen.queryByText("Loading hosts…")).toBeNull(),
      { timeout: 5_000 }
    );
  }
  // Read the same roster that supplied FlatList's native item keys. Error
  // cases have no items to report as visible.
  const records = result.client.getQueryData<HostRecord[]>(hostKeys.list());
  if (records) {
    await showRows(
      records
        .filter(({ id }) => !settings?.removed?.includes(id))
        .map(({ id }) => id)
    );
  }
  return result;
}

export function demo() {
  return createMockTransport({
    scenarios: ["hosts-dashboard", "host-incompatible"],
    historyRows: 2,
  });
}

export function sparklineDemo(
  scenarios: readonly ScenarioName[] = ["default"]
) {
  return createMockTransport({
    scenarios: [...scenarios, "phone-sparkline-gap"],
    historyRows: 2,
  });
}
