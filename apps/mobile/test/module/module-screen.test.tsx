import "react-native-gesture-handler/jestSetup";

import { phoneCommandFailures } from "@core/mock/phone-errors";
import { createMockTransport } from "@core/mock-transport";
import { MINUTE_MS } from "@core/time-grid";
import { afterEach, beforeEach, expect, jest, test } from "@jest/globals";
import { cpuPage } from "@test/helpers/history-replies";
import {
  layoutChart,
  observeHistory,
  openModule,
  selectMoreRange,
  setModuleClock,
} from "@test/helpers/module-screen";
import { act, fireEvent, screen, waitFor } from "@testing-library/react-native";

beforeEach(setModuleClock);

afterEach(() => {
  jest.useRealTimers();
});

test("an offline host uses its last-seen host time on the module page", async () => {
  const transport = createMockTransport({
    scenarios: ["phone-errors"],
    autoTick: false,
    historyRows: 2,
  });
  await openModule(transport, "cpu", "phone-offline");
  expect(await screen.findByText("Offline since 14:02")).toBeOnTheScreen();
  expect(screen.queryByText(/Last synced through/)).toBeNull();
});

test("an unsupported module link gives an unavailable state without reading history", async () => {
  const transport = createMockTransport({ autoTick: false, historyRows: 2 });
  const read = jest.spyOn(transport, "hostHistory");
  await openModule(transport, "disk");
  expect(screen.getByText("This module isn’t available.")).toBeOnTheScreen();
  expect(read).not.toHaveBeenCalled();
});

// A host that predates range totals sends none.
const NO_TOTALS = { measured_ms: null, integral: null };

test("the stat strip keys Avg and Peak to the unlabelled lead series in the host reply", async () => {
  const transport = createMockTransport({ autoTick: false });
  observeHistory(transport, async (request) => ({
    status: "ok",
    data: {
      ...cpuPage(request),
      stats: [
        {
          key: { metric: "cpu.total", labels: [["scope", "other"]] },
          avg: 88,
          peak: 99,
          ...NO_TOTALS,
        },
        {
          key: { metric: "cpu.system", labels: [] },
          avg: 77,
          peak: 98,
          ...NO_TOTALS,
        },
        {
          key: { metric: "cpu.total", labels: [] },
          avg:
            (request.to_ms ?? 0) - request.from_ms === 15 * MINUTE_MS
              ? 12.5
              : null,
          peak:
            (request.to_ms ?? 0) - request.from_ms === 15 * MINUTE_MS
              ? 91
              : null,
          ...NO_TOTALS,
        },
      ],
    },
  }));
  await openModule(transport, "cpu");
  await layoutChart();
  await waitFor(() =>
    expect(screen.getByLabelText("Avg")).toHaveAccessibilityValue({
      text: "12.5%",
    })
  );
  expect(screen.getByLabelText("Peak")).toHaveAccessibilityValue({
    text: "91%",
  });
  expect(screen.getByLabelText("Total")).toHaveAccessibilityValue({
    text: "—",
  });
  await act(() => transport.tick());
  expect(screen.getByLabelText("Total")).toHaveAccessibilityValue({
    text: "18%",
  });
  await selectMoreRange("Last 5 minutes");
  await waitFor(() =>
    expect(screen.getByLabelText("Peak")).toHaveAccessibilityValue({
      text: "—",
    })
  );
  expect(screen.getByLabelText("Avg")).toHaveAccessibilityValue({ text: "—" });
});

test("a failed remote status read explains why the module cannot load", async () => {
  const transport = createMockTransport({
    scenarios: ["hosts-dashboard"],
    autoTick: false,
    historyRows: 2,
  });
  const [remote] = await transport.listRemoteHosts();
  if (!remote) throw new Error("The demo needs a remote host");
  transport.failNext("listRemoteHosts", phoneCommandFailures.statusEndpoint);
  transport.failNext("listRemoteHosts", phoneCommandFailures.statusEndpoint);
  const history = jest.spyOn(transport, "hostHistory");
  await openModule(transport, "cpu", remote.config.id);
  expect(
    await screen.findByRole(
      "alert",
      {
        name: "Couldn’t read connection status. Status endpoint unavailable.",
      },
      { timeout: 2000 }
    )
  ).toBeOnTheScreen();
  expect(history).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByRole("button", { name: "Retry" }));
  expect(
    await screen.findByRole("tab", {
      name: "15m, History range",
      selected: true,
    })
  ).toBeOnTheScreen();
  await waitFor(() =>
    expect(screen.queryByRole("alert")).not.toBeOnTheScreen()
  );
  expect(await screen.findByText("Connection off")).toBeOnTheScreen();
});
