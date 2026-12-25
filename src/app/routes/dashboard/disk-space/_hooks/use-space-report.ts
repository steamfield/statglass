import type {
  RemoteHostRecord,
  SpaceScanStatus,
  SpaceTarget,
} from "@core/generated/types";
import { diskSpaceKeys, sameSpaceReport } from "@core/query-keys";
import { CommandFailure, unwrap } from "@core/transport";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { COPIED_MS } from "~/hooks/use-copy-to-clipboard";
import { SPACE_POLL_MS, spaceErrorText } from "~/hooks/use-disk-space";
import { useRemoteHosts } from "~/hooks/use-remote-hosts";
import { holdWhile } from "~/lib/queries/hold";
import { useTransport } from "~/lib/transport-context";
import { useHostId } from "~/stores/host-store";

/** The finished report; refetched when a scan ends. */
export function useSpaceReport(enabled: boolean, settledScan: number | null) {
  const transport = useTransport();
  const host = useHostId();
  return useQuery({
    queryKey: diskSpaceKeys.report(host, settledScan),
    queryFn: () => unwrap(transport.diskSpaceReport(host)),
    enabled,
    // Every state without a finished scan shares one key, so an answer from an
    // earlier one is always read again.
    ...(settledScan === null && { staleTime: 0 }),
    refetchOnWindowFocus: false,
  });
}

/** Each remote host's name and the connection its session runs over. */
function selectLinks(hosts: RemoteHostRecord[]) {
  return hosts.map((h) => ({
    id: h.config.id,
    name: h.config.name,
    link: `${h.status.state}:${h.status.route}`,
  }));
}

/**
 * A remote host drops the scan and report of a session that ends (D-117): a
 * reconnect, a sleep, a move from Tailscale to the LAN. When this host's
 * connection changes its space queries start over, and when a report the
 * view held is gone, this says why. `null` on this Mac.
 */
export function useSpaceDropped(
  status: SpaceScanStatus | undefined
): string | null {
  const host = useHostId();
  const client = useQueryClient();
  const remote = useRemoteHosts(selectLinks).data?.find((h) => h.id === host);
  const link = remote?.link ?? null;
  const seen = useRef(link);
  useEffect(() => {
    const was = seen.current;
    seen.current = link;
    if (was !== null && was !== link)
      void client.resetQueries({ queryKey: diskSpaceKeys.host(host) });
  }, [client, host, link]);
  const held = useRef<number | null>(null);
  const [dropped, setDropped] = useState(false);
  useEffect(() => {
    if (!status) return;
    if (status.report_id !== null) {
      held.current = status.report_id;
      setDropped(false);
    } else if (held.current !== null && status.phase === "idle") {
      held.current = null;
      setDropped(true);
    }
  }, [status]);
  return remote && dropped
    ? `The report was dropped when the connection to ${remote.name} ended.`
    : null;
}

/**
 * A report read that fails may mean the host dropped the report: reading the
 * status again shows whether it did.
 */
function useRecheckOnError(failed: boolean) {
  const host = useHostId();
  const client = useQueryClient();
  useEffect(() => {
    if (failed)
      void client.invalidateQueries({ queryKey: diskSpaceKeys.status(host) });
  }, [client, failed, host]);
}

export function useSpaceSubtree(
  report: number | null,
  node: number | null,
  scanning: boolean
) {
  const transport = useTransport();
  const host = useHostId();
  const queryKey = diskSpaceKeys.subtree(host, report ?? -1, node, scanning);
  const query = useQuery({
    queryKey,
    queryFn: () => unwrap(transport.diskSpaceSubtree(host, report ?? -1, node)),
    enabled: report !== null,
    refetchInterval: scanning ? SPACE_POLL_MS : false,
    // Keep the previous folder's map on screen while the next one loads.
    placeholderData: holdWhile(queryKey, sameSpaceReport),
    staleTime: scanning ? 0 : Number.POSITIVE_INFINITY,
    refetchOnWindowFocus: false,
  });
  useRecheckOnError(query.isError);
  return query;
}

export function useSpaceLargest(report: number | null, enabled: boolean) {
  const transport = useTransport();
  const host = useHostId();
  const query = useQuery({
    queryKey: diskSpaceKeys.largest(host, report ?? -1),
    queryFn: () => unwrap(transport.diskSpaceLargestFiles(host, report ?? -1)),
    enabled: enabled && report !== null,
    staleTime: Number.POSITIVE_INFINITY,
    refetchOnWindowFocus: false,
  });
  useRecheckOnError(query.isError);
  return query;
}

/** A local summary is valid only for this completed report. */
export function useDeveloperFiles(report: number | null) {
  const transport = useTransport();
  const host = useHostId();
  return useQuery({
    queryKey: [...diskSpaceKeys.host(host), "developer", report],
    enabled: report !== null,
    queryFn: () =>
      unwrap(transport.diskSpaceDeveloperFiles(host, report ?? -1)),
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
}

/** Only the latest command in this report may write feedback or start a clipboard write. */
export function useSpaceItemActions(report: number, local: boolean) {
  const transport = useTransport();
  const host = useHostId();
  const [refused, setRefused] = useState(false);
  useRecheckOnError(refused);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<SpaceTarget | null>(null);
  const sequence = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const reset = useCallback(() => {
    sequence.current++;
    clearTimeout(timer.current);
  }, []);
  useLayoutEffect(() => reset, [reset]);
  const run = useCallback(
    async (operation: "copy" | "reveal", target: SpaceTarget) => {
      reset();
      const request = sequence.current;
      setError(null);
      setCopied(null);
      setRefused(false);
      try {
        if (operation === "reveal") {
          await unwrap(transport.diskSpaceReveal(report, target));
          return;
        }
        const path = await unwrap(
          transport.diskSpacePath(host, report, target)
        );
        if (request !== sequence.current) return;
        try {
          await navigator.clipboard.writeText(path);
        } catch (cause) {
          throw new Error("Couldn't copy the path.", { cause });
        }
        if (request !== sequence.current) return;
        setCopied(target);
        timer.current = setTimeout(() => setCopied(null), COPIED_MS);
      } catch (cause) {
        if (request !== sequence.current) return;
        setError(spaceErrorText(cause));
        setRefused(cause instanceof CommandFailure);
      }
    },
    [host, report, reset, transport]
  );
  return useMemo(
    () => ({
      error,
      copied,
      dismiss: () => setError(null),
      reveal: local
        ? (target: SpaceTarget) => void run("reveal", target)
        : null,
      copyPath: (target: SpaceTarget) => void run("copy", target),
    }),
    [error, copied, local, run]
  );
}
