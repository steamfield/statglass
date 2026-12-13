/** Resolves pairing against the reconciled roster, including delayed native updates. */
import type { HostRecord, PairedHost } from "@core/generated/types";
import { failureReason } from "@core/remote-errors";
import { useIsFocused, useRouter } from "expo-router";
import { type ReactNode, useCallback, useEffect, useRef } from "react";
import { View } from "react-native";
import { useHostListUpdates } from "@/data/hosts";
import { useHosts } from "@/data/hosts-list";
import { usePhoneTransport } from "@/data/transport-context";
import { useUnlocked } from "@/lock/unlocked";
import { Button } from "@/ui/button";
import { RetryPanel } from "@/ui/retry-panel";
import { Text } from "@/ui/text";

/** Both completion paths consume the confirmed identity once. */
export function PairedDestination({
  host,
  children,
}: {
  host: PairedHost;
  children?: ReactNode;
}) {
  const reviewing = Boolean(children);
  const seen = useRef(false);
  const removed = useRef(false);
  const router = useRouter();
  const focused = useIsFocused();
  const unlocked = useUnlocked();
  const transport = usePhoneTransport();
  const original = useRef(transport);
  const consumed = useRef(false);
  // A missing first roster can still catch up. Once seen, disappearance
  // cancels this destination, even if its ID returns during handover.
  const observeRoster = useCallback(
    (records: readonly HostRecord[]) => {
      if (records.some((record) => record.id === host.id)) seen.current = true;
      else if (seen.current) removed.current = true;
    },
    [host.id]
  );
  useHostListUpdates(observeRoster);
  const hosts = useHosts();
  const present = hosts.data?.some((h) => h.id === host.id);
  useEffect(() => {
    if (consumed.current) return;
    if (hosts.isSuccess && (present || !hosts.isFetching))
      observeRoster(hosts.data);
    if (reviewing || !focused || !unlocked) return;
    if (original.current !== transport || removed.current) {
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
    reviewing,
    hosts.data,
    observeRoster,
    focused,
    unlocked,
    transport,
    hosts.isSuccess,
    hosts.isFetching,
    present,
    host.id,
    router,
  ]);
  if (reviewing) return children;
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
