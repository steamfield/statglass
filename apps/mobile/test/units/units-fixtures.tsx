/** Units the phone stores after pairing with a GiB, bits/s Mac, and a control that pairs again. */
import type { SharedUnits } from "@core/generated/types";
import { Pressable } from "react-native";
import { usePhoneSettingsActions } from "@/data/phone-settings";

/** What a Mac set to GiB and bits per second sends in its pairing reply (D-165). */
export const GIB_BITS_MAC: SharedUnits = {
  memory: "binary",
  network: "bits_per_sec",
};

/** Stands in for a later pairing: stores `GIB_BITS_MAC` the way the pairing flow does. */
export function PairGibMac() {
  const { set } = usePhoneSettingsActions();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Pair GiB Mac"
      onPress={() => set({ units: GIB_BITS_MAC })}
    />
  );
}
