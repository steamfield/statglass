import type { Accent } from "@core/widget-models/tokens";
import { useEffect, useId, useState } from "react";
import { StyleSheet, useColorScheme, View } from "react-native";
import Animated, {
  cancelAnimation,
  Easing,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withRepeat,
  withTiming,
} from "react-native-reanimated";
import Svg, { Defs, LinearGradient, Mask, Rect, Stop } from "react-native-svg";
import { motionDurations } from "@/theme.generated";
import { useMotion } from "@/ui/motion";
import { Text } from "@/ui/text";
import { resolveColor } from "./colors";
import type { Wipe } from "./lib/wipe";

interface Plot {
  accent: Accent;
  height: number;
  axis?: number;
}

/** Light trails the left edge and peaks on the zero line. */
function Light({
  accent,
  height,
  axis = height,
  sweep,
}: Plot & { sweep: boolean }) {
  const scheme = useColorScheme() ?? "light";
  const id = useId();
  const color = resolveColor(
    { kind: "accent", step: 1, ink: false },
    scheme,
    accent
  );
  const ink = resolveColor(
    { kind: "accent", step: 1, ink: true },
    scheme,
    accent
  );
  return (
    <Svg width={sweep ? "60%" : "22%"} height={height} accessible={false}>
      <Defs>
        <LinearGradient id={`${id}-vertical`} x1="0" x2="0" y1="0" y2="100%">
          <Stop offset={0} stopColor={color} stopOpacity={0} />
          <Stop offset={axis / height} stopColor={color} />
          <Stop
            offset={1}
            stopColor={color}
            stopOpacity={axis < height ? 0 : 1}
          />
        </LinearGradient>
        <Mask id={`${id}-mask`} maskType="alpha">
          <Rect width="100%" height={height} fill={`url(#${id}-vertical)`} />
        </Mask>
        <LinearGradient id={`${id}-light`} x1="0" x2="100%" y1="0" y2="0">
          <Stop offset={0} stopColor={color} stopOpacity={sweep ? 0 : 0.4} />
          <Stop
            offset={sweep ? 0.18 : 0}
            stopColor={color}
            stopOpacity={sweep ? 0.26 : 0.4}
          />
          <Stop offset={1} stopColor={color} stopOpacity={0} />
        </LinearGradient>
        {sweep && (
          <LinearGradient id={`${id}-ink`} x1="0" x2="100%" y1="0" y2="0">
            <Stop offset={0} stopColor={ink} stopOpacity={0} />
            <Stop offset={0.18} stopColor={ink} />
            <Stop offset={1} stopColor={ink} stopOpacity={0} />
          </LinearGradient>
        )}
      </Defs>
      <Rect
        width="100%"
        height={height}
        mask={`url(#${id}-mask)`}
        fill={`url(#${id}-light)`}
      />
      {sweep && (
        <Rect width="100%" y={axis - 1} height={1} fill={`url(#${id}-ink)`} />
      )}
    </Svg>
  );
}

function Sweep(plot: Plot) {
  const { fast, sweep, easeSweep } = useMotion();
  const x = useSharedValue(100);
  useEffect(() => {
    const pass = withTiming(-60, {
      duration: sweep,
      easing: Easing.bezier(...easeSweep),
      reduceMotion: ReduceMotion.Never,
    });
    x.set(
      withDelay(
        fast,
        withRepeat(pass, -1, false, undefined, ReduceMotion.Never),
        ReduceMotion.Never
      )
    );
    return () => cancelAnimation(x);
  }, [fast, sweep, easeSweep, x]);
  const style = useAnimatedStyle(() => ({
    transform: [{ translateX: `${x.get()}%` as const }],
  }));
  return (
    <Animated.View
      testID="chart-sweep"
      style={[StyleSheet.absoluteFill, style]}
    >
      <Light {...plot} sweep />
    </Animated.View>
  );
}

function Caption() {
  const { entry, easeOut } = useMotion();
  const [visible, setVisible] = useState(false);
  const opacity = useSharedValue(0);
  useEffect(() => {
    const timer = setTimeout(() => setVisible(true), motionDurations.sweep);
    return () => clearTimeout(timer);
  }, []);
  useEffect(() => {
    if (visible)
      opacity.set(
        entry
          ? withTiming(1, {
              duration: entry,
              easing: Easing.bezier(...easeOut),
              reduceMotion: ReduceMotion.Never,
            })
          : 1
      );
  }, [visible, entry, easeOut, opacity]);
  const style = useAnimatedStyle(() => ({ opacity: opacity.get() }));
  return visible ? (
    <Animated.View style={style}>
      <Text
        variant="caption"
        tone="faint"
        className="rounded bg-card px-1.5"
        numberOfLines={1}
      >
        Loading history
      </Text>
    </Animated.View>
  ) : null;
}

export function ChartPending({
  leftFrac = 0,
  widthFrac = 1,
  ...plot
}: Plot & { leftFrac?: number; widthFrac?: number }) {
  const { sweep } = useMotion();
  if (plot.height <= 0 || widthFrac <= 0) return null;
  return (
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      className="absolute top-0 items-center justify-center overflow-hidden"
      style={{
        left: `${100 * leftFrac}%`,
        width: `${100 * widthFrac}%`,
        height: plot.height,
      }}
    >
      {sweep > 0 && <Sweep {...plot} />}
      {plot.height >= 60 && widthFrac >= 0.3 && <Caption />}
    </View>
  );
}

/** Sits over the stationary plot, outside the moving clip. */
export function ChartLight({ wipe, ...plot }: Plot & { wipe: Wipe }) {
  return (
    <>
      {wipe.wiping && plot.height > 0 && (
        <Animated.View
          pointerEvents="none"
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={[StyleSheet.absoluteFill, wipe.edge]}
        >
          <Light {...plot} sweep={false} />
        </Animated.View>
      )}
      {wipe.pending > 0 && <ChartPending {...plot} widthFrac={wipe.pending} />}
    </>
  );
}
