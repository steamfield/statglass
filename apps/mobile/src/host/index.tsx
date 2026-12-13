import { failureReason } from "@core/remote-errors";
import * as Haptics from "expo-haptics";
import {
  Stack,
  useIsFocused,
  useLocalSearchParams,
  useRouter,
} from "expo-router";
import { useEffect, useRef, useState } from "react";
import { useWindowDimensions, View } from "react-native";
import { PagerHost } from "@/data/demand";
import { useRosterUpdates } from "@/data/hosts";
import { useHosts } from "@/data/hosts-list";
import {
  forgetHost,
  usePhoneSettings,
  usePhoneSettingsActions,
} from "@/data/phone-settings";
import { usePhoneTransport } from "@/data/transport-context";
import { useUnlocked } from "@/lock/unlocked";
import { RangeControl } from "@/module/range-control";
import { isNativeTransport } from "@/transport";
import { HeaderButton } from "@/ui/header-button";
import { screenOptions } from "@/ui/screen-options";
import { ScreenScroll } from "@/ui/screen-scroll";
import { Text } from "@/ui/text";
import { useThemeColors } from "@/ui/theme-colors";
import { HostPager } from "./host-pager";
import { MachineMenu } from "./machine-menu";

/** The host route keeps its URL in step with the selected page. */
export function HostScreen() {
  const { host } = useLocalSearchParams<{ host: string }>();
  useRosterUpdates();
  const hosts = useHosts();
  const index = hosts.data?.findIndex((record) => record.id === host) ?? -1;
  const name = hosts.data?.[index]?.display_name;
  const [menu, setMenu] = useState(false);
  const [editing, setEditing] = useState(false);
  const [dragging, setDragging] = useState(false);
  const focused = useIsFocused();
  const unlocked = useUnlocked();
  const router = useRouter();
  const transport = usePhoneTransport();
  const multiple = (hosts.data?.length ?? 0) > 1;
  const lastSeen = useRef<string | null>(null);
  const windowMs = usePhoneSettings((settings) => settings.chartWindowMs);
  const { set } = usePhoneSettingsActions();
  const colors = useThemeColors();
  useEffect(() => {
    if (!focused || !unlocked) {
      setMenu(false);
      setEditing(false);
      setDragging(false);
    }
  }, [focused, unlocked]);
  useEffect(() => {
    if (focused && unlocked && index < 0) {
      if (!hosts.isSuccess || lastSeen.current !== host) return;
      lastSeen.current = null;
      if (isNativeTransport(transport)) set(forgetHost(host));
      router.dismissTo("/(hosts)");
    }
  }, [focused, unlocked, host, index, hosts.isSuccess, router, set, transport]);
  useEffect(() => {
    if (!focused || !unlocked || index < 0 || lastSeen.current === host) return;
    lastSeen.current = host;
    if (isNativeTransport(transport))
      set((s) => (s.lastHost === host ? s : { lastHost: host }));
  }, [focused, unlocked, host, index, set, transport]);
  function choose(id: string) {
    setMenu(false);
    if (
      !focused ||
      !unlocked ||
      dragging ||
      id === host ||
      !hosts.data?.some((h) => h.id === id)
    )
      return;
    router.setParams({ host: id });
    set((s) => (s.dismissedSwitchHint ? s : { dismissedSwitchHint: true }));
    void Haptics.selectionAsync().catch((error: unknown) =>
      console.warn("Couldn’t play machine selection", error)
    );
  }
  const right = () => (
    <View className="flex-row items-center gap-1">
      <RangeControl
        value={windowMs}
        onChange={(chartWindowMs) => set({ chartWindowMs })}
      />
      <HeaderButton
        icon={multiple ? "rectangle.stack" : "ellipsis"}
        accessibilityLabel={multiple ? "Switch machine" : "Edit dashboard"}
        onPress={() => (multiple ? setMenu(true) : setEditing(true))}
      />
    </View>
  );
  // React to Dynamic Type changes while this header is already mounted.
  const { fontScale } = useWindowDimensions();
  const header = screenOptions(colors, { largeTitle: true });
  return (
    <>
      <Stack.Screen
        options={{
          ...header,
          headerRight: right,
          unstable_headerRightItems: () => [
            { type: "custom", hidesSharedBackground: true, element: right() },
          ],
          gestureEnabled: !dragging,
          title: name ?? "Host",
          headerLargeStyle: { backgroundColor: "transparent" },
          headerLargeTitleStyle: {
            ...header.headerLargeTitleStyle,
            fontSize: 34 * Math.min(fontScale, 1.235),
          },
        }}
      />
      {hosts.data && index >= 0 ? (
        <PagerHost.Provider value={host}>
          <HostPager
            host={host}
            hosts={hosts.data}
            index={index}
            choose={choose}
            editing={editing}
            setEditing={setEditing}
            dragging={dragging}
            setDragging={setDragging}
          />
          {menu && (
            <MachineMenu
              hosts={hosts.data}
              current={host}
              close={() => setMenu(false)}
              choose={choose}
              edit={() => {
                setMenu(false);
                setEditing(true);
              }}
            />
          )}
        </PagerHost.Provider>
      ) : (
        <ScreenScroll>
          <Text
            variant="body"
            className="px-4 py-5"
            accessibilityLiveRegion="polite"
          >
            {hosts.isPending
              ? "Loading hosts…"
              : hosts.isError
                ? failureReason(hosts.error, "Couldn’t load hosts.")
                : "This host is no longer in your host list."}
          </Text>
        </ScreenScroll>
      )}
    </>
  );
}
