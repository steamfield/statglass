/** Combines the row's compact summary and vitals for the visible and spoken readings. */
import { formatPercent } from "@core/format";
import type { HostVitals } from "@core/generated/types";
import {
  type HostReading,
  type HostReadingUnits,
  hostReadings,
} from "@core/host-readings";
import { useWindowDimensions, View } from "react-native";
import { Text } from "@/ui/text";
import { InlineBar } from "@/widgets/inline-bar";
import { BarSwatch } from "@/widgets/stack-bar";
import { StatList } from "@/widgets/stat-list";
import { StreamArea } from "@/widgets/stream-area";
import { ROW_CPU_HEIGHT, type RowCharts } from "./row-model";

const FOUR_COLUMN_MIN_WIDTH = 360;
const LARGE_TYPE_SCALE = 1.35;

type Summary = Pick<
  HostVitals,
  "cpu_pct" | "memory_pct" | "net_rx_bps" | "net_tx_bps"
>;

function currentVitals(
  vitals: HostVitals | null,
  latest: Summary | undefined,
  memoryKnown: boolean
): HostVitals | null {
  if (!latest) return vitals;
  // A compact frame can precede the first vitals response.
  return {
    as_of_ms: null,
    load_1m: null,
    cores: null,
    memory_pressure: null,
    disk_used_bytes: null,
    disk_free_bytes: null,
    disk_total_bytes: null,
    disk_low: false,
    ...vitals,
    ...latest,
    // Until the roster has capacity the summary cannot convert bytes to percent.
    memory_pct: memoryKnown ? latest.memory_pct : (vitals?.memory_pct ?? null),
  };
}

/**
 * Formats both lanes and the grid from the same live observations, with disk and
 * network in the paired Mac's units.
 */
export function rowReadings(
  vitals: HostVitals | null,
  latest: Summary | undefined,
  memoryKnown: boolean,
  live: boolean,
  units: HostReadingUnits
) {
  const current = currentVitals(vitals, latest, memoryKnown);
  const memory = live ? current?.memory_pct : null;
  return {
    cpu: formatPercent(live ? current?.cpu_pct : null),
    memory: formatPercent(memory),
    fraction: memory == null ? null : memory / 100,
    ...hostReadings(current, live, units),
  };
}

type Readings = ReturnType<typeof rowReadings>;

/** A CPU history lane followed by the memory meter and host context. */
export function RowContext({
  readings,
  cpu,
  ticks,
}: {
  readings: Readings;
  cpu: RowCharts["cpu"] | null;
  ticks: RowCharts["cpuTicks"];
}) {
  return (
    <View className="gap-3">
      <View className="gap-1.5">
        <View className="flex-row items-center gap-2">
          <BarSwatch step={1} accent="cpu" />
          <Text variant="label">CPU</Text>
          <Text variant="cardFigure" className="ml-auto shrink text-right">
            {readings.cpu}
          </Text>
        </View>
        {cpu && (
          <>
            <StreamArea {...cpu} height={ROW_CPU_HEIGHT} />
            <WindowTicks ticks={ticks} />
          </>
        )}
      </View>
      <InlineBar
        label="Memory"
        value={readings.memory}
        fraction={readings.fraction}
        layout="row"
        accent="mem"
      />
      <ReadingsGrid items={readings.vitals} />
    </View>
  );
}

/** The window labels under the CPU plot, spread edge to edge; "now" is brighter. */
function WindowTicks({ ticks }: { ticks: readonly string[] }) {
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      className="flex-row justify-between"
    >
      {ticks.map((tick, i) => (
        <Text
          // A window under 2 s repeats a label; the slot is the identity.
          // biome-ignore lint/suspicious/noArrayIndexKey: fixed tick slots
          key={i}
          variant="caption"
          tone={i === ticks.length - 1 ? undefined : "faint"}
          tabular
        >
          {tick}
        </Text>
      ))}
    </View>
  );
}

function ReadingsGrid({ items }: { items: HostReading[] }) {
  const { fontScale, width } = useWindowDimensions();
  if (fontScale < LARGE_TYPE_SCALE && width >= FOUR_COLUMN_MIN_WIDTH)
    return <StatList layout="grid" items={items} />;

  // StatList itself stacks at accessibility sizes. Give each cell half a row.
  return (
    <View className="flex-row flex-wrap gap-y-2">
      {items.map((item) => (
        <View key={item.label} className="w-1/2 pr-2">
          <StatList layout="grid" items={[item]} />
        </View>
      ))}
    </View>
  );
}
