import "react-native-gesture-handler/jestSetup";

import type { HostId } from "@core/generated/types";
import { MOCK_HOST_ID } from "@core/mock/fixtures";
import { createMockTransport } from "@core/mock-transport";
import { afterEach, expect, jest, test } from "@jest/globals";
import {
  EDGE,
  routes,
  rows,
  SECOND,
  startRing,
} from "@test/helpers/cpu-series";
import { setModuleClock } from "@test/helpers/module-screen";
import { renderWithProviders } from "@test/render";
import { fireEvent, screen } from "@testing-library/react-native";
import { ExpoRoot } from "expo-router";
import { useState } from "react";
import { Pressable } from "react-native";
import { useHostLiveSubscription } from "@/data/live";
import { useRingBuckets } from "@/data/ring-buckets";
import { Text } from "@/ui/text";

afterEach(() => {
  jest.useRealTimers();
});
function RingProbe() {
  useHostLiveSubscription(MOCK_HOST_ID);
  const [host, setHost] = useState<HostId>(MOCK_HOST_ID);
  const [enabled, setEnabled] = useState(true);
  const ring = useRingBuckets(host, ["cpu.total"], SECOND, 3, { enabled });
  const drawn =
    ring.endMs === null
      ? "no rows"
      : `${ring.endMs}: ${ring.values["cpu.total"]?.join(",")}`;
  return (
    <>
      <Text variant="body">{drawn}</Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Disable"
        onPress={() => setEnabled(false)}
      />
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Other host"
        onPress={() => setHost("other-host")}
      />
    </>
  );
}

test.each([
  ["disabled", "Disable"],
  ["moved to a host with no rows", "Other host"],
])("ring buckets read nothing once %s", async (_case, button) => {
  setModuleClock();
  const transport = createMockTransport({ autoTick: false, historyRows: 0 });
  await renderWithProviders(
    <ExpoRoot context={routes(RingProbe)} location="/" />,
    { transport }
  );
  await startRing(transport, rows(3, [20, 5]));
  expect(await screen.findByText(`${EDGE}: 20,20,20`)).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole("button", { name: button }));
  expect(await screen.findByText("no rows")).toBeOnTheScreen();
});

function BadGrid({ bucketMs, count }: { bucketMs: number; count: number }) {
  useRingBuckets(MOCK_HOST_ID, ["cpu.total"], bucketMs, count);
  return null;
}

test.each([
  [0, 3],
  [Number.NaN, 3],
  [SECOND, 0],
])("ring buckets of %p ms × %p reject the grid", async (bucketMs, count) => {
  const transport = createMockTransport({ autoTick: false, historyRows: 0 });
  const log = jest.spyOn(console, "error").mockImplementation(() => {});
  try {
    await expect(
      renderWithProviders(<BadGrid bucketMs={bucketMs} count={count} />, {
        transport,
      })
    ).rejects.toThrow(RangeError);
  } finally {
    log.mockRestore();
  }
});
