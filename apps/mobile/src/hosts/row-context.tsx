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
import { StreamArea } from "@/widgets/stream-area";
import { ROW_CPU_HEIGHT, type RowCharts, type RowLatest } from "./row-model";

const FOUR_COLUMN_MIN_WIDTH = 560;
/** From this Dynamic Type scale the row stacks its columns and lets its status wrap. */
export const LARGE_TYPE_SCALE = 1.5;

function currentVitals(
  vitals: HostVitals | null,
  latest: RowLatest | undefined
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
  };
}

/**
 * Formats both lanes and the grid from the same live observations, with disk and
 * network in the paired Mac's units.
 */
export function rowReadings(
  vitals: HostVitals | null,
  latest: RowLatest | undefined,
  live: boolean,
  units: HostReadingUnits
) {
  const current = currentVitals(vitals, latest);
  const memory = live ? current?.memory_pct : null;
  const readings = hostReadings(current, live, units);
  const pressure =
    live && current?.memory_pressure?.kind === "level"
      ? current.memory_pressure.level
      : null;
  const warning =
    pressure === 2
      ? "Critical memory pressure"
      : (readings.diskWarning ??
        (pressure === 1 ? "Memory pressure warning" : null));
  return {
    warning,
    pressure,
    cpu: formatPercent(live ? current?.cpu_pct : null),
    memory: formatPercent(memory),
    fraction: memory == null ? null : memory / 100,
    ...readings,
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
  cpu: RowCharts["cpu"];
  ticks: RowCharts["cpuTicks"];
}) {
  return (
    <View className="gap-3">
      <View className="gap-1.5">
        <View className="flex-row items-center gap-2">
          <BarSwatch step={1} accent="cpu" />
          <Text variant="label">CPU</Text>
          <Text
            variant="cardFigure"
            className="ml-auto shrink text-right"
            numberOfLines={1}
          >
            {readings.cpu}
          </Text>
        </View>
        <StreamArea {...cpu} height={ROW_CPU_HEIGHT} />
        <WindowTicks ticks={ticks} />
      </View>
      <InlineBar
        label="Memory"
        value={readings.memory}
        fraction={readings.fraction}
        accent="mem"
      />
      <ReadingsGrid readings={readings} />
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
          numberOfLines={1}
          tone={i === ticks.length - 1 ? undefined : "faint"}
          tabular
        >
          {tick}
        </Text>
      ))}
    </View>
  );
}

function readingTone(item: HostReading, readings: Readings) {
  if (item.label === "Disk" && readings.diskWarning) return "warning";
  if (item.label === "Mem pressure") {
    if (readings.pressure === 2) return "destructive";
    if (readings.pressure === 1) return "warning";
  }
  return "muted";
}

function ReadingsGrid({ readings }: { readings: Readings }) {
  const { fontScale, width } = useWindowDimensions();
  const span =
    fontScale >= LARGE_TYPE_SCALE
      ? "w-full"
      : width / fontScale >= FOUR_COLUMN_MIN_WIDTH
        ? "w-1/4"
        : "w-1/2";
  return (
    <View className="flex-row flex-wrap gap-y-2">
      {readings.vitals.map((item) => {
        const tone = readingTone(item, readings);
        // Fit both rates (and long free-space values) even on narrower phones.
        // Reserve the second line before the first reply, at this text size.
        const lines = item.label === "Network" || item.label === "Disk" ? 2 : 1;
        return (
          <View key={item.label} className={`${span} gap-0.5 pr-2`}>
            <Text
              variant="caption"
              numberOfLines={1}
              tone={tone}
              weight={tone === "muted" ? "regular" : "semibold"}
            >
              {item.label}
            </Text>
            <Text
              variant="value"
              numberOfLines={lines}
              style={{ height: Math.ceil(17 * fontScale) * lines }}
            >
              {item.value}
              {item.secondary && (
                <Text variant="label">
                  {lines === 2 ? "\n" : " "}
                  {item.secondary}
                </Text>
              )}
            </Text>
          </View>
        );
      })}
    </View>
  );
}
