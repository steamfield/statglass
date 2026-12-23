import type { HostHistoryRequest } from "@core/generated/types";
import { MOCK_HOST_ID } from "@core/mock/fixtures";
import { createMockTransport } from "@core/mock-transport";
import { afterEach, beforeEach, expect, jest, test } from "@jest/globals";
import { NOW, renderHosts } from "@test/helpers/hosts-list";
import { mockAppState } from "@test/helpers/mock-app-state";
import { showRows } from "@test/helpers/native-tree";
import { renderWithProviders } from "@test/render";
import { ExpoRoot, type Href, router, Stack } from "expo-router";
import {
  act,
  fireEvent,
  getMockContext,
  screen,
} from "expo-router/testing-library";
import HostsLayout from "@/app/(hosts)/_layout";
import HostsRoute from "@/app/(hosts)/index";
import { HostScreen } from "@/host";
import { ModuleScreen } from "@/module";
import { Text } from "@/ui/text";

const MINUTE = 60_000;
const hidden = { includeHiddenElements: true };

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(NOW);
  mockAppState();
});

afterEach(() => {
  jest.useRealTimers();
});

function lastRowRead(history: { mock: { calls: [HostHistoryRequest][] } }) {
  const request = history.mock.calls.at(-1)?.[0];
  if (!request || request.to_ms === null)
    throw new Error("Expected a bounded history request");
  return {
    windowMs: request.to_ms - request.from_ms,
    columns: request.max_points,
  };
}

test("the hosts header range control changes the rows' history window", async () => {
  const transport = createMockTransport({ historyRows: 2 });
  const history = jest.spyOn(transport, "hostHistory");
  await renderHosts(transport);
  await screen.findByRole("button", {
    name: /^MacBook Pro.*CPU history over the last 15 minutes(?!, loading)/,
  });
  expect(lastRowRead(history)).toEqual({ windowMs: 15 * MINUTE, columns: 60 });
  expect(screen.getAllByText("−15m", hidden)[0]).toBeOnTheScreen();
  // A fixed 0 to 100 scale: the 50% line halfway down the 72 pt plot, no ceiling label.
  const [plot] = screen.getAllByRole("image", { name: /^CPU history/ });
  const lines = plot?.queryAll(({ type }) => type === "RNSVGLine") ?? [];
  expect(lines.map(({ props }) => Number(props.y1))).toContain(36);
  expect(screen.queryByText("100%", hidden)).toBeNull();
  const [hour] = screen.getAllByRole("tab", { name: "1h, History range" });
  if (!hour) throw new Error("Expected the hosts header range control");
  await fireEvent.press(hour);
  expect(
    await screen.findByRole("button", {
      name: /^MacBook Pro.*CPU history over the last hour(?!, loading)/,
    })
  ).toBeOnTheScreen();
  expect(lastRowRead(history)).toEqual({ windowMs: 60 * MINUTE, columns: 60 });
  expect(screen.getAllByText("−1h", hidden)[0]).toBeOnTheScreen();
  expect(screen.getAllByText("−30m", hidden)[0]).toBeOnTheScreen();
  expect(screen.queryByText("−15m", hidden)).toBeNull();
});

const pagerRoutes = getMockContext({
  _layout: () => <Stack />,
  "(hosts)/_layout": HostsLayout,
  "(hosts)/index": HostsRoute,
  "(hosts)/[host]/index": HostScreen,
  "(hosts)/[host]/[module]": ModuleScreen,
  "settings/index": () => <Text variant="title">Settings screen</Text>,
});

test.each<[string, Href]>([
  ["a module page", `/${MOCK_HOST_ID}/cpu`],
  ["the host pager", `/${MOCK_HOST_ID}`],
])(
  "a range picked on %s shows in the list without a remount",
  async (_, path) => {
    const transport = createMockTransport({ autoTick: false, historyRows: 2 });
    const history = jest.spyOn(transport, "hostHistory");
    await renderWithProviders(
      <ExpoRoot context={pagerRoutes} location="/(hosts)" />,
      { transport, demo: true }
    );
    const list = await screen.findByLabelText("Hosts list");
    await showRows([MOCK_HOST_ID], list);
    await screen.findByRole("button", {
      name: /^MacBook Pro.*CPU history over the last 15 minutes/,
    });
    await act(() => router.push(path));
    const [hour] = await screen.findAllByRole("tab", {
      name: "1h, History range",
    });
    if (!hour) throw new Error("Expected the page's range control");
    await fireEvent.press(hour);
    await act(() => router.back());
    // The same list instance, not a new one.
    expect(screen.getByLabelText("Hosts list")).toBe(list);
    expect(
      await screen.findByRole("button", {
        name: /^MacBook Pro.*CPU history over the last hour(?!, loading)/,
      })
    ).toBeOnTheScreen();
    expect(lastRowRead(history)).toEqual({
      windowMs: 60 * MINUTE,
      columns: 60,
    });
  }
);
