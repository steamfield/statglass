import "react-native-gesture-handler/jestSetup";

import { createMockTransport } from "@core/mock-transport";
import { afterEach, beforeEach, expect, jest, test } from "@jest/globals";
import {
  layoutChart,
  openModule,
  setModuleClock,
  waitForLiveSubscriber,
  watchHistory,
} from "@test/helpers/module-screen";
import { act, screen, waitFor } from "@testing-library/react-native";
import * as ReactNative from "react-native";

/** Pin window dimensions so useWindowDimensions reports the test's fontScale. */
const textAt = (fontScale: number) =>
  jest
    .spyOn(ReactNative.Dimensions, "get")
    .mockReturnValue({ width: 390, height: 844, scale: 3, fontScale });

beforeEach(setModuleClock);

afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

const CASES = [
  { label: "default text size on a narrow card", fontScale: 1, width: 240 },
  { label: "default text size on a wide card", fontScale: 1, width: 600 },
  { label: "accessibility text size", fontScale: 2.35, width: 300 },
] as const;

test.each(CASES)(
  "CPU cores heatmap requests 60 columns at $label",
  async ({ fontScale, width }) => {
    textAt(fontScale);
    const transport = createMockTransport({ autoTick: false });
    const { read } = watchHistory(transport);
    await openModule(transport, "cpu");
    await screen.findByTestId("core-heatmap-layout");

    const coreRequests = () =>
      read.mock.calls
        .map(([request]) => request)
        .filter((request) => request.series[0]?.metric === "cpu.load");
    expect(coreRequests()).toHaveLength(0);

    await layoutChart("core-heatmap-layout", width);
    await waitFor(() => expect(coreRequests()).toHaveLength(1));
    expect(coreRequests()[0]?.max_points).toBe(60);

    await layoutChart("core-heatmap-layout", width === 600 ? 240 : 600);
    expect(coreRequests()).toHaveLength(1);
  }
);

test.each(CASES)(
  "thermal history heatmap requests 60 columns at $label",
  async ({ fontScale, width }) => {
    textAt(fontScale);
    const transport = createMockTransport({ autoTick: false, historyRows: 2 });
    const { read } = watchHistory(transport);
    await openModule(transport, "power");
    await waitForLiveSubscriber(transport);
    await act(() => transport.tick());
    await screen.findByTestId("thermal-heatmap-layout");

    const thermalRequests = () =>
      read.mock.calls
        .map(([request]) => request)
        .filter((request) => request.series[0]?.metric === "thermal.zone");
    expect(thermalRequests()).toHaveLength(0);

    await layoutChart("thermal-heatmap-layout", width);
    await waitFor(() => expect(thermalRequests()).toHaveLength(1));
    expect(thermalRequests()[0]?.max_points).toBe(60);

    await layoutChart("thermal-heatmap-layout", width === 600 ? 240 : 600);
    expect(thermalRequests()).toHaveLength(1);
  }
);
