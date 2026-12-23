import { networkCard } from "@core/popover/cards";
import {
  type MirrorBarsData,
  mirrorBarsModel,
} from "@core/widget-models/mirror-bars";
import type { ColorRef } from "@core/widget-models/tokens";
import { useState } from "react";
import { useColorScheme, View } from "react-native";
import Animated from "react-native-reanimated";
import { useMotion } from "@/ui/motion";
import { Text } from "@/ui/text";
import { ChartLight } from "./chart-pending";
import { resolveColor } from "./colors";
import { useTickScroll } from "./lib/stream-motion";
import { useWipe, type Wipe, WipeData } from "./lib/wipe";

// The card supplies the direction names even before it has a reading.
const NETWORK_DIRECTIONS = networkCard(
  { rx: null, tx: null, linkRate: null },
  {}
).items;

function BarRow({
  heights,
  slots,
  height,
  gap,
  color,
  above = false,
}: {
  heights: readonly (number | null)[];
  slots: number;
  height: number;
  gap: number;
  color: ColorRef;
  above?: boolean;
}) {
  const scheme = useColorScheme() ?? "light";
  const fill = resolveColor(color, scheme);
  const ink =
    scheme === "light" && color.kind === "accent"
      ? resolveColor({ ...color, ink: true }, scheme)
      : fill;
  // Slot positions stay stable as the window advances.
  const positions = Array.from({ length: slots }, (_, index) => index);
  return (
    <View
      className={above ? "flex-row items-end" : "flex-row items-start"}
      style={{ height, columnGap: gap }}
    >
      {positions.map((slot) => {
        const barHeight = heights[slot];
        return barHeight == null ? (
          <View key={slot} className="flex-1" />
        ) : (
          <View
            key={slot}
            testID="mirror-bar"
            className={above ? "flex-1 rounded-t-sm" : "flex-1 rounded-b-sm"}
            style={{
              height: barHeight,
              backgroundColor: barHeight < 4 ? ink : fill,
            }}
          />
        );
      })}
    </View>
  );
}

/** Up and down bars mirrored around a stationary baseline. */
type MirrorProps = MirrorBarsData & { pendingFrac?: number };

export function MirrorBars(data: MirrorProps) {
  return (
    <View>
      <MirrorBarsPlot {...data} />
      {data.accent === "net" && (
        <View
          className="flex-row flex-wrap justify-between gap-x-2"
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        >
          {NETWORK_DIRECTIONS.map(({ label }) => (
            <Text key={label} variant="axis">
              {label}
            </Text>
          ))}
        </View>
      )}
    </View>
  );
}

/** The plot shared by the Network card and row sparkbars. */
export function MirrorBarsPlot(data: MirrorProps) {
  const pending = data.loading ? 1 : (data.pendingFrac ?? 0);
  const slots = Math.max(data.up.length, data.down.length, 1);
  const edgeMs =
    !data.loading && data.pendingFrac !== undefined && data.tEndMs !== undefined
      ? data.tEndMs + (1 - (1 - pending) * slots) * data.intervalMs
      : undefined;
  const wipe = useWipe(pending, edgeMs, data.intervalMs);
  return <MirrorPlot {...data} wipe={wipe} />;
}

export function MirrorPlot({ wipe, ...data }: MirrorBarsData & { wipe: Wipe }) {
  const { loading, tEndMs, intervalMs, upHeight = 18, downHeight = 30 } = data;
  const { slots, up, down, upColor, downColor, ariaLabel } =
    mirrorBarsModel(data);
  const [width, setWidth] = useState(0);
  const { tick } = useMotion();
  const slotWidth = width / slots;
  // Leave room for marks even when the buckets are packed into a narrow row.
  const gap = Math.min(2, slotWidth / 2);
  const scroll = useTickScroll(tEndMs, intervalMs, slotWidth, !!loading, tick);
  return (
    <View
      accessible
      accessibilityRole="image"
      accessibilityLabel={ariaLabel}
      accessibilityState={{ busy: wipe.pending > 0 }}
      className="overflow-hidden"
      onLayout={({ nativeEvent }) => setWidth(nativeEvent.layout.width)}
    >
      <WipeData wipe={wipe}>
        <Animated.View style={scroll}>
          <BarRow
            heights={up}
            slots={slots}
            height={upHeight}
            gap={gap}
            color={upColor}
            above
          />
          <View className="h-px" />
          <BarRow
            heights={down}
            slots={slots}
            height={downHeight}
            gap={gap}
            color={downColor}
          />
        </Animated.View>
      </WipeData>
      <View
        className="absolute inset-x-0 h-px bg-axis"
        style={{ top: upHeight }}
      />
      <ChartLight
        wipe={wipe}
        accent={data.accent}
        height={upHeight + downHeight + 1}
        axis={upHeight + 1}
      />
    </View>
  );
}
