import "react-native-gesture-handler/jestSetup";

import { eventLabel } from "@core/events";
import { formatClockSeconds, formatHistoryTime } from "@core/format";
import { MOCK_HOST_ID } from "@core/mock/fixtures";
import { createMockTransport } from "@core/mock-transport";
import { DAY_MS, HOUR_MS, MINUTE_MS } from "@core/time-grid";
import { afterEach, beforeEach, expect, jest, test } from "@jest/globals";
import { eventsReply } from "@test/helpers/history-replies";
import {
  layoutChart,
  MODULE_TEST_NOW as now,
  observeHistory,
  openModule,
  PROCESS_EVENT as record,
  setModuleClock,
} from "@test/helpers/module-screen";
import { headerRightItem } from "@test/helpers/native-tree";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react-native";
import { router } from "expo-router";

beforeEach(setModuleClock);

afterEach(() => {
  jest.useRealTimers();
});

test("the native right item starts at 15m, and quick ranges and More each ask once", async () => {
  const transport = createMockTransport({ autoTick: false, historyRows: 2 });
  const early = {
    ...record,
    ts_ms: now - HOUR_MS - 1000,
    detail: {
      ...record.detail,
      kind: "sustained_process" as const,
      process: "Early worker",
      cpu_pct: 80,
      secs: 30,
    },
  };
  const history = observeHistory(transport, eventsReply([early, record]));
  const view = await openModule(transport, "cpu");
  await layoutChart();

  const initial = await screen.findByRole("tab", {
    name: "15m, History range",
    selected: true,
  });
  const rightItem = headerRightItem(view.container);
  if (!rightItem) throw new Error("No native right item for the history range");
  expect(screen.getAllByRole("tab")).toHaveLength(3);
  expect(within(rightItem).getAllByRole("tab")).toHaveLength(3);
  expect(within(rightItem).getByTestId("segment-thumb")).toBeOnTheScreen();
  expect(
    await screen.findByText(formatClockSeconds(record.ts_ms))
  ).toBeOnTheScreen();
  expect(history.charts()).toHaveLength(1);
  const first = history.charts().at(-1);
  expect((first?.to_ms ?? 0) - (first?.from_ms ?? 0)).toBe(15 * MINUTE_MS);

  expect(screen.queryByText(eventLabel(early))).not.toBeOnTheScreen();
  await fireEvent.press(screen.getByRole("tab", { name: "1h, History range" }));
  await waitFor(() => expect(history.charts()).toHaveLength(2));
  const hour = history.charts().at(-1);
  expect((hour?.to_ms ?? 0) - (hour?.from_ms ?? 0)).toBe(HOUR_MS);
  await fireEvent.press(initial);
  await waitFor(() => expect(history.charts()).toHaveLength(3));
  await fireEvent.press(
    screen.getByRole("tab", { name: "More, History range" })
  );
  expect(
    screen.queryByRole("button", { name: "Last 30 days" })
  ).not.toBeOnTheScreen();
  expect(screen.getByRole("button", { name: "Last 1 day" })).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole("button", { name: "Last 7 days" }));
  expect(screen.queryByRole("button", { name: "Done" })).not.toBeOnTheScreen();
  expect(screen.getByRole("tab", { name: "7d, History range" })).toBeSelected();
  expect(history.charts()).toHaveLength(4);
  const week = history.charts().at(-1);
  expect((week?.to_ms ?? 0) - (week?.from_ms ?? 0)).toBe(7 * DAY_MS);
  expect(week).toMatchObject({
    host: MOCK_HOST_ID,
    series: [
      { metric: "cpu.total", labels: [] },
      { metric: "cpu.system", labels: [] },
    ],
    events_for: "cpu",
  });
  expect(
    await screen.findByText(formatHistoryTime(record.ts_ms, true))
  ).toBeOnTheScreen();
});

test("Memory opens with the hour selected on CPU and requests an hour of history", async () => {
  const transport = createMockTransport({ autoTick: false, historyRows: 2 });
  const history = observeHistory(transport);
  await openModule(transport, "cpu");
  await fireEvent.press(
    await screen.findByRole("tab", { name: "1h, History range" })
  );
  await act(() =>
    router.push({
      pathname: "/(hosts)/[host]/[module]",
      params: { host: MOCK_HOST_ID, module: "memory" },
    })
  );
  await layoutChart();
  expect(screen.getByRole("tab", { name: "1h, History range" })).toBeSelected();
  await waitFor(() => {
    const memory = history
      .charts()
      .find(({ events_for }) => events_for === "memory");
    expect((memory?.to_ms ?? 0) - (memory?.from_ms ?? 0)).toBe(HOUR_MS);
  });
});

test("More shows the saved six-hour window and its selected row when a module reopens", async () => {
  const transport = createMockTransport({ autoTick: false, historyRows: 2 });
  await openModule(transport, "cpu");
  await fireEvent.press(
    await screen.findByRole("tab", { name: "More, History range" })
  );
  expect(
    screen.getByRole("header", { name: "History range" })
  ).toBeOnTheScreen();
  expect(screen.getAllByRole("button", { name: /^Last / })).toEqual(
    [
      "Last 5 minutes",
      "Last 15 minutes",
      "Last 30 minutes",
      "Last 1 hour",
      "Last 3 hours",
      "Last 6 hours",
      "Last 12 hours",
      "Last 1 day",
      "Last 2 days",
      "Last 7 days",
    ].map((name) => screen.getByRole("button", { name }))
  );
  expect(
    screen.getByRole("button", { name: "Last 15 minutes" })
  ).toBeSelected();
  await fireEvent.press(screen.getByRole("button", { name: "Last 6 hours" }));
  expect(screen.getByRole("tab", { name: "6h, History range" })).toBeSelected();

  await act(() => router.replace("/settings"));
  expect(await screen.findByText("Elsewhere")).toBeOnTheScreen();
  await act(() =>
    router.push({
      pathname: "/(hosts)/[host]/[module]",
      params: { host: MOCK_HOST_ID, module: "network" },
    })
  );
  const sixHours = await screen.findByRole("tab", {
    name: "6h, History range",
    selected: true,
  });
  await fireEvent.press(sixHours);
  expect(screen.getAllByRole("button", { selected: true })).toEqual([
    screen.getByRole("button", { name: "Last 6 hours" }),
  ]);
});

test("the range can be changed while the host status is pending", async () => {
  const transport = createMockTransport({ autoTick: false });
  const ready =
    Promise.withResolvers<
      Awaited<ReturnType<typeof transport.listRemoteHosts>>
    >();
  jest.spyOn(transport, "listRemoteHosts").mockReturnValueOnce(ready.promise);
  await openModule(transport, "cpu");
  expect(await screen.findByLabelText("Loading CPU…")).toHaveProp(
    "accessibilityState",
    { busy: true }
  );
  await fireEvent.press(screen.getByRole("tab", { name: "1h, History range" }));
  await act(async () => ready.resolve([]));
  await waitFor(() =>
    expect(screen.queryByLabelText("Loading CPU…")).not.toBeOnTheScreen()
  );
  expect(
    screen.getByRole("tab", { name: "1h, History range", selected: true })
  ).toBeOnTheScreen();
});
