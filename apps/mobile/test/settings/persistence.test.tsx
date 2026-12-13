/** Exercises phone settings through the storage adapter and the screens that use it. */
import { expect, jest, test } from "@jest/globals";
import { renderWithProviders } from "@test/render";
import { FakeNative } from "@test/transport/fake-native";
import { act, fireEvent, screen } from "@testing-library/react-native";
import { Alert, Appearance, Text } from "react-native";
import AppearanceSettings from "@/app/settings/appearance";
import DataSettings from "@/app/settings/data";
import { useDisplayUnits } from "@/data/display-units";
import {
  PhoneSettingsProvider,
  type PhoneSettingsStorage,
  usePhoneSettings,
} from "@/data/phone-settings";
import { createNativeTransport, NativeCoreBridge } from "@/transport";

const liveSwitch = () =>
  screen.getByRole("switch", { name: "Live updates on cellular" });

function storageFixture(initial: string | null = null) {
  let content = initial;
  return {
    read: jest.fn<PhoneSettingsStorage["read"]>(() => content),
    write: jest.fn<PhoneSettingsStorage["write"]>((text) => {
      content = text;
    }),
  };
}

async function renderSettings(storage: PhoneSettingsStorage) {
  return renderWithProviders(
    <PhoneSettingsProvider storage={storage}>
      <AppearanceSettings />
      <DataSettings />
    </PhoneSettingsProvider>,
    { settings: {} }
  );
}

test("waits for settings before showing children and applies the restored appearance", async () => {
  const storage = storageFixture();
  const read = Promise.withResolvers<string>();
  storage.read.mockReturnValueOnce(read.promise);
  const scheme = jest
    .spyOn(Appearance, "setColorScheme")
    .mockImplementation(() => undefined);
  const view = await renderSettings(storage);
  expect(screen.queryByRole("button", { name: "Dark" })).toBeNull();

  await act(() =>
    read.resolve(JSON.stringify({ appearance: "dark", liveOnCellular: false }))
  );
  expect(screen.getByRole("button", { name: "Dark" })).toBeSelected();
  expect(liveSwitch()).not.toBeChecked();
  expect(scheme).toHaveBeenLastCalledWith("dark");
  await view.rerender(
    <PhoneSettingsProvider storage={storage}>
      <DataSettings />
    </PhoneSettingsProvider>
  );
  expect(storage.read).toHaveBeenCalledTimes(1);
  expect(storage.write).not.toHaveBeenCalled();
});

test("debounces changes for 500 ms and restores them on the next mount", async () => {
  jest.useFakeTimers();
  const storage = storageFixture();
  try {
    const view = await renderSettings(storage);
    await fireEvent(liveSwitch(), "valueChange", false);
    await act(() => jest.advanceTimersByTimeAsync(250));
    await fireEvent.press(screen.getByRole("button", { name: "Dark" }));
    await act(() => jest.advanceTimersByTimeAsync(499));
    expect(storage.write).not.toHaveBeenCalled();
    await act(() => jest.advanceTimersByTimeAsync(1));
    expect(storage.write).toHaveBeenCalledTimes(1);

    await view.unmount();
    await renderSettings(storage);
    expect(storage.read).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("button", { name: "Dark" })).toBeSelected();
    expect(liveSwitch()).not.toBeChecked();
  } finally {
    jest.useRealTimers();
  }
});

test.each([
  "{broken",
  '{"hostOrder":null}',
  '{"chartWindowMs":12345}',
  '{"chartWindowMs":"900000"}',
])("uses defaults for corrupt settings %j", async (text) => {
  const warning = jest
    .spyOn(console, "warn")
    .mockImplementation(() => undefined);
  const storage = storageFixture(text);
  await renderSettings(storage);
  expect(screen.getByRole("button", { name: "System" })).toBeSelected();
  expect(liveSwitch()).toBeChecked();
  expect(warning).toHaveBeenCalledTimes(1);
  expect(warning).toHaveBeenCalledWith(
    "[phone settings] Could not read settings",
    expect.any(Error)
  );
  expect(storage.write).not.toHaveBeenCalled();
});

function ChartWindowProbe() {
  const windowMs = usePhoneSettings((settings) => settings.chartWindowMs);
  return <Text testID="chart-window">{windowMs}</Text>;
}

test("starts at the Mac's default chart window and restores a saved one", async () => {
  const fresh = await renderWithProviders(
    <PhoneSettingsProvider storage={storageFixture()}>
      <ChartWindowProbe />
    </PhoneSettingsProvider>,
    { settings: {} }
  );
  expect(screen.getByTestId("chart-window")).toHaveTextContent("900000");
  await fresh.unmount();

  await renderWithProviders(
    <PhoneSettingsProvider
      storage={storageFixture(JSON.stringify({ chartWindowMs: 21_600_000 }))}
    >
      <ChartWindowProbe />
    </PhoneSettingsProvider>,
    { settings: {} }
  );
  expect(screen.getByTestId("chart-window")).toHaveTextContent("21600000");
});

const saveFailure = ["Couldn't save settings. Nothing changed."];

test("alerts once per failed write and restores every field to the last save", async () => {
  jest.useFakeTimers();
  try {
    const storage = storageFixture();
    const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    const warning = jest
      .spyOn(console, "warn")
      .mockImplementation(() => undefined);
    await renderSettings(storage);
    await fireEvent.press(screen.getByRole("button", { name: "Dark" }));
    await act(() => jest.advanceTimersByTimeAsync(500));
    const failure = new Error("Disk unavailable");
    storage.write.mockRejectedValue(failure);
    for (const appearance of ["Light", "System"]) {
      await fireEvent.press(screen.getByRole("button", { name: appearance }));
      await fireEvent(liveSwitch(), "valueChange", false);
      expect(screen.getByRole("button", { name: appearance })).toBeSelected();
      expect(liveSwitch()).not.toBeChecked();
      await act(() => jest.advanceTimersByTimeAsync(500));
      expect(screen.getByRole("button", { name: "Dark" })).toBeSelected();
      expect(liveSwitch()).toBeChecked();
    }
    await act(() => jest.advanceTimersByTimeAsync(500));
    expect(alert.mock.calls).toEqual([saveFailure, saveFailure]);
    expect(warning.mock.calls).toEqual([
      ["[phone settings] Could not save settings", failure],
    ]);
  } finally {
    jest.useRealTimers();
  }
});

test("discards queued and debouncing edits on failure before saving a fresh change", async () => {
  jest.useFakeTimers();
  try {
    const storage = storageFixture('{"appearance":"dark"}');
    const write = Promise.withResolvers<void>();
    storage.write.mockReturnValueOnce(write.promise);
    const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    jest.spyOn(console, "warn").mockImplementation(() => {});
    const view = await renderSettings(storage);
    await fireEvent.press(screen.getByRole("button", { name: "Light" }));
    await act(() => jest.advanceTimersByTimeAsync(500));
    await fireEvent(liveSwitch(), "valueChange", false);
    await act(() => jest.advanceTimersByTimeAsync(500));
    await fireEvent.press(screen.getByRole("button", { name: "System" }));
    await act(() => write.reject(new Error("Disk full")));
    expect(screen.getByRole("button", { name: "Dark" })).toBeSelected();
    expect(liveSwitch()).toBeChecked();
    await act(() => jest.advanceTimersByTimeAsync(500));
    expect(await storage.read()).toBe('{"appearance":"dark"}');
    expect(alert.mock.calls).toEqual([saveFailure]);

    await fireEvent(liveSwitch(), "valueChange", false);
    await view.unmount();
    await renderSettings(storage);
    expect(screen.getByRole("button", { name: "Dark" })).toBeSelected();
    expect(liveSwitch()).not.toBeChecked();
  } finally {
    jest.useRealTimers();
  }
});

test("shows a failed data policy push inline until a later push succeeds", async () => {
  const native = new FakeNative();
  const warning = jest
    .spyOn(console, "warn")
    .mockImplementation(() => undefined);
  await renderWithProviders(
    <>
      <NativeCoreBridge />
      <DataSettings />
    </>,
    { transport: createNativeTransport(native), settings: {} }
  );
  native.call.mockResolvedValueOnce(
    JSON.stringify({
      status: "error",
      error: { kind: "internal", message: "Core is busy." },
    })
  );
  await fireEvent(liveSwitch(), "valueChange", false);
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Couldn’t apply the data setting. Core is busy."
  );
  expect(warning).toHaveBeenCalledTimes(1);
  await fireEvent(liveSwitch(), "valueChange", true);
  expect(screen.queryByRole("alert")).toBeNull();
});

function UnitsProbe() {
  const display = useDisplayUnits();
  const stored = usePhoneSettings((settings) => settings.units);
  const windowMs = usePhoneSettings((settings) => settings.chartWindowMs);
  return (
    <>
      <Text testID="display-units">{`${display.bytes}:${display.rate}`}</Text>
      <Text testID="stored-units">
        {stored ? `${stored.memory}:${stored.network}` : "none"}
      </Text>
      <Text testID="chart-window">{windowMs}</Text>
    </>
  );
}

test("defaults display units on an upgraded phone with no stored units and restores valid units", async () => {
  const upgraded = await renderWithProviders(
    <PhoneSettingsProvider
      storage={storageFixture(
        JSON.stringify({ appearance: "dark", liveOnCellular: false })
      )}
    >
      <AppearanceSettings />
      <UnitsProbe />
    </PhoneSettingsProvider>,
    { settings: {} }
  );
  expect(screen.getByRole("button", { name: "Dark" })).toBeSelected();
  expect(screen.getByTestId("stored-units")).toHaveTextContent("none");
  expect(screen.getByTestId("display-units")).toHaveTextContent("GB:MBps");
  await upgraded.unmount();

  await renderWithProviders(
    <PhoneSettingsProvider
      storage={storageFixture(
        JSON.stringify({
          units: { memory: "binary", network: "bits_per_sec" },
        })
      )}
    >
      <UnitsProbe />
    </PhoneSettingsProvider>,
    { settings: {} }
  );
  expect(screen.getByTestId("stored-units")).toHaveTextContent(
    "binary:bits_per_sec"
  );
  expect(screen.getByTestId("display-units")).toHaveTextContent("GiB:Mbps");
});

test.each([
  { memory: "terabytes", network: "bytes_per_sec" },
  { memory: "binary", network: "packets_per_sec" },
  { memory: "binary" },
  "binary",
  42,
  [],
])(
  "drops invalid stored units %j leniently without resetting other settings",
  async (badUnits) => {
    const warning = jest
      .spyOn(console, "warn")
      .mockImplementation(() => undefined);
    const storage = storageFixture(
      JSON.stringify({
        appearance: "dark",
        liveOnCellular: false,
        chartWindowMs: 21_600_000,
        units: badUnits,
      })
    );
    await renderWithProviders(
      <PhoneSettingsProvider storage={storage}>
        <AppearanceSettings />
        <DataSettings />
        <UnitsProbe />
      </PhoneSettingsProvider>,
      { settings: {} }
    );
    expect(screen.getByRole("button", { name: "Dark" })).toBeSelected();
    expect(liveSwitch()).not.toBeChecked();
    expect(screen.getByTestId("chart-window")).toHaveTextContent("21600000");
    expect(screen.getByTestId("stored-units")).toHaveTextContent("none");
    expect(screen.getByTestId("display-units")).toHaveTextContent("GB:MBps");
    expect(warning).not.toHaveBeenCalled();
  }
);

function RestoredPreferences() {
  const {
    hiddenCards,
    cardOrder,
    openLastHost,
    lastHost,
    hostOrder,
    appearance,
  } = usePhoneSettings((s) => s);
  return (
    <Text>
      {JSON.stringify({
        hiddenCards,
        cardOrder,
        openLastHost,
        lastHost,
        hostOrder,
        appearance,
      })}
    </Text>
  );
}

test("repairs dashboard and launch preferences independently without losing host order", async () => {
  const storage = storageFixture(
    JSON.stringify({
      hiddenCards: ["gpu", "bogus", "gpu", 4],
      cardOrder: ["memory", "memory", "x"],
      openLastHost: "yes",
      lastHost: [],
      hostOrder: ["studio"],
      appearance: "dark",
    })
  );
  await renderWithProviders(
    <PhoneSettingsProvider storage={storage}>
      <RestoredPreferences />
    </PhoneSettingsProvider>,
    { settings: {} }
  );
  expect(
    await screen.findByText(
      JSON.stringify({
        hiddenCards: ["gpu"],
        cardOrder: ["memory", "cpu", "gpu", "power", "network", "battery"],
        openLastHost: false,
        lastHost: null,
        hostOrder: ["studio"],
        appearance: "dark",
      })
    )
  ).toBeOnTheScreen();
});
