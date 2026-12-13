/** Distinguish a stationary release from a drag back to its origin. */
import { useMemo } from "react";
import { Gesture } from "react-native-gesture-handler";
import { useSharedValue } from "react-native-reanimated";
import { HOLD_MS } from "./reorder-row";

const MOVE_SLOP = 6;

/** Track absolute movement on the UI thread, even before the item crosses a boundary. */
export function useReorderPan(canDrag: boolean, trackRelease: boolean) {
  const touchOrigin = useSharedValue<{ x: number; y: number } | null>(null);
  const moved = useSharedValue(false);
  const pan = useMemo(() => {
    const gesture = Gesture.Pan()
      .enabled(canDrag)
      .activateAfterLongPress(HOLD_MS);
    if (!trackRelease) return gesture;
    return gesture
      .onTouchesDown(({ allTouches }) => {
        "worklet";
        const touch = allTouches[0];
        if (allTouches.length !== 1 || !touch) return;
        touchOrigin.set({ x: touch.absoluteX, y: touch.absoluteY });
        moved.set(false);
      })
      .onTouchesMove(({ allTouches }) => {
        "worklet";
        const touch = allTouches[0];
        const origin = touchOrigin.get();
        if (!touch || !origin || moved.get()) return;
        if (
          Math.hypot(touch.absoluteX - origin.x, touch.absoluteY - origin.y) >
          MOVE_SLOP
        ) {
          moved.set(true);
        }
      });
  }, [canDrag, moved, touchOrigin, trackRelease]);
  return { pan, moved };
}
