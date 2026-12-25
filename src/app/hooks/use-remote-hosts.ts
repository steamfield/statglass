import type { RemoteHostRecord } from "@core/generated/types";
import { hostKeys } from "@core/query-keys";
import { focusManager, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { COPY_POLL_MS } from "~/lib/queries/timing";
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

/** Long enough for a chart's next read to pick up what was copied last. */
const LAST_READ_MS = 2 * COPY_POLL_MS;

/**
 * Whether a host is connected and sending the history this Mac has yet to copy. Stays
 * true a moment after the copy ends: a chart would otherwise mark the last part as
 * missing until its next slow read.
 */
export function useCopyingHistory(hostId: string): boolean {
  const { data: sync } = useRemoteHosts(
    (hosts) => hosts.find(({ config }) => config.id === hostId)?.status.sync
  );
  const copying = sync === "catching_up";
  const [settled, setSettled] = useState(true);
  useEffect(() => {
    if (sync !== "current") {
      setSettled(!copying);
      return;
    }
    const timer = setTimeout(() => setSettled(true), LAST_READ_MS);
    return () => clearTimeout(timer);
  }, [sync, copying]);
  return copying || (sync === "current" && !settled);
}

/**
 * Whether a saved host is known to be out of reach, so no live sample is on its way. A
 * host still being dialed for the first time is not: it has no failure yet.
 */
export function useHostOutOfReach(hostId: string): boolean {
  const { data } = useRemoteHosts((hosts) => {
    const status = hosts.find(({ config }) => config.id === hostId)?.status;
    return (
      status !== undefined &&
      status.state !== "connected" &&
      (status.state !== "connecting" || status.failure_kind !== null)
    );
  });
  return data === true;
}
