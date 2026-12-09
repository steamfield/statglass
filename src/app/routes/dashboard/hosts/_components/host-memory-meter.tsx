import { MISSING } from "@core/format";
import { memo } from "react";
import { useHost } from "~/stores/host-store";
import { InlineBar } from "~/widgets/inline-bar";

/**
 * One compact row for memory: label, percentage and a meter. Memory barely
 * moves over ten minutes, so a history chart read as a flat line.
 */
export const HostMemoryMeter = memo(function HostMemoryMeter({
  local = false,
  value,
  fraction,
}: {
  local?: boolean;
  value: string;
  fraction: number | null;
}) {
  return local ? (
    <LocalMemoryMeter value={value} fraction={fraction} />
  ) : (
    <MemoryRow value={value} fraction={fraction} />
  );
});

/** This Mac's figure comes from vitals; a stale live stream blanks it. */
function LocalMemoryMeter({
  value,
  fraction,
}: {
  value: string;
  fraction: number | null;
}) {
  const stale = useHost((state) => state.stale);
  return (
    <MemoryRow
      value={stale ? MISSING : value}
      fraction={stale ? null : fraction}
    />
  );
}

function MemoryRow({
  value,
  fraction,
}: {
  value: string;
  fraction: number | null;
}) {
  return (
    <InlineBar
      label="Memory"
      value={value}
      fraction={fraction}
      accent="mem"
      layout="row"
    />
  );
}
