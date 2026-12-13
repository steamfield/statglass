import type { HostId } from "@core/generated/types";
import type { PopoverCard } from "@core/popover/card-order";
import { useWindowDimensions, View } from "react-native";
import { useFocusDemand } from "@/data/demand";
import { MODULE_TITLES } from "@/data/history";
import {
  usePhoneSettings,
  usePhoneSettingsActions,
} from "@/data/phone-settings";
import { ChartCard } from "./chart-card";
import { ModuleFrame } from "./module-frame";
import { RingCards } from "./rings/ring-cards";

const plots = {
  cpu: ["cpu", 220],
  gpu: ["gpu", 200],
  memory: ["mem", 160],
  network: ["net", 193],
  power: ["power", 220],
  battery: ["battery", 140],
} as const;

/** Static tracks reserve the summary and plot without suggesting measured values. */
export function ModulePlaceholder({ module }: { module: PopoverCard }) {
  const [accent, height] = plots[module];
  const stacked = useWindowDimensions().fontScale >= 1.5;
  return (
    <View
      accessible
      accessibilityLabel={`Loading ${MODULE_TITLES[module]}…`}
      accessibilityState={{ busy: true }}
      className="gap-5"
    >
      {(module === "power" || module === "battery") && (
        <RingCards>
          {(module === "battery" ? [1, 2, 3] : [1, 2, 3, 4]).map((slot) => (
            <ChartCard
              key={slot}
              accent={accent}
              className={stacked ? "w-full gap-2" : "w-[48%] gap-2"}
            >
              <View className="h-4 w-16 rounded bg-track" />
              <View className="size-[88px] self-center rounded-full border-4 border-track" />
              <View className="h-3 w-20 rounded bg-track" />
            </ChartCard>
          ))}
        </RingCards>
      )}
      {module !== "battery" && (
        <View className="gap-2">
          <View className="h-3 w-20 rounded bg-track" />
          <View className="h-8 w-28 rounded bg-track" />
          <View className="flex-row flex-wrap gap-y-2">
            {(module === "network" ? [1, 2, 3, 4] : [1, 2, 3, 4, 5, 6]).map(
              (slot) => (
                <View
                  key={slot}
                  className={stacked ? "w-full gap-2 py-2" : "w-1/2 gap-2 py-1"}
                >
                  <View className="h-3 w-14 rounded bg-track" />
                  <View className="h-4 w-20 rounded bg-track" />
                </View>
              )
            )}
          </View>
        </View>
      )}
      <ChartCard
        accent={accent}
        className={module === "battery" ? "gap-3" : "gap-2"}
      >
        <View className="h-4 w-24 rounded bg-track" />
        {module === "battery" && (
          <View className="flex-row flex-wrap gap-y-3">
            {[1, 2, 3, 4, 5, 6].map((slot) => (
              <View
                key={slot}
                className={stacked ? "w-full gap-2" : "w-1/3 gap-2"}
              >
                <View className="h-3 w-16 rounded bg-track" />
                <View className="h-4 w-12 rounded bg-track" />
              </View>
            ))}
          </View>
        )}
        <View style={{ height }} className="justify-between py-3">
          {[0, 1, 2, 3].map((line) => (
            <View key={line} className="border-border border-t" />
          ))}
        </View>
        <View className="h-4 w-40 rounded bg-track" />
      </ChartCard>
    </View>
  );
}

export function PendingModule({
  host,
  module,
}: {
  host: HostId;
  module: PopoverCard;
}) {
  useFocusDemand(host, "full");
  const range = usePhoneSettings((s) => s.chartWindowMs);
  const { set } = usePhoneSettingsActions();
  return (
    <ModuleFrame
      title={MODULE_TITLES[module]}
      subtitle="Connecting to host…"
      range={range}
      onRange={(chartWindowMs) => set({ chartWindowMs })}
    >
      <ModulePlaceholder module={module} />
    </ModuleFrame>
  );
}
