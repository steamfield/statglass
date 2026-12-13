import { MISSING } from "@core/format";
import type { SeriesHistoryStats } from "@core/generated/types";
import { windowLabel } from "@core/live-window";
import { seriesKeyString } from "@core/series-key";
import { useWindowDimensions, View } from "react-native";
import { usePhoneSettings } from "@/data/phone-settings";
import { Text } from "@/ui/text";

export interface StatItem {
  label: string;
  value: string;
  seriesKey?: string;
  format?: (value: number) => string;
  period?: boolean;
  formatAvg?: (value: number) => string;
}

function Stat({
  label,
  value,
  stacked,
  period,
  range,
}: Pick<StatItem, "label" | "value" | "period"> & {
  stacked: boolean;
  range: string;
}) {
  return (
    <View
      accessible
      accessibilityLabel={label}
      accessibilityHint={period ? `Over the last ${range}` : undefined}
      accessibilityValue={{ text: value }}
      className={stacked ? "" : "pr-2"}
      style={{ width: stacked ? "100%" : "50%" }}
    >
      <Text variant="caption">{period ? `${label} · ${range}` : label}</Text>
      <Text variant="cardFigure">{value}</Text>
    </View>
  );
}

export function StatStrip({
  lead,
  items,
  stats,
}: {
  lead: StatItem;
  items: readonly StatItem[];
  stats: readonly SeriesHistoryStats[];
}) {
  const range = windowLabel(usePhoneSettings((s) => s.chartWindowMs));
  const stacked = useWindowDimensions().fontScale >= 1.5;
  const summary =
    lead.seriesKey === undefined
      ? undefined
      : stats.find(({ key }) => seriesKeyString(key) === lead.seriesKey);
  return (
    <View className="gap-2">
      <View
        accessible
        accessibilityLabel={lead.label}
        accessibilityValue={{ text: lead.value }}
      >
        <View className="flex-row flex-wrap items-baseline gap-1">
          <Text variant="caption">{lead.label}</Text>
          {lead.value !== MISSING && <Text variant="caption">· Now</Text>}
        </View>
        <Text variant="heroFigure">{lead.value}</Text>
      </View>
      <View className="flex-row flex-wrap gap-y-3">
        {items.map((item) => (
          <Stat range={range} stacked={stacked} key={item.label} {...item} />
        ))}
      </View>
      {lead.format && (
        <View className="flex-row flex-wrap gap-y-3">
          <Stat
            range={range}
            stacked={stacked}
            label="Avg"
            period
            value={
              summary?.avg == null
                ? MISSING
                : (lead.formatAvg ?? lead.format)(summary.avg)
            }
          />
          <Stat
            range={range}
            stacked={stacked}
            label="Peak"
            period
            value={summary?.peak == null ? MISSING : lead.format(summary.peak)}
          />
        </View>
      )}
    </View>
  );
}
