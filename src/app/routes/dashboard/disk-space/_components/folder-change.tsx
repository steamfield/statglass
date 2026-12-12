/** Presentation of a native, verified comparison. */
import { formatBytes } from "@core/format";
import type { SpaceLocation } from "@core/generated/types";
import { diskSpaceKeys } from "@core/query-keys";
import { unwrap } from "@core/transport";
import { useQuery } from "@tanstack/react-query";
import { InlineMessage } from "~/components/inline-message";
import { useIsLocalHost } from "~/hooks/use-is-local-host";
import { useUnits } from "~/hooks/use-units";
import { useTransport } from "~/lib/transport-context";
import { useHostId } from "~/stores/host-store";
/** Include the date for comparisons spanning midnight. */
export const stamp = (ms: number) =>
  new Date(ms).toLocaleString(undefined, {
    dateStyle: "short",
    timeStyle: "short",
  });

/** Native lookup supplies both measurements only when the folder is comparable. */
export function FolderChange({ location }: { location: SpaceLocation }) {
  const units = useUnits().bytes;
  const {
    previous_bytes: before,
    current_bytes: after,
    previous_ms: time,
  } = location;
  if (!location.exact || before === null || after === null || time === null)
    return null;
  const change =
    before === after
      ? "unchanged"
      : `${after > before ? "up" : "down"} ${formatBytes(Math.abs(after - before), { units })}`;
  return (
    <p className="figures text-fg-subtle text-small">
      This folder · {formatBytes(before, { units })} →{" "}
      {formatBytes(after, { units })} · {change} since {stamp(time)}
    </p>
  );
}

/** Only compare an exact match for the folder whose contents are currently on screen. */
export function ActiveFolderChange({
  report,
  parts,
  node,
  restored,
}: {
  report: number;
  parts: string[];
  node: number | null;
  restored: SpaceLocation | null;
}) {
  const transport = useTransport();
  const host = useHostId();
  const local = useIsLocalHost();
  const lookup = useQuery({
    queryKey: [...diskSpaceKeys.host(host), "comparison", report, node, parts],
    queryFn: () => unwrap(transport.diskSpaceLocate(host, report, parts, null)),
    enabled: local && !restored,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  });
  if (local && !restored && lookup.isError)
    return (
      <InlineMessage tone="error">
        Couldn’t check this folder’s previous size.{" "}
        <button
          type="button"
          className="text-link"
          onClick={() => void lookup.refetch()}
        >
          Retry
        </button>
      </InlineMessage>
    );
  const location = restored ?? lookup.data;
  if (!local || !location || location.node !== node) return null;
  return <FolderChange location={location} />;
}
