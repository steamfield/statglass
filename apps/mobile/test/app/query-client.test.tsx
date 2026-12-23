import type { CommandError } from "@core/generated/types";
import { MOCK_HOST_ID } from "@core/mock/fixtures";
import { createMockTransport } from "@core/mock-transport";
import { CPU_HERO } from "@core/module-hero";
import { appKeys, historyKeys, hostKeys } from "@core/query-keys";
import { unwrap } from "@core/transport";
import { afterEach, expect, jest, test } from "@jest/globals";
import { useMutation } from "@tanstack/react-query";
import { mockAppState } from "@test/helpers/mock-app-state";
import { renderWithProviders } from "@test/render";
import { act, fireEvent, screen, waitFor } from "@testing-library/react-native";
import { ExpoRoot } from "expo-router";
import { getMockContext } from "expo-router/build/testing-library/mock-config";
import { Pressable, Text } from "react-native";
import { type ModuleRead, useModuleHistory } from "@/data/history";
import type { PhoneTransport } from "@/data/seam";
import { useSetPhoneTransport } from "@/data/transport-context";
import { createQueryClient } from "@/lib/query-client";

afterEach(() => {
  jest.useRealTimers();
});

function SwitchTransport({ to }: { to: PhoneTransport }) {
  const setTransport = useSetPhoneTransport();
  return (
    <Pressable
      accessibilityRole="button"
      onPress={() => setTransport(to, false)}
    >
      <Text>Switch transport</Text>
    </Pressable>
  );
}

test("a transport swap drops host reads and history and retains app queries", async () => {
  const transport = createMockTransport();
  const next = createMockTransport({ scenarios: ["linux"] });
  const { client } = await renderWithProviders(<SwitchTransport to={next} />, {
    transport,
  });
  const hosts = await transport.listHosts();
  const host = hosts[0]?.id ?? "demo";
  const history = historyKeys.hostHistory(
    host,
    [{ metric: "cpu.total", labels: [] }],
    { fromMs: 1, toMs: 2 },
    30
  );
  client.setQueryData(hostKeys.list(), hosts);
  client.setQueryData(history, "old history");
  client.setQueryData(appKeys.appearance, "dark");

  await fireEvent.press(
    screen.getByRole("button", { name: "Switch transport" })
  );
  expect(client.getQueryData(hostKeys.list())).toBeUndefined();
  expect(client.getQueryData(history)).toBeUndefined();
  expect(client.getQueryData(appKeys.appearance)).toBe("dark");
});

const CPU_READ: ModuleRead = {
  module: "cpu",
  selection: CPU_HERO.keys.map((metric) => ({ metric, labels: [] })),
  gridKeys: CPU_HERO.keys,
};

function HistoryReadout() {
  const history = useModuleHistory(
    MOCK_HOST_ID,
    CPU_READ,
    { fromMs: 0, toMs: 120_000, rolling: false },
    300,
    true
  );
  return (
    <Text>
      {history.data
        ? `History through ${history.data.complete_to_ms}`
        : "Loading history"}
    </Text>
  );
}

test("mounted history drops the last transport’s data while the next transport loads", async () => {
  jest.useFakeTimers();
  mockAppState();
  // The clocks give the two transports different pages: the first ends before
  // 120000 and the second at the edge of the 120000 window. The second one's
  // latency holds the loading state long enough to assert on it.
  const source = createMockTransport({
    historyRows: 1,
    autoTick: false,
    now: () => 110_000,
  });
  const next = createMockTransport({
    historyRows: 1,
    autoTick: false,
    now: () => 130_000,
    latencyMs: 100,
  });
  const page = await unwrap(
    source.hostHistory({
      host: MOCK_HOST_ID,
      series: [{ metric: "cpu.total", labels: [] }],
      from_ms: 0,
      to_ms: 120_000,
      max_points: 30,
      events_for: null,
    })
  );
  // useHostHistory pauses off-screen, so it needs a focused route.
  const context = getMockContext({
    index: () => (
      <>
        <HistoryReadout />
        <SwitchTransport to={next} />
      </>
    ),
  });
  const view = await renderWithProviders(
    <ExpoRoot context={context} location={new URL("statglass:///")} />,
    { transport: source }
  );
  expect(
    await screen.findByText(`History through ${page.complete_to_ms}`)
  ).toBeOnTheScreen();
  await fireEvent.press(
    screen.getByRole("button", { name: "Switch transport" })
  );
  expect(screen.getByText("Loading history")).toBeOnTheScreen();
  expect(
    screen.queryByText(`History through ${page.complete_to_ms}`)
  ).toBeNull();
  expect(await screen.findByText("History through 120000")).toBeOnTheScreen();
  await view.unmount();
});

const terminal: readonly CommandError[] = [
  { kind: "unknown_host", host: "missing" },
  { kind: "store_too_new", found: 2, supported: 1 },
  { kind: "invalid_argument", message: "Invalid host" },
];

test.each([
  { name: "plain Error", error: new Error("Read failed"), attempts: 2 },
  {
    name: "native-source",
    error: {
      source: "native",
      kind: "keychain",
      osStatus: -25300,
      message: "Phone key unavailable",
    },
    attempts: 1,
  },
])(
  "a $name rejection gets $attempts read attempts",
  async ({ error, attempts }) => {
    const client = createQueryClient();
    const queryFn = jest.fn(() => Promise.reject(error));
    try {
      await expect(
        client.fetchQuery({ queryKey: hostKeys.list(), queryFn, retryDelay: 0 })
      ).rejects.toBe(error);
      expect(queryFn).toHaveBeenCalledTimes(attempts);
    } finally {
      client.clear();
    }
  }
);

test.each(terminal)("a $kind read fails without retrying", async (error) => {
  const client = createQueryClient();
  const transport = createMockTransport();
  transport.failNext("listHosts", error);
  const queryFn = jest.fn(() => transport.listHosts());
  try {
    await expect(
      client.fetchQuery({ queryKey: hostKeys.list(), queryFn, retryDelay: 0 })
    ).rejects.toMatchObject({ error });
    expect(queryFn).toHaveBeenCalledTimes(1);
  } finally {
    client.clear();
  }
});

test.each([
  { kind: "internal", message: "Call failed" },
  { kind: "remote_busy", message: "Host is busy" },
  { kind: "store_busy", message: "Store is busy" },
] satisfies CommandError[])(
  "a $kind read failure retries once",
  async (error) => {
    jest.useFakeTimers();
    const client = createQueryClient();
    const transport = createMockTransport();
    transport.failNext("listHosts", error);
    transport.failNext("listHosts", error);
    const queryFn = jest.fn(() => transport.listHosts());
    try {
      const result = client.fetchQuery({ queryKey: hostKeys.list(), queryFn });
      const failure = expect(result).rejects.toMatchObject({ error });
      await act(() => jest.advanceTimersByTimeAsync(1000));
      await failure;
      expect(queryFn).toHaveBeenCalledTimes(2);
    } finally {
      client.clear();
      jest.useRealTimers();
    }
  }
);

function WriteStatus({ write }: { write: () => Promise<string> }) {
  const mutation = useMutation({ mutationFn: write });
  return (
    <Text onPress={() => mutation.mutate()}>
      {mutation.isError ? "write failed" : "idle"}
    </Text>
  );
}

test("does not retry a failed write", async () => {
  let attempts = 0;
  const write = async () => {
    attempts += 1;
    throw new Error("host refused");
  };

  await renderWithProviders(<WriteStatus write={write} />);
  await fireEvent.press(screen.getByText("idle"));

  expect(await screen.findByText("write failed")).toBeOnTheScreen();
  await waitFor(() => expect(attempts).toBe(1));
});
