import type { RemoteHostRecord } from "@core/generated/types";
import { hostKeys } from "@core/query-keys";
import { focusManager, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { useTransport } from "~/lib/transport-context";

/** Remote status and card vitals, shared by every consumer in the window. */
export function useRemoteHosts<T = RemoteHostRecord[]>(
  select?: (hosts: RemoteHostRecord[]) => T
) {
  const transport = useTransport();
  return useQuery({
    ...(select ? { select } : {}),
    queryKey: hostKeys.remote(),
    queryFn: () => transport.listRemoteHosts(),
    refetchInterval: transport.windowLabel() === "dashboard" ? 5000 : false,
    staleTime: 4000,
    refetchOnWindowFocus: true,
  });
}

/** One event subscription per window, mounted by LocalHost. */
export function useRemoteHostsChanged() {
  const transport = useTransport();
  const cache = useQueryClient();
  useEffect(
    () =>
      transport.onRemoteHostsChanged(() => {
        if (!focusManager.isFocused()) {
          void cache.invalidateQueries({
            queryKey: hostKeys.remote(),
            refetchType: "none",
          });
          return;
        }
        void cache.invalidateQueries(
          { queryKey: hostKeys.remote() },
          { cancelRefetch: false }
        );
      }),
    [transport, cache]
  );
}

/** Whether a host is connected and sending the history this Mac has yet to copy. */
export function useCopyingHistory(hostId: string): boolean {
  const copying = useRemoteHosts((hosts) =>
    hosts.some(
      ({ config, status }) =>
        config.id === hostId && status.sync === "catching_up"
    )
  );
  return copying.data ?? false;
}
