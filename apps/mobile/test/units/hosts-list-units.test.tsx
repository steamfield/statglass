import type { HostRecord } from "@core/generated/types";
import { createMockTransport } from "@core/mock-transport";
import { hostKeys } from "@core/query-keys";
import { afterEach, beforeEach, expect, jest, test } from "@jest/globals";
import { mockAppState } from "@test/helpers/mock-app-state";
import { renderWithProviders } from "@test/render";
import { ExpoRoot, Stack } from "expo-router";
import {
  fireEvent,
  getMockContext,
  screen,
  waitFor,
} from "expo-router/testing-library";
import HostsLayout from "@/app/(hosts)/_layout";
import HostsRoute from "@/app/(hosts)/index";
import type { PhoneSettings } from "@/data/phone-settings";
import { Text } from "@/ui/text";
import { GIB_BITS_MAC, PairGibMac } from "./units-fixtures";

const NOW = new Date(2026, 10, 24, 14, 0).getTime();
// The local mock host's vitals: 220 GB free is 205 GiB; 1.25 MB/s down is 10 Mb/s
// and 148 KB/s up is 1.2 Mb/s.
const FREE_DECIMAL = /220 GB free/;
const FREE_BINARY = /205 GiB free/;
const BYTE_RATE = "↓ 1.3 MB/s ↑ 148 KB/s";
const BIT_RATE = "↓ 10.0 Mb/s ↑ 1.2 Mb/s";

const routes = getMockContext({
  _layout: () => (
    <>
      <PairGibMac />
      <Stack />
    </>
  ),
  "(hosts)/_layout": HostsLayout,
  "(hosts)/index": HostsRoute,
  "(hosts)/[host]/index": () => <Text variant="title">Host</Text>,
});

beforeEach(() => {
  jest.useFakeTimers({ now: NOW });
  mockAppState();
});

afterEach(() => {
  jest.useRealTimers();
});

/** Renders the hosts list on the local mock host and reports every row visible. */
async function renderHosts(settings: Partial<PhoneSettings>) {
  const transport = createMockTransport({ historyRows: 2 });
  const result = await renderWithProviders(
    <ExpoRoot context={routes} location="/(hosts)" />,
    { transport, settings, demo: true }
  );
  await screen.findByLabelText("Hosts list");
  await waitFor(() => expect(screen.queryByText("Loading hosts…")).toBeNull());
  const records = result.client.getQueryData<HostRecord[]>(hostKeys.list());
  await fireEvent(screen.getByLabelText("Hosts list"), "viewableItemsChanged", {
    viewableItems: (records ?? []).map(({ id }) => ({ key: id })),
  });
}

/** The row's Network reading, "↓ 1.3 MB/s" and the like. */
function downloadReading() {
  return screen.getByText(/^↓ /);
}

test("a phone paired with no Mac reads the hosts list in GB and bytes per second", async () => {
  await renderHosts({ units: null });

  expect(await screen.findByText(FREE_DECIMAL)).toBeOnTheScreen();
  expect(downloadReading()).toHaveTextContent(BYTE_RATE);
  expect(screen.queryByText(/GiB/)).toBeNull();
});

test("a phone paired with a GiB, bits/s Mac reads the hosts list in GiB and bits per second", async () => {
  await renderHosts({ units: GIB_BITS_MAC });

  expect(await screen.findByText(FREE_BINARY)).toBeOnTheScreen();
  expect(downloadReading()).toHaveTextContent(BIT_RATE);
  expect(screen.queryByText(FREE_DECIMAL)).toBeNull();
});

test("pairing a GiB, bits/s Mac later switches the open hosts list without a relaunch", async () => {
  await renderHosts({ units: null });
  expect(await screen.findByText(FREE_DECIMAL)).toBeOnTheScreen();

  await fireEvent.press(screen.getByRole("button", { name: "Pair GiB Mac" }));

  expect(await screen.findByText(FREE_BINARY)).toBeOnTheScreen();
  expect(downloadReading()).toHaveTextContent(BIT_RATE);
  expect(screen.queryByText(FREE_DECIMAL)).toBeNull();
});
