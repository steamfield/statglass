import { MISSING } from "@core/format";
import type { SeriesHistoryStats } from "@core/generated/types";
import { seriesKeyString } from "@core/series-key";
import { useWindowDimensions, View } from "react-native";
import { Text } from "@/ui/text";

export interface StatItem {
  label: string;
  value: string;
  seriesKey?: string;
  format?: (value: number) => string;
  formatAvg?: (value: number) => string;
}

function Stat({
  label,
  value,
  stacked,
}: Pick<StatItem, "label" | "value"> & { stacked: boolean }) {
  return (
    <View
      accessible
      accessibilityLabel={label}
      accessibilityValue={{ text: value }}
      className={stacked ? "" : "pr-2"}
      style={{ width: stacked ? "100%" : "50%" }}
    >
      <Text variant="caption">{label}</Text>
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
        <Text variant="caption">{lead.label}</Text>
        <Text variant="heroFigure">{lead.value}</Text>
      </View>
      <View className="flex-row flex-wrap gap-y-3">
        {items.map((item) => (
          <Stat stacked={stacked} key={item.label} {...item} />
        ))}
        {lead.format && (
          <>
            <Stat
              stacked={stacked}
              label="Avg"
              value={
                summary?.avg == null
                  ? MISSING
                  : (lead.formatAvg ?? lead.format)(summary.avg)
              }
            />
            <Stat
              stacked={stacked}
              label="Peak"
              value={
                summary?.peak == null ? MISSING : lead.format(summary.peak)
              }
            />
          </>
        )}
      </View>
    </View>
  );
}
