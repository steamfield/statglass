/**
 * The phone's formatter units: memory and network units inherited from the paired
 * Mac (D-165), temperature from the phone's own locale (D-164 item 5).
 */
import {
  type DisplayUnits,
  displayUnits,
  type TemperatureUnits,
} from "@core/format";
import type { SharedUnits } from "@core/generated/types";
import { useMemo } from "react";
import { usePhoneSettings } from "./phone-settings";
import { useTemperatureUnits } from "./temperature-unit";

/**
 * Formatter units from the Mac's shared units and the phone's temperature unit.
 * With no shared units (no paired Mac, or one that sent none) memory reads in GB and
 * network in MB/s, the desktop's defaults.
 */
export function phoneDisplayUnits(
  shared: SharedUnits | null,
  temperature: TemperatureUnits
): DisplayUnits {
  // The Mac shares no temperature unit; the placeholder is replaced just below.
  const fromMac = displayUnits(
    shared === null ? null : { ...shared, temperature: "celsius" }
  );
  return { rate: fromMac.rate, bytes: fromMac.bytes, temperature };
}

/**
 * The units every phone screen formats with, as the desktop's `useUnits()`: pass
 * `{ units: units.bytes }` or `{ units: units.rate }` to the core formatters. Updates
 * when a later pairing stores new units.
 *
 * @throws {Error} When called outside `PhoneSettingsProvider`.
 */
export function useDisplayUnits(): DisplayUnits {
  const shared = usePhoneSettings((settings) => settings.units);
  const temperature = useTemperatureUnits();
  return useMemo(
    () => phoneDisplayUnits(shared, temperature),
    [shared, temperature]
  );
}
