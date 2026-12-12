import { afterEach, expect, jest, test } from "@jest/globals";
import { renderWithProviders } from "@test/render";
import { screen } from "@testing-library/react-native";
import * as Localization from "expo-localization";
import { useDisplayUnits } from "@/data/display-units";
import type { PhoneSettings } from "@/data/phone-settings";
import { Text } from "@/ui/text";
import { GIB_BITS_MAC } from "./units-fixtures";

afterEach(() => {
  jest.restoreAllMocks();
});

function UnitsProbe() {
  const { bytes, rate, temperature } = useDisplayUnits();
  return <Text variant="body">{`${bytes} ${rate} °${temperature}`}</Text>;
}

/** Sets the phone's locale temperature unit, the one setting the Mac never sends. */
function phoneLocale(temperatureUnit: "celsius" | "fahrenheit") {
  const [locale] = Localization.getLocales();
  jest
    .spyOn(Localization, "getLocales")
    .mockReturnValue([{ ...locale, temperatureUnit }] as ReturnType<
      typeof Localization.getLocales
    >);
}

test.each<[string, Partial<PhoneSettings>, "celsius" | "fahrenheit", string]>([
  ["no paired Mac, a Celsius phone", { units: null }, "celsius", "GB MBps °C"],
  [
    "no paired Mac, a Fahrenheit phone",
    { units: null },
    "fahrenheit",
    "GB MBps °F",
  ],
  [
    "a GiB, bits/s Mac, a Fahrenheit phone",
    { units: GIB_BITS_MAC },
    "fahrenheit",
    "GiB Mbps °F",
  ],
  [
    "a GiB, bits/s Mac, a Celsius phone",
    { units: GIB_BITS_MAC },
    "celsius",
    "GiB Mbps °C",
  ],
])(
  "with %s, memory and network follow the Mac and temperature the phone",
  async (_case, settings, temperatureUnit, expected) => {
    phoneLocale(temperatureUnit);
    await renderWithProviders(<UnitsProbe />, { settings });
    expect(screen.getByText(expected)).toBeOnTheScreen();
  }
);
