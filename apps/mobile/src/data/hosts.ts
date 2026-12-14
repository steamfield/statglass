import type { HostId, HostRecord, HostVitals } from "@core/generated/types";
import {
  type PhoneRemoteHostRecord,
  phoneProblem,
  phoneWaitingForNetwork,
} from "@core/phone-connection";
import { historyKeys, hostKeys } from "@core/query-keys";
import { failureReason } from "@core/remote-errors";
import { unwrap } from "@core/transport";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useFocusEffect, useIsFocused } from "expo-router";
import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
} from "react";
import { RowVisibility } from "./demand";
import { useAppActive } from "./live";
import { useIsDemo, usePhoneTransport } from "./transport-context";

const CPU = "cpu.total";

/** Metrics in the order used by the row history and live summaries. */
export const ROW_METRICS = [
  CPU,
  "mem.used",
  "net.rx_total",
  "net.tx_total",
] as const;

/** Unlabeled series requested for the row sparkline. */
export const ROW_SERIES = ROW_METRICS.map((metric) => ({ metric, labels: [] }));

/** Keep a focused picker or list in sync without subscribing to extra streams. */
export function useRosterUpdates(
  onRoster?: (hosts: readonly HostRecord[]) => void
) {
  const transport = usePhoneTransport();
  const cache = useQueryClient();
  useFocusEffect(
    useCallback(() => {
      let active = true;
      const stopHosts = transport.onHostsChanged(({ hosts }) => {
        // A removal and re-addition can be batched into a single query render.
        onRoster?.(hosts);
        void cache
          .cancelQueries({ queryKey: hostKeys.list(), exact: true })
          .then(() => {
            if (!active) return;
            cache.setQueryData(hostKeys.list(), hosts);
            void cache.invalidateQueries({ queryKey: hostKeys.pairing() });
          });
      });
      if (cache.getQueryData(hostKeys.list()) !== undefined) {
        // The registry may have changed while this screen was blurred.
        void cache.invalidateQueries(
          { queryKey: hostKeys.list() },
          { cancelRefetch: false }
        );
      }
      return () => {
        active = false;
        stopHosts();
      };
    }, [cache, transport, onRoster])
  );
}

/** Refresh the shared host queries from one subscription per focused list. */
export function useHostListUpdates(
  onRoster?: (hosts: readonly HostRecord[]) => void
) {
  useRosterUpdates(onRoster);
  const transport = usePhoneTransport();
  const demo = useIsDemo();
  const cache = useQueryClient();
  useFocusEffect(
    useCallback(() => {
      const stopRemote = transport.onRemoteHostsChanged(() => {
        void cache.invalidateQueries({ queryKey: hostKeys.remote() });
        if (!demo)
          void cache.invalidateQueries({
            queryKey: hostKeys.list(),
            exact: true,
          });
      });
      return stopRemote;
    }, [cache, demo, transport])
  );
}

function useRemoteStatuses<T>(
  select: (records: PhoneRemoteHostRecord[]) => T,
  enabled = true
) {
  const transport = usePhoneTransport();
  const focused = useIsFocused();
  return useQuery({
    queryKey: hostKeys.remote(),
    queryFn: () => transport.listRemoteHosts(),
    enabled: focused && enabled,
    select,
  });
}

export function useControllerRemovedHosts(enabled: boolean) {
  return useRemoteStatuses(
    (records) =>
      records
        .filter(({ status }) => status.removed_by_controller)
        .map(({ config }) => config.id),
    enabled
  );
}

/** One host's connection record, updated by the screen's event subscription. */
export function useHostStatus(id: HostId, enabled = true) {
  return useRemoteStatuses(
    (records) => records.find(({ config }) => config.id === id) ?? null,
    enabled
  );
}

/** A focused host page owns status updates while the hosts list is blurred. */
export function useHostConnection(id: HostId, active: boolean) {
  const transport = usePhoneTransport();
  const cache = useQueryClient();
  const focused = useIsFocused();
  useEffect(() => {
    if (!active || !focused) return;
    return transport.onRemoteHostsChanged(() => {
      void cache.invalidateQueries({ queryKey: hostKeys.remote() });
    });
  }, [active, cache, focused, transport]);
  return useHostStatus(id, active);
}

/** Report network loss once for the visible remote hosts. */
export function useHostsWaitingForNetwork(hosts: readonly HostRecord[]) {
  const status = useRemoteStatuses((records) => {
    const remotes = hosts.filter(({ is_local }) => !is_local);
    return (
      remotes.length > 0 &&
      remotes.every(({ id }) =>
        records.some(
          ({ config, status }) =>
            config.id === id && phoneWaitingForNetwork(status)
        )
      )
    );
  });
  return status.isSuccess && status.data;
}

/** How often a visible row rereads vitals, so load, memory pressure and disk stay current. */
export const VITALS_REFRESH_MS = 10_000;
/** Consecutive failed polls, failed dials or missed summary periods. */
export const ROW_MISSES = 3;

// Before the new session's first frame, native can return only the previous
// timestamp and default fields. A zero reading is a real observation.
function hasVitals(data: HostVitals) {
  return Object.entries(data).some(
    ([key, value]) => key !== "as_of_ms" && value !== null && value !== false
  );
}

/**
 * A host's vitals for its row, reread every 10 s while the row is visible,
 * its screen focused, the app in the foreground and the host connected.
 */
export function useHostVitals(id: HostId, connected: boolean) {
  const transport = usePhoneTransport();
  const focused = useIsFocused();
  const active = useAppActive();
  const visible = useContext(RowVisibility)?.visible ?? true;
  const enabled = focused && active && visible && connected;
  const vitals = useQuery({
    queryKey: hostKeys.vitals(id),
    queryFn: () => unwrap(transport.hostVitals(id)),
    enabled,
    refetchInterval: VITALS_REFRESH_MS,
  });
  // Count failed polls, not renders or TanStack's internal retry. A compact
  // stream can still be healthy while just the disk/load read fails.
  const data = vitals.data && hasVitals(vitals.data) ? vitals.data : undefined;
  const baseline = useRef(0);
  useLayoutEffect(() => {
    if (
      !connected ||
      vitals.errorUpdateCount === 0 ||
      (vitals.isSuccess && data)
    )
      baseline.current = vitals.errorUpdateCount;
  }, [connected, data, vitals.isSuccess, vitals.errorUpdateCount]);
  return {
    data,
    empty: vitals.isSuccess && !data,
    error: vitals.error,
    exhausted:
      !vitals.isSuccess &&
      vitals.errorUpdateCount - baseline.current >= ROW_MISSES,
  };
}

/** The cache key for a row's history over `windowMs`, read at `columns` buckets. */
export const sparklineKey = (id: HostId, windowMs: number, columns: number) =>
  historyKeys.hostHistory(id, ROW_SERIES, { windowMs }, columns);

/**
 * Discard vitals from the previous connection before the row goes live again.
 * The row's history hook drops its own history the same way.
 */
export function useClearOfflineHostReadings(id: HostId, connected: boolean) {
  const cache = useQueryClient();
  useEffect(() => {
    if (connected) return;
    void cache.resetQueries({ queryKey: hostKeys.vitals(id), exact: true });
  }, [cache, connected, id]);
}

export interface HostRetryFailure {
  id: HostId;
  displayName: string;
  reason: string;
}

/** Retry the offline rows that can reconnect, then refresh the visible list. */
export function useRefreshHosts() {
  const transport = usePhoneTransport();
  const cache = useQueryClient();
  const statuses = useRemoteStatuses((records) => records);
  return async (hosts: readonly HostRecord[]) => {
    const offline = new Set(
      statuses.data
        ?.filter((record) => {
          return (
            record.config.enabled && phoneProblem(record)?.action === "retry"
          );
        })
        .map(({ config }) => config.id)
    );
    const failures = await Promise.all(
      hosts
        .filter(({ id }) => offline.has(id))
        .map(async ({ id, display_name }): Promise<HostRetryFailure | null> => {
          try {
            await unwrap(transport.retryRemoteHost(id));
            return null;
          } catch (error) {
            console.warn("Could not reconnect host", id, error);
            return {
              id,
              displayName: display_name,
              reason: failureReason(error, "Pull down to try again."),
            };
          }
        })
    );
    await Promise.all([
      cache.invalidateQueries({ queryKey: hostKeys.list() }),
      cache.invalidateQueries({ queryKey: hostKeys.remote() }),
      cache.invalidateQueries({ queryKey: hostKeys.pairing() }),
      ...hosts.flatMap(({ id }) => [
        cache.invalidateQueries({ queryKey: hostKeys.vitals(id) }),
        cache.invalidateQueries({ queryKey: historyKeys.host(id) }),
      ]),
    ]);
    return failures.filter((failure) => failure !== null);
  };
}
