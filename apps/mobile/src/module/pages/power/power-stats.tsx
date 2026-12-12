/**
 * The Power page's live readings: the stat strip over the system chart and the
 * CPU power note under it. Each reads its own per-tick values, so a tick
 * re-renders these and not the chart card around them.
 */
import { cpuPowerNote } from "@core/cpu-power-source";
import { formatWatts } from "@core/format";
import type { HostId, SeriesHistoryStats } from "@core/generated/types";
import { currentLayout, held, selectPower } from "@core/live-selectors";
import { parseLabels } from "@core/series-key";
import { useMemo } from "react";
import { shallow } from "zustand/shallow";
import { useHostLive } from "@/data/live";
import { StatStrip } from "@/module/stat-strip";
import { Text } from "@/ui/text";

const COMPONENTS = [
  { key: "cpu", label: "CPU" },
  { key: "gpu", label: "GPU" },
  { key: "ane", label: "ANE" },
  { key: "dram", label: "DRAM" },
] as const;

/** The power rails a host without a component split reports (`power.sensor`). */
function useRailItems(host: HostId, live: boolean) {
  const layout = useHostLive(host, currentLayout);
  const rails = useMemo(
    () =>
      (layout?.byMetric.get("power.sensor") ?? []).map((key) => ({
        key,
        label: parseLabels(key).name ?? key,
      })),
    [layout]
  );
  const values = useHostLive(
    host,
    (s) => rails.map(({ key }) => (live ? held(s, key) : null)),
    shallow
  );
  return rails.map(({ label }, index) => ({
    label,
    value: formatWatts(values[index]),
  }));
}

/** System draw beside its components (or rails), over the range's stats. */
export function PowerStats({
  host,
  live,
  stats,
}: {
  host: HostId;
  live: boolean;
  stats: readonly SeriesHistoryStats[];
}) {
  const rails = useRailItems(host, live);
  const power = useHostLive(host, selectPower, shallow);
  const items = power.components
    ? COMPONENTS.map(({ key, label }) => ({
        label,
        value: formatWatts(live ? power[key] : null),
      }))
    : rails;
  return (
    <StatStrip
      lead={{
        label: "System",
        value: formatWatts(live ? power.system : null),
        seriesKey: "power.system",
        format: formatWatts,
      }}
      items={items}
      stats={stats}
    />
  );
}

/** How the host measures CPU power, when it says (D-065). */
export function CpuPowerNote({ host, live }: { host: HostId; live: boolean }) {
  const source = useHostLive(host, (s) =>
    live ? held(s, "power.cpu_source") : null
  );
  const note = cpuPowerNote(source);
  return note ? <Text variant="caption">{note}</Text> : null;
}
