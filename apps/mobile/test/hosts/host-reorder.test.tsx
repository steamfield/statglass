/** Direct host moves, using the list's native callbacks and real settings writer. */
import { createMockTransport } from "@core/mock-transport";
import { hostKeys } from "@core/query-keys";
import { afterEach, beforeEach, expect, jest, test } from "@jest/globals";
import { mockAppState } from "@test/helpers/mock-app-state";
import { renderWithProviders } from "@test/render";
import { ExpoRoot, Stack } from "expo-router";
import {
  act,
  fireEvent,
  getMockContext,
  screen,
} from "expo-router/testing-library";
import { AccessibilityInfo, Alert, Text } from "react-native";
import ReorderableList, {
  type ReorderableListProps,
} from "react-native-reorderable-list";
import { PhoneSettingsProvider } from "@/data/phone-settings";
import { HostsList } from "@/hosts/hosts-list";

jest.mock("react-native-reorderable-list", () => {
  const list = jest.requireActual<
    typeof import("react-native-reorderable-list")
  >("react-native-reorderable-list");
  return {
    ...list,
    __esModule: true,
    default: jest.fn((props: ReorderableListProps<unknown>) => (
      <list.default {...props} />
    )),
  };
});

const roster = () =>
  createMockTransport({
    autoTick: false,
    scenarios: ["hosts-dashboard", "host-incompatible"],
    historyRows: 2,
  });
const open = jest.fn();
const routes = getMockContext({
  _layout: () => <Stack />,
  index: () => <HostsList onOpen={open} onDemo={() => {}} onPair={() => {}} />,
  other: () => <Text>Other</Text>,
});

beforeEach(() => {
  jest.useFakeTimers();
  mockAppState();
  open.mockClear();
});
afterEach(() => {
  jest.useRealTimers();
});

async function launch(transport: ReturnType<typeof roster>, demo = false) {
  let saved = JSON.stringify({ hostOrder: ["remote-build"] });
  const write = jest.fn((text: string) => {
    saved = text;
  });
  const view = await renderWithProviders(
    <PhoneSettingsProvider storage={{ read: () => saved, write }}>
      <ExpoRoot context={routes} location="/" />
    </PhoneSettingsProvider>,
    { transport, demo }
  );
  await screen.findByRole("button", { name: /^offline, Linux, Offline/ });
  const list = jest.mocked(ReorderableList).mock.lastCall?.[0];
  if (!list?.onDragStart || !list.onDragEnd)
    throw new Error("Hosts must be directly reorderable");
  return { ...view, read: () => JSON.parse(saved), write, list };
}
test("moves an offline machine directly on Hosts and leaves the real order alone in demo", async () => {
  const transport = roster();
  const records = await transport.listHosts();
  const announce = jest
    .spyOn(AccessibilityInfo, "announceForAccessibility")
    .mockImplementation(() => {});
  const { read } = await launch(transport, true);
  const rows = () =>
    screen
      .getAllByRole("button", { name: /, (macOS|Linux),/ })
      .map((row) => row.props.accessibilityLabel.split(",")[0]);
  const initial = records.map((record) => record.display_name);
  expect(rows()).toEqual(initial);
  const offline = await screen.findByRole("button", {
    name: /^offline, Linux, Offline/,
  });
  expect(offline.props.accessibilityActions).toEqual(
    expect.arrayContaining([{ name: "moveToTop", label: "Move to top" }])
  );
  await fireEvent(offline, "accessibilityAction", {
    nativeEvent: { actionName: "moveToTop" },
  });
  expect(rows()).toEqual([
    "offline",
    ...initial.filter((name) => name !== "offline"),
  ]);
  expect(announce).toHaveBeenCalledWith(`offline, 1 of ${records.length}`);
  expect(screen.queryByText("Touch and hold a machine to move it")).toBeNull();
  await act(() => jest.advanceTimersByTimeAsync(500));
  expect(read()).toMatchObject({
    hostOrder: ["remote-build"],
    demoHostOrder: [
      "remote-offline",
      ...records.map((h) => h.id).filter((id) => id !== "remote-offline"),
    ],
  });
});

test("holding without movement stays on Hosts and a changed drop saves the whole roster", async () => {
  const transport = roster();
  const ids = (await transport.listHosts())
    .map((h) => h.id)
    .filter((id) => id !== "remote-build");
  const { list, write, read } = await launch(transport);
  await act(() => {
    list.onDragStart?.({ index: 1 });
    list.onDragEnd?.({ from: 1, to: 1, cancelled: false });
  });
  await act(() => jest.advanceTimersByTimeAsync(500));
  expect(write.mock.calls).toEqual([]);
  expect(open.mock.calls).toEqual([]);
  const order = ["remote-build", ...ids];
  const from = order.indexOf("remote-offline");
  const refresh = () =>
    screen.container.queryAll((node) => node.type === "RCTRefreshControl")[0];
  expect(refresh()).toBeDefined();
  await act(() => list.onDragStart?.({ index: from }));
  expect(refresh()).toBeUndefined();
  await act(() => {
    list.onDragEnd?.({ from, to: 0, cancelled: false });
    list.onReorder({ from, to: 0 });
  });
  await act(() => jest.advanceTimersByTimeAsync(500));
  expect(refresh()).toBeDefined();
  expect(read()).toMatchObject({
    hostOrder: [
      "remote-offline",
      ...order.filter((id) => id !== "remote-offline"),
    ],
    cardOrder: null,
    demoHostOrder: [],
  });
  expect(open.mock.calls).toEqual([]);
});

test("a roster change during pickup invalidates the drop even if the original order returns", async () => {
  const transport = roster();
  const records = await transport.listHosts();
  const { list, write, client } = await launch(transport);
  await act(() => list.onDragStart?.({ index: 1 }));
  await act(async () => {
    client.setQueryData(hostKeys.list(), records.slice(1));
    await jest.advanceTimersByTimeAsync(1);
  });
  await act(async () => {
    client.setQueryData(hostKeys.list(), records);
    await jest.advanceTimersByTimeAsync(1);
  });
  await act(() => {
    list.onDragEnd?.({ from: 1, to: 0, cancelled: false });
    list.onReorder({ from: 1, to: 0 });
  });
  await act(() => jest.advanceTimersByTimeAsync(500));
  expect(write.mock.calls).toEqual([]);
  expect(open.mock.calls).toEqual([]);
});

test("failed host order writes restore the list and tell the user", async () => {
  const { list, write } = await launch(roster());
  const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  jest.spyOn(console, "warn").mockImplementation(() => {});
  write.mockImplementationOnce(() => {
    throw new Error("Full disk");
  });
  const first = () =>
    screen.getAllByRole("button", { name: /, (macOS|Linux),/ })[0];
  await act(() => {
    list.onDragStart?.({ index: 1 });
    list.onDragEnd?.({ from: 1, to: 0, cancelled: false });
    list.onReorder({ from: 1, to: 0 });
  });
  expect(first()).toHaveAccessibleName(/^MacBook Pro,/);
  await act(() => jest.advanceTimersByTimeAsync(500));
  expect(first()).toHaveAccessibleName(/^build,/);
  expect(alert).toHaveBeenCalledWith(
    "Couldn't save settings. Nothing changed."
  );
});
