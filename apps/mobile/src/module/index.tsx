/** Route a host and module pair to its history page. */
import type { HostId } from "@core/generated/types";
import type { PopoverCard } from "@core/popover/card-order";
import { Stack, useLocalSearchParams } from "expo-router";
import { View } from "react-native";
import { isHistoryModule, MODULE_TITLES } from "@/data/history";
import { useHostConnection } from "@/data/hosts";
import { connectionStatusError } from "@/data/live";
import { ScreenScroll } from "@/ui/screen-scroll";
import { Text } from "@/ui/text";
import { ModuleStatus } from "./module-frame";
import { ModulePlaceholder, PendingModule } from "./module-loading";
import { ModuleNotice } from "./module-notice";
import { MODULE_PAGES } from "./pages";
import { RecorderProvider } from "./recorder";

function ModuleHost({ host, module }: { host: HostId; module: PopoverCard }) {
  const status = useHostConnection(host, true);
  // A failed refetch keeps the cached status, so the page stays mounted.
  const remote = status.data?.status;
  if (status.isPending) return <PendingModule host={host} module={module} />;
  if (status.isLoadingError) {
    return (
      <ScreenScroll contentContainerClassName="px-4 py-5">
        <Stack.Screen
          options={{
            title: MODULE_TITLES[module],
            headerLargeTitle: false,
          }}
        />
        <ModuleNotice
          message={connectionStatusError(status.error)}
          error
          onRetry={() => void status.refetch()}
        />
      </ScreenScroll>
    );
  }
  const Page = MODULE_PAGES[module];
  // Keep the page mounted across reconnects so its measured plot width survives.
  const connecting =
    remote?.state === "connecting" &&
    !remote.failure_kind &&
    !remote.open_error;
  return (
    <ModuleStatus.Provider
      value={
        status.isRefetchError
          ? {
              notice: (
                <ModuleNotice
                  error
                  message={connectionStatusError(status.error)}
                  onRetry={() => void status.refetch()}
                />
              ),
            }
          : connecting
            ? { placeholder: <ModulePlaceholder module={module} /> }
            : null
      }
    >
      <RecorderProvider host={host}>
        <Page host={host} remote={remote} />
      </RecorderProvider>
    </ModuleStatus.Provider>
  );
}

/** The module page for the route's `host` and `module` params. */
export function ModuleScreen() {
  const { host, module } = useLocalSearchParams<{
    host: string;
    module: string;
  }>();
  if (!host || typeof module !== "string" || !isHistoryModule(module)) {
    return (
      <View className="flex-1 bg-background px-4 py-5">
        <Text variant="body">This module isn’t available.</Text>
      </View>
    );
  }
  return <ModuleHost key={`${host}:${module}`} host={host} module={module} />;
}
