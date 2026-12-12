/**
 * Display units for memory and network values on the phone, inherited from a
 * paired Mac and defaulting to decimal bytes and bytes per second.
 */
import type { SharedUnits } from "@core/generated/types";
import { usePhoneSettings } from "./phone-settings";

/** Memory and network display units used to format values on the phone. */
export type DisplayUnits = SharedUnits;

/** Display units used before a paired Mac supplies its own preferences. */
export const DEFAULT_DISPLAY_UNITS: DisplayUnits = {
  memory: "decimal",
  network: "bytes_per_sec",
};

/**
 * Returns the phone's stored display units, falling back to
 * {@link DEFAULT_DISPLAY_UNITS} when no paired Mac has shared units.
 *
 * @throws {Error} When called outside `PhoneSettingsProvider`.
 */
export function useDisplayUnits(): DisplayUnits {
  return (
    usePhoneSettings((settings) => settings.units) ?? DEFAULT_DISPLAY_UNITS
  );
}
