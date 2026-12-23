import {
  type ReactNode,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import Animated, {
  Easing,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withTiming,
} from "react-native-reanimated";
import { useMotion } from "@/ui/motion";

interface WipeStart {
  pending: number;
  edgeMs: number | undefined;
  since: number;
}

/** Scrolling shrinks the share even when the first reading stands still. */
function onlyScrolled(
  previous: WipeStart | null,
  pending: number,
  edgeMs: number | undefined,
  intervalMs: number
) {
  if (previous?.edgeMs === undefined || edgeMs === undefined) return false;
  if (previous.pending === 1 && pending === 0) return false;
  return previous.edgeMs - edgeMs <= intervalMs / 2;
}

/** A retained range stays visible while the requested range loads. */
export function useWipe(
  pending: number,
  edgeMs?: number,
  intervalMs = 0,
  preview = false
) {
  const { wipe, fast, enter, easeTick } = useMotion();
  const last = useRef<WipeStart | null>(null);
  const target = preview ? 0 : pending;
  const position = useSharedValue(target);
  const opacity = useSharedValue(1);
  const marks = useSharedValue(1);
  const light = useSharedValue(0);
  const [wiping, setWiping] = useState(false);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a tick that moves only the edge must not cut a running wipe short; the effect below keeps the edge.
  useLayoutEffect(() => {
    const previous = last.current;
    const now = performance.now();
    const since = previous?.pending ? previous.since : now;
    last.current = { pending, edgeMs, since };
    const from = previous?.pending ?? pending;
    const reduceMotion = ReduceMotion.Never;
    position.set(target);
    if (wipe && onlyScrolled(previous, pending, edgeMs, intervalMs)) {
      setWiping(false);
      return;
    }
    opacity.set(1);
    marks.set(1);
    light.set(0);
    if (!wipe || from <= pending) {
      setWiping(false);
      return;
    }

    const fade = { duration: enter, easing: Easing.linear, reduceMotion };
    if (from === 1 && now - since < fast) {
      setWiping(false);
      opacity.set(0);
      opacity.set(withTiming(1, fade));
      return;
    }
    const timing = {
      duration: wipe,
      easing: Easing.bezier(...easeTick),
      reduceMotion,
    };
    setWiping(true);
    position.set(from);
    position.set(withTiming(pending, timing));
    light.set(1);
    light.set(withTiming(0, timing));
    if (from === 1) {
      marks.set(0);
      marks.set(withDelay(wipe / 2, withTiming(1, fade), reduceMotion));
    }
    // Release the gradient once the UI thread has faded it out.
    const timer = setTimeout(() => setWiping(false), wipe);
    return () => clearTimeout(timer);
  }, [
    pending,
    intervalMs,
    target,
    wipe,
    fast,
    enter,
    easeTick,
    position,
    opacity,
    marks,
    light,
  ]);

  useLayoutEffect(() => {
    if (last.current) last.current.edgeMs = edgeMs;
  }, [edgeMs]);

  const clip = useAnimatedStyle(() => ({
    opacity: opacity.get(),
    transform: [{ translateX: `${position.get() * 100}%` as const }],
  }));
  const counter = useAnimatedStyle(() => ({
    transform: [{ translateX: `${-position.get() * 100}%` as const }],
  }));
  const cover = useAnimatedStyle(() => ({
    transform: [{ translateX: `${(position.get() - 1) * 100}%` as const }],
  }));
  const edge = useAnimatedStyle(() => ({
    opacity: light.get(),
    transform: [{ translateX: `${position.get() * 100}%` as const }],
  }));
  const late = useAnimatedStyle(() => ({ opacity: marks.get() }));
  // One object while nothing changes, so a memoized plot skips its parent's renders.
  return useMemo(
    () => ({ clip, counter, cover, edge, late, wiping, pending }),
    [clip, counter, cover, edge, late, wiping, pending]
  );
}

export type Wipe = ReturnType<typeof useWipe>;

/** Move the clip and its contents in opposite directions so the samples stay put. */
export function WipeData({
  wipe,
  children,
}: {
  wipe: Wipe;
  children: ReactNode;
}) {
  return (
    <Animated.View style={[{ overflow: "hidden" }, wipe.clip]}>
      <Animated.View style={wipe.counter}>{children}</Animated.View>
    </Animated.View>
  );
}
