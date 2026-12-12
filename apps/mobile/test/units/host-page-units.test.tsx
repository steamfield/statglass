import { MOCK_HOST_ID } from "@core/mock/fixtures";
import { createMockTransport } from "@core/mock-transport";
import { afterEach, beforeEach, expect, jest, test } from "@jest/globals";
import { mockAppState } from "@test/helpers/mock-app-state";
import { renderWithProviders } from "@test/render";
import { act, screen, waitFor } from "@testing-library/react-native";
import { ExpoRoot, Stack } from "expo-router";
import { getMockContext } from "expo-router/testing-library";
import { AccessibilityInfo, View } from "react-native";
import type { PhoneSettings } from "@/data/phone-settings";
import { HostScreen } from "@/host";
import { GIB_BITS_MAC } from "./units-fixtures";

const context = getMockContext({
  _layout: () => <Stack />,
  "(hosts)/index": () => <View />,
  "(hosts)/[host]/index": HostScreen,
  "(hosts)/[host]/[module]": () => <View />,
});

beforeEach(() => {
  jest.useFakeTimers({ now: Date.UTC(2026, 10, 24, 15, 2) });
  mockAppState();
  jest
    .spyOn(AccessibilityInfo, "isReduceMotionEnabled")
    .mockResolvedValue(true);
});

afterEach(() => {
  jest.useRealTimers();
});

async function openHostPage(settings: Partial<PhoneSettings>) {
  const transport = createMockTransport({ autoTick: false, historyRows: 2 });
  await renderWithProviders(
    <ExpoRoot
      context={context}
      location={new URL(`statglass:///${MOCK_HOST_ID}`)}
    />,
    { transport, settings }
  );
  await waitFor(() => expect(transport.subscriberCount()).toBe(1));
  await act(() => transport.tick());
  await screen.findByText("Live · 1s");
}

/** The host page's card with this VoiceOver label (the card and its pressable both carry it). */
function card(label: string) {
  return screen.getAllByLabelText(label)[0];
}

// The mock's first tick: 17.6 GB used (16.4 GiB), 5.2 KB/s up and 27.6 KB/s down.
// The installed size reads "24 GB" in both modes, as on the desktop.

test("a phone paired with no Mac reads the host page's cards in GB and bytes per second", async () => {
  await openHostPage({ units: null });

  expect(card("Memory, 17.6 / 24 GB")).toBeOnTheScreen();
  expect(
    card("Network, Upload 5.2 KB/s, Download 27.6 KB/s")
  ).toBeOnTheScreen();
});

test("a phone paired with a GiB, bits/s Mac reads the host page's cards in GiB and bits per second", async () => {
  await openHostPage({ units: GIB_BITS_MAC });

  expect(card("Memory, 16.4 / 24 GB")).toBeOnTheScreen();
  expect(
    card("Network, Upload 41.6 Kb/s, Download 221 Kb/s")
  ).toBeOnTheScreen();
  expect(screen.queryByLabelText(/Memory, 17\.6/)).toBeNull();
});
