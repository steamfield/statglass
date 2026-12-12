import { Stack, useRouter } from "expo-router";
import { View } from "react-native";
import {
  usePhoneSettings,
  usePhoneSettingsActions,
} from "@/data/phone-settings";
import { HostsList } from "@/hosts/hosts-list";
import { RangeControl } from "@/module/range-control";
import { useDemo } from "@/session/demo";
import { DemoBadge } from "@/ui/demo-badge";
import { HeaderButton } from "@/ui/header-button";

/** Wires the hosts list and its navigation bar: the chart range and Settings. */
export default function HostsRoute() {
  const { active, exit } = useDemo();
  const router = useRouter();
  const windowMs = usePhoneSettings((settings) => settings.chartWindowMs);
  const { set } = usePhoneSettingsActions();
  const range = () => (
    <RangeControl
      value={windowMs}
      onChange={(chartWindowMs) => set({ chartWindowMs })}
    />
  );
  const settings = () => (
    <HeaderButton
      icon="gearshape"
      accessibilityLabel="Settings"
      onPress={() => router.push("/settings")}
    />
  );
  return (
    <>
      <Stack.Screen
        options={{
          headerShadowVisible: false,
          unstable_headerLeftItems: () =>
            active
              ? [
                  {
                    type: "custom",
                    hidesSharedBackground: true,
                    element: <DemoBadge onExit={exit} />,
                  },
                ]
              : [],
          headerRight: () => (
            <View className="flex-row items-center gap-2">
              {range()}
              {settings()}
            </View>
          ),
          unstable_headerRightItems: () => [
            {
              type: "custom",
              hidesSharedBackground: true,
              element: settings(),
            },
            { type: "custom", hidesSharedBackground: true, element: range() },
          ],
        }}
      />
      <HostsList
        onOpen={(host) =>
          router.push({ pathname: "/(hosts)/[host]", params: { host } })
        }
        onDemo={() => router.replace("/demo")}
        onPair={() => router.push("/pair")}
      />
    </>
  );
}
