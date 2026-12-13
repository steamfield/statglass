/** Resolves pairing against the reconciled roster, including delayed native updates. */
import type { PairedHost } from "@core/generated/types";
import { failureReason } from "@core/remote-errors";
import { useIsFocused, useRouter } from "expo-router";
import { useEffect, useRef } from "react";
import { View } from "react-native";
import { useHostListUpdates } from "@/data/hosts";
import { useHosts } from "@/data/hosts-list";
import { usePhoneTransport } from "@/data/transport-context";
import { useUnlocked } from "@/lock/unlocked";
import { Button } from "@/ui/button";
import { RetryPanel } from "@/ui/retry-panel";
import { Text } from "@/ui/text";

/** Both completion paths consume the confirmed identity once. */
export function PairedDestination({ host }: { host: PairedHost }) {
  const router = useRouter();
  const focused = useIsFocused();
  const unlocked = useUnlocked();
  const transport = usePhoneTransport();
  const original = useRef(transport);
  const consumed = useRef(false);
  useHostListUpdates();
  const hosts = useHosts();
  const present = hosts.data?.some((h) => h.id === host.id);
  useEffect(() => {
    if (consumed.current || !focused || !unlocked) return;
    if (original.current !== transport) {
      consumed.current = true;
      router.replace("/(hosts)");
    } else if (hosts.isSuccess && !hosts.isFetching && present) {
      consumed.current = true;
      router.replace(
        { pathname: "/(hosts)/[host]", params: { host: host.id } },
        { withAnchor: true }
      );
    }
  }, [
    focused,
    unlocked,
    transport,
    hosts.isSuccess,
    hosts.isFetching,
    present,
    host.id,
    router,
  ]);
  return (
    <View className="gap-3">
      {hosts.isFetching || (present && hosts.isSuccess) ? (
        <Text variant="body">Opening {host.name}…</Text>
      ) : (
        <RetryPanel
          title={`${host.name} is paired`}
          detail={
            hosts.isError
              ? failureReason(hosts.error, "Couldn’t load hosts.")
              : "Waiting for the machine to appear in Hosts."
          }
          retry={() => void hosts.refetch()}
        />
      )}
      <Button
        label="Go to Hosts"
        variant="secondary"
        onPress={() => {
          consumed.current = true;
          router.replace("/(hosts)");
        }}
      />
    </View>
  );
}
