/** The compact Power card's body: the system-power trace and the battery meter. */
import type { batteryCard } from "@core/popover/cards";
import type { StreamAreaData } from "@core/widget-models/stream-area";
import { View } from "react-native";
import { CardStream } from "@/cards/card-stream";
import { Text } from "@/ui/text";
import { WidgetAccent } from "@/widgets/accent";
import { MeterTrack } from "@/widgets/meter-track";

/**
 * Draw the 14 pt power trace, and under it the battery's power state beside
 * its charge meter when the host has a battery. The charge figure itself is
 * in the card's headline.
 */
export function CompactPowerBody({
  stream,
  battery,
}: {
  stream: StreamAreaData | null;
  battery: ReturnType<typeof batteryCard> | null;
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
        </WidgetAccent>
      )}
    </>
  );
}
