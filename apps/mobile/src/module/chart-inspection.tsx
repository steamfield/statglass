/** Fixed plot overlays and the reserved area used at larger text sizes. */
import { PAUSE_EXPLANATION } from "@core/history-state";
import { type ComponentProps, useEffect, useState } from "react";
import { useWindowDimensions, View } from "react-native";
import {
  usePhoneSettings,
  usePhoneSettingsActions,
} from "@/data/phone-settings";
import { Button } from "@/ui/button";
import { Text } from "@/ui/text";
import { ChartReadout } from "./chart-readout";
import type { usePinnedFrame } from "./chart-scrub";

type Reading = Omit<ComponentProps<typeof ChartReadout>, "time"> & {
  time: string | null;
};
type Scrub = ReturnType<typeof usePinnedFrame>["scrub"];
const OFFSET = 18;
const HINT = "Drag to inspect. Touch and hold to pin.";

/** Keep the readout beside the finger while it fits, clamping it at both ends. */
function overlayLeft(x: number, width: number, box: number) {
  const right = x + OFFSET;
  const left = x - OFFSET - box;
  const start =
    right + box <= width
      ? right
      : left >= 0
        ? left
        : x < width / 2
          ? right
          : left;
  return Math.max(0, Math.min(width - box, start));
}

function Overlay({
  x,
  width,
  reading,
}: {
  x: number;
  width: number;
  reading: ComponentProps<typeof ChartReadout>;
}) {
  const [box, setBox] = useState(Math.min(width, 210));
  return (
    <View
      testID="chart-overlay"
      pointerEvents="none"
      accessible={false}
      className="absolute top-1 left-0 rounded-lg bg-background p-2"
      onLayout={({ nativeEvent }) => setBox(nativeEvent.layout.width)}
      style={{
        transform: [{ translateX: overlayLeft(x, width, box) }],
        maxWidth: Math.min(width, 210),
      }}
    >
      <ChartReadout {...reading} />
    </View>
  );
}

/** Measure both the full legend and the longest gap message in the current text size. */
function ReservedReading({
  labels,
  selected,
}: {
  labels: readonly string[];
  selected: ComponentProps<typeof ChartReadout> | null;
}) {
  return (
    <View testID="reserved-chart-readout">
      <View
        pointerEvents="none"
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        className="gap-1 overflow-hidden opacity-0"
      >
        <View className="flex-row flex-wrap items-baseline gap-2">
          <Text variant="caption" tabular>
            Nov 28, 08:08:08
          </Text>
          <Text variant="caption">15 min avg</Text>
        </View>
        {/* Each alternative takes the full width. The taller one sets the row height. */}
        <View className="flex-row">
          <View className="w-full shrink-0 gap-1">
            {labels.map((label) => (
              <Text
                key={label}
                className="pl-4"
                variant="value"
              >{`${label} · 888.88 GB/s`}</Text>
            ))}
          </View>
          <Text variant="caption" className="w-full shrink-0">
            {PAUSE_EXPLANATION}
          </Text>
        </View>
      </View>
      {selected && (
        <View className="absolute inset-x-0 top-0">
          <ChartReadout {...selected} />
        </View>
      )}
    </View>
  );
}

function InspectionControls({
  scrub,
  resolution,
}: {
  scrub: Scrub;
  resolution: string | null;
}) {
  const { set } = usePhoneSettingsActions();
  const taught = usePhoneSettings((s) => s.dismissedChartHint);
  const inspected = scrub.selection !== null;
  useEffect(() => {
    if (inspected && !taught) set({ dismissedChartHint: true });
  }, [inspected, taught, set]);
  const caption = taught ? resolution : HINT;
  return (
    <View className="min-h-touch justify-center">
      {/* At accessibility sizes the hint wraps. Keep its height when the pin replaces it. */}
      <Text
        variant="caption"
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        className="opacity-0"
      >
        {HINT}
      </Text>
      <View className="absolute inset-0 justify-center">
        {scrub.isPinned ? (
          <View className="flex-row items-center justify-between">
            <Text variant="label" weight="semibold">
              Pinned
            </Text>
            <Button variant="link" label="Clear pin" onPress={scrub.clear} />
          </View>
        ) : !inspected && caption ? (
          <Text variant="caption">{caption}</Text>
        ) : null}
      </View>
    </View>
  );
}

/** Keep the clear action and inspection hint in the same space throughout a gesture. */
export function useInspection({
  scrub,
  width,
  height,
  reading,
  labels,
  enabled,
}: {
  scrub: Scrub;
  width: number;
  height: number;
  reading: Reading;
  labels: readonly string[];
  enabled: boolean;
}) {
  const { fontScale } = useWindowDimensions();
  const { time } = reading;
  const reserve =
    fontScale > 1.25 ||
    labels.length > 3 ||
    height < 130 ||
    (width > 0 && width < 200);
  const selected = time === null ? null : { ...reading, time };
  const overlay =
    !reserve && selected ? (
      <Overlay reading={selected} x={scrub.x} width={width} />
    ) : null;
  const footer =
    enabled || selected ? (
      <View>
        {reserve && <ReservedReading labels={labels} selected={selected} />}
        <InspectionControls scrub={scrub} resolution={reading.resolution} />
      </View>
    ) : null;
  return { overlay, footer };
}
