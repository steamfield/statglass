import { useLayoutEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { motionEasings } from "@/theme.generated";
import { useMotion } from "./motion";
import { Text } from "./text";

const THUMB_EASING = Easing.bezier(...motionEasings.easeOut);
const HEADER_SEGMENT_WIDTH = 46;
const HEADER_MAX_SCALE = 1.35;

/** A single-select track with a compact layout for navigation bars. */
export function SegmentedControl<V extends string | number>({
  segments,
  value,
  onChange,
  accessibilityLabel,
  compact = false,
}: {
  segments: readonly { value: V; label: string; hint?: string }[];
  value: V;
  onChange(value: V): void;
  accessibilityLabel: string;
  compact?: boolean;
}) {
  const [measuredWidth, setMeasuredWidth] = useState(0);
  const trackWidth = compact
    ? HEADER_SEGMENT_WIDTH * segments.length
    : measuredWidth;
  const selectedIndex = segments.findIndex(
    (segment) => segment.value === value
  );
  const segmentWidth = segments.length > 0 ? trackWidth / segments.length : 0;

  if (segments.length === 0) return null;

  return (
    <View
      className={
        compact ? "rounded-xl bg-track px-0.5" : "rounded-xl bg-track p-0.5"
      }
    >
      <View
        accessibilityRole="tablist"
        accessibilityLabel={accessibilityLabel}
        className="relative flex-row"
        // The native bar measures its custom item before the first onLayout.
        style={compact ? { width: trackWidth } : undefined}
        onLayout={
          compact
            ? undefined
            : ({ nativeEvent }) => setMeasuredWidth(nativeEvent.layout.width)
        }
      >
        {selectedIndex >= 0 && segmentWidth > 0 && (
          <SegmentThumb
            compact={compact}
            index={selectedIndex}
            width={segmentWidth}
          />
        )}
        {segments.map(({ value: segment, label, hint }, index) => {
          const selected = index === selectedIndex;
          return (
            <Pressable
              key={segment}
              accessibilityRole="tab"
              accessibilityLabel={`${label}, ${accessibilityLabel}`}
              accessibilityState={{ selected }}
              accessibilityHint={hint}
              className={`min-h-touch min-w-touch flex-1 items-center justify-center active:opacity-70 ${compact ? "px-0.5" : "px-1 py-2"}`}
              onPress={() => onChange(segment)}
            >
              <Text
                variant={selected ? "cardTitle" : "label"}
                className="text-center"
                maxFontSizeMultiplier={compact ? HEADER_MAX_SCALE : undefined}
                numberOfLines={compact ? 1 : undefined}
              >
                {label}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

// Animated.View takes native positioning so the thumb can move in measured points.
const styles = StyleSheet.create({
  inset: { top: 2, bottom: 2 },
  thumb: { position: "absolute", start: 0, top: 0, bottom: 0 },
});

function SegmentThumb({
  index,
  width,
  compact,
}: {
  compact: boolean;
  index: number;
  width: number;
}) {
  const { fast } = useMotion();
  const position = useSharedValue(index);
  const previousIndex = useRef(index);

  useLayoutEffect(() => {
    const changed = index !== previousIndex.current;
    previousIndex.current = index;
    position.set(
      changed && fast > 0
        ? withTiming(index, { duration: fast, easing: THUMB_EASING })
        : index
    );
  }, [fast, index, position]);

  const thumbStyle = useAnimatedStyle(() => ({
    width,
    transform: [{ translateX: position.get() * width }],
  }));
  return (
    <Animated.View
      testID="segment-thumb"
      pointerEvents="none"
      style={[styles.thumb, compact && styles.inset, thumbStyle]}
    >
      <View className="flex-1 rounded-[10px] bg-card dark:bg-raised" />
    </Animated.View>
  );
}
