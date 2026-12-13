/** The root route alone may apply the optional cold-launch shortcut. */
import { phoneProblem } from "@core/phone-connection";
import { Redirect, useIsFocused } from "expo-router";
import { useEffect, useState } from "react";
import { View } from "react-native";
import { useHostStatus } from "@/data/hosts";
import { useHosts, useHostsPairingState } from "@/data/hosts-list";
import {
  usePhoneSettings,
  usePhoneSettingsActions,
} from "@/data/phone-settings";
import { useOptionalPhoneTransport } from "@/data/transport-context";
import { useUnlocked } from "@/lock/unlocked";
import { isNativeTransport, useNativeCoreStarting } from "@/transport";
import { WelcomeScreen } from "@/welcome/welcome-screen";

/** Wait for the real roster before choosing between welcome and Hosts. */
export default function FirstLaunch() {
  const transport = useOptionalPhoneTransport();
  const starting = useNativeCoreStarting();
  const unlocked = useUnlocked();
  const focused = useIsFocused();
  const [initial, setInitial] = useState(true);
  useEffect(() => {
    if (!focused || (!starting && !transport)) setInitial(false);
  }, [focused, starting, transport]);
  if (starting || !unlocked) return <View className="flex-1 bg-background" />;
  if (isNativeTransport(transport)) return <NativeEntry initial={initial} />;
  return <WelcomeScreen />;
}

function NativeEntry({ initial }: { initial: boolean }) {
  const hosts = useHosts();
  const enabled = usePhoneSettings((s) => s.openLastHost);
  const last = usePhoneSettings((s) => s.lastHost);
  const { set } = usePhoneSettingsActions();
  const found = hosts.data?.some((record) => record.id === last);
  useEffect(() => {
    if (last && hosts.isSuccess && !hosts.isFetching && !found)
      set((s) => (s.lastHost === last ? { lastHost: null } : s));
  }, [hosts.isSuccess, hosts.isFetching, last, found, set]);
  if (hosts.isPending) return <View className="flex-1 bg-background" />;
  if (hosts.data?.length === 0) return <WelcomeScreen />;
  if (initial && enabled && last && found && hosts.isSuccess)
    return <LastMachine host={last} />;
  return <Redirect href="/(hosts)" />;
}

function LastMachine({ host }: { host: string }) {
  const pairing = useHostsPairingState();
  const status = useHostStatus(host);
  if (pairing.isPending || status.isPending)
    return <View className="flex-1 bg-background" />;
  if (
    !pairing.isSuccess ||
    pairing.data?.key_changed !== false ||
    !status.isSuccess ||
    status.data?.status.removed_by_controller ||
    (status.data && phoneProblem(status.data)?.action === "re_pair")
  )
    return <Redirect href="/(hosts)" />;
  return (
    <Redirect
      withAnchor
      href={{ pathname: "/(hosts)/[host]", params: { host } }}
    />
  );
}
