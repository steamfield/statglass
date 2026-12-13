import type { HostId, HostRecord } from "@core/generated/types";
import { PHONE_OFFLINE_TITLE } from "@core/phone-connection";
import { failureReason } from "@core/remote-errors";
import { useIsFocused } from "expo-router";
import { useEffect, useState } from "react";
import { Pressable, RefreshControl, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useStatusAnnouncement } from "@/connection/use-status-announcement";
import { RowVisibility, useVisibleHosts } from "@/data/demand";
import {
  type HostRetryFailure,
  useHostListUpdates,
  useHostsWaitingForNetwork,
  useRefreshHosts,
} from "@/data/hosts";
import {
  useHosts,
  useHostsPairingState,
  useNativeRosterEmptied,
  useSaveHostOrder,
} from "@/data/hosts-list";
import {
  usePhoneSettings,
  usePhoneSettingsActions,
} from "@/data/phone-settings";
import { usePhoneTransport } from "@/data/transport-context";
import { useClearTransport } from "@/session/selection";
import { Button } from "@/ui/button";
import { LiftedCard } from "@/ui/card";
import { Entrance, EntranceProvider } from "@/ui/entrance";
import { MoveHint } from "@/ui/move-hint";
import { ReorderList } from "@/ui/reorder-list";
import { holdPress } from "@/ui/reorder-row";
import { Text } from "@/ui/text";
import { useThemeColors } from "@/ui/theme-colors";
import { RestoreNotice } from "@/welcome/restore-notice";
import { useReplaceWithWelcome } from "./first-launch-redirect";
import { HostDrag } from "./host-drag";
import { HostRow } from "./host-row";

/** Lists the visible local and remote hosts in the user's order. */
export function HostsList({
  onOpen,
  onDemo,
  onPair,
}: {
  onOpen: (id: HostId) => void;
  onDemo: () => void;
  onPair: () => void;
}) {
  useHostListUpdates();
  const rosterEmptied = useNativeRosterEmptied();
  const focused = useIsFocused();
  const transport = usePhoneTransport();
  const clearTransport = useClearTransport();
  const replaceWithWelcome = useReplaceWithWelcome();
  useEffect(() => {
    if (!rosterEmptied || !focused) return;
    clearTransport(transport);
    replaceWithWelcome();
  }, [clearTransport, focused, replaceWithWelcome, rosterEmptied, transport]);
  const hosts = useHosts();
  const [dragging, setDragging] = useState(false);
  const saveOrder = useSaveHostOrder();
  const dismissed = usePhoneSettings((s) => s.dismissedHostHint);
  const insets = useSafeAreaInsets();
  const colors = useThemeColors();
  const pairing = useHostsPairingState();
  const waitingForNetwork = useHostsWaitingForNetwork(hosts.data ?? []);
  useStatusAnnouncement(waitingForNetwork ? PHONE_OFFLINE_TITLE : null);
  const refresh = useRefreshHosts();
  const { set } = usePhoneSettingsActions();
  const [refreshing, setRefreshing] = useState(false);
  const [refreshVersion, setRefreshVersion] = useState(0);
  const [retryErrors, setRetryErrors] = useState<HostRetryFailure[]>([]);
  const { visible, onViewableItemsChanged } = useVisibleHosts();

  async function onRefresh() {
    if (refreshing || dragging) return;
    setRefreshing(true);
    setRetryErrors([]);
    try {
      setRetryErrors(
        await refresh(hosts.data?.filter(({ id }) => visible.has(id)) ?? [])
      );
    } finally {
      setRefreshVersion((version) => version + 1);
      setRefreshing(false);
    }
  }

  function tryDemo() {
    set({ removed: [] });
    onDemo();
  }

  return (
    <EntranceProvider>
      <ReorderList<HostRecord>
        enabled={focused}
        onDraggingChange={setDragging}
        accessibilityOnItem
        itemLabel={(item) => item.display_name}
        onReorder={saveOrder}
        style={{ flex: 1, backgroundColor: colors.background }}
        contentContainerStyle={{
          paddingHorizontal: 14,
          paddingTop: 7,
          paddingBottom: Math.max(insets.bottom, 14),
        }}
        contentInsetAdjustmentBehavior="automatic"
        accessibilityLabel="Hosts list"
        data={hosts.data ?? []}
        keyOf={({ id }) => id}
        onViewableItemsChanged={onViewableItemsChanged}
        ItemSeparatorComponent={RowGap}
        renderItem={({ item, isActive, reorderAccessibility }) => (
          <LiftedCard.Provider value={isActive}>
            <HostDrag.Provider
              value={
                reorderAccessibility
                  ? { ...reorderAccessibility, ...holdPress }
                  : {}
              }
            >
              <RowVisibility.Provider
                value={{
                  visible: visible.has(item.id),
                  refresh: refreshVersion,
                }}
              >
                <Entrance>
                  <HostRow
                    host={item}
                    needsPairing={pairing.data?.key_changed === true}
                    onOpen={() => onOpen(item.id)}
                  />
                </Entrance>
              </RowVisibility.Provider>
            </HostDrag.Provider>
          </LiftedCard.Provider>
        )}
        refreshControl={
          dragging ? undefined : (
            <RefreshControl
              accessibilityLabel="Refresh hosts"
              refreshing={refreshing}
              onRefresh={onRefresh}
            />
          )
        }
        ListHeaderComponent={
          <View className="gap-2">
            <RestoreNotice />
            {!dismissed && (hosts.data?.length ?? 0) > 1 && (
              <MoveHint
                message="Touch and hold a machine to move it"
                dismiss={() => set({ dismissedHostHint: true })}
              />
            )}
            {pairing.isError && (
              <Text variant="body" accessibilityRole="alert" tone="destructive">
                Couldn’t check pairing.{" "}
                {failureReason(pairing.error, "Pull down to try again.")}
              </Text>
            )}
            {hosts.isPending && <Text variant="body">Loading hosts…</Text>}
            {hosts.isError && (
              <Text variant="body" accessibilityRole="alert" tone="destructive">
                Couldn’t load hosts.{" "}
                {failureReason(hosts.error, "Pull down to try again.")}
              </Text>
            )}
            <RetryErrors failures={retryErrors} />
            {waitingForNetwork && (
              <Text variant="body" accessibilityLiveRegion="polite">
                {PHONE_OFFLINE_TITLE}
              </Text>
            )}
            {hosts.isSuccess && hosts.data.length === 0 && (
              <View className="gap-3 py-4">
                <Text variant="title">No hosts yet</Text>
                <Text variant="body">
                  Pair a Mac to view its live metrics and history, or explore
                  the demo hosts.
                </Text>
                <Button
                  label="Add a host"
                  accessibilityLabel="Add a host"
                  onPress={onPair}
                />
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Try demo hosts"
                  onPress={tryDemo}
                  className="min-h-touch justify-center px-4 py-2 active:opacity-70"
                >
                  <Text variant="body" tone="link">
                    Try demo hosts
                  </Text>
                </Pressable>
              </View>
            )}
            {(waitingForNetwork || retryErrors.length > 0) && <RowGap />}
          </View>
        }
      />
    </EntranceProvider>
  );
}

function RowGap() {
  return <View className="h-2" />;
}

function RetryErrors({ failures }: { failures: HostRetryFailure[] }) {
  const [first] = failures;
  if (!first) return null;
  const multiple = failures.length > 1;
  return (
    <View className="gap-1">
      <Text variant="body" accessibilityRole="alert" tone="destructive">
        {multiple
          ? `Couldn't reconnect ${failures.length} hosts`
          : `Couldn't reconnect ${first.displayName}: ${first.reason}`}
      </Text>
      {multiple &&
        failures.map(({ id, displayName, reason }) => (
          <Text key={id} variant="caption">{`${displayName}: ${reason}`}</Text>
        ))}
    </View>
  );
}
