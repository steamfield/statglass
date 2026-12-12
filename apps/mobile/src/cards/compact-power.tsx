/** The compact Power card's body: the system-power trace and the battery meter. */
import type { batteryCard } from "@core/popover/cards";
import type { StreamAreaData } from "@core/widget-models/stream-area";
import { View } from "react-native";
import { BatteryNotice } from "@/cards/battery-card";
import { CardStream } from "@/cards/card-stream";
import { Text } from "@/ui/text";
import { WidgetAccent } from "@/widgets/accent";
import { MeterTrack } from "@/widgets/meter-track";

/**
 * Draw the 14 pt power trace, and under it the battery's power state beside
 * its charge meter when the host has a battery, with the battery's own
 * read-failure notice below the meter. The charge figure itself is in the
 * card's headline.
 */
export function CompactPowerBody({
  stream,
  battery,
  batteryNotice,
}: {
  stream: StreamAreaData | null;
  battery: ReturnType<typeof batteryCard> | null;
  batteryNotice?: string | undefined;
}) {
  return (
    <>
      <CardStream stream={stream} compact />
      {battery && (
        <WidgetAccent value="battery">
          <View className="flex-row items-center gap-2">
            <Text variant="caption" className="shrink">
              {battery.status}
            </Text>
            <View className="min-w-6 flex-1">
              <MeterTrack fraction={battery.chargeFraction} />
            </View>
          </View>
          <BatteryNotice notice={batteryNotice} />
        </WidgetAccent>
      )}
    </>
  );
}
