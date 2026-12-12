/** Presentation of a native, verified comparison. */
import { formatBytes } from "@core/format";
import type { SpaceLocation } from "@core/generated/types";
import { useUnits } from "~/hooks/use-units";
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
