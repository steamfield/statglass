import "react-native-gesture-handler/jestSetup";

import { eventLabel } from "@core/events";
import { formatClockSeconds } from "@core/format";
import type { Event } from "@core/generated/types";
import { createMockTransport } from "@core/mock-transport";
import { MINUTE_MS } from "@core/time-grid";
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
import { screen } from "@testing-library/react-native";

beforeEach(setModuleClock);

afterEach(() => {
  jest.useRealTimers();
});

test("network identifies both series before scrubbing and history mounts only visible event rows", async () => {
  const transport = createMockTransport({ autoTick: false, historyRows: 2 });
  const events = Array.from(
    { length: 60 },
    (_, index) =>
      ({
        ...record,
        ts_ms: record.ts_ms + index * 1000,
        detail: {
          kind: "alert",
          rule_id: "network-download",
          rule_name: "Download",
          cause: {
            type: "threshold",
            metric: "net.rx_total",
            labels: [],
            value: index,
            op: "gt",
            threshold: 0,
            for_secs: 0,
          },
        },
      }) satisfies Event
  );
  observeHistory(transport, eventsReply(events));
  await openModule(transport, "network");
  await layoutChart();
  const first = events.at(0);
  const last = events.at(-1);
  if (!first || !last) throw new Error("The event list needs two endpoints");
  expect(await screen.findByText(eventLabel(last))).toBeOnTheScreen();
  expect(screen.queryByText(eventLabel(first))).not.toBeOnTheScreen();
  expect(screen.getByText("Download")).toBeOnTheScreen();
  expect(screen.getByText("Upload")).toBeOnTheScreen();
  expect(screen.getByText(/^↓ Download · /)).toBeOnTheScreen();
  expect(screen.getByText(/^↑ Upload · /)).toBeOnTheScreen();
});

test("colliding events share two chart pills and keep the event list", async () => {
  const transport = createMockTransport({ autoTick: false });
  const clustered = Array.from(
    { length: 5 },
    (_, i): Event => ({
      ...record,
      ts_ms: now - 10 * MINUTE_MS + 1000 * i,
      detail: {
        kind: "sustained_process",
        process: `Build worker ${i}`,
        cpu_pct: 90,
        secs: 30,
      },
    })
  );
  observeHistory(transport, eventsReply(clustered));
  await openModule(transport, "cpu");
  await layoutChart();
  await layoutChart("history-chart-plot");
  const pills = await screen.findAllByLabelText(/^Build worker /);
  expect(pills.map(({ props }) => props.accessibilityLabel)).toEqual([
    "Build worker 0 at 90% CPU for 30 s",
    "Build worker 1 at 90% CPU for 30 s +3",
  ]);
  expect(
    screen.getByText(formatClockSeconds(now - 10 * MINUTE_MS))
  ).toBeOnTheScreen();
});
