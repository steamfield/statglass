/** Native pickup and accessible moves share one row and one order. */
import {
  createContext,
  type ReactElement,
  useContext,
  useMemo,
  useState,
} from "react";
import {
  type AccessibilityActionInfo,
  AccessibilityInfo,
  View,
  type ViewProps,
} from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import {
  type ReorderableListReorderEvent,
  useIsActive,
  useReorderableDrag,
} from "react-native-reorderable-list";

/** Time before a stationary finger owns the row. */
export const HOLD_MS = 400;
/** Maximum finger travel for a stationary release, in points. */
export const MOVE_SLOP = 6;
type PanGesture = ReturnType<typeof Gesture.Pan>;
/** Moves supplied to the accessible element within a row. */
export type ReorderAccessibility = Required<
  Pick<ViewProps, "accessibilityActions" | "onAccessibilityAction">
>;
const BodyGesture = createContext<ReturnType<typeof Gesture.LongPress> | null>(
  null
);

/** Leaves the density button outside the card body's pickup area. */
export function ReorderBody({ children }: { children: ReactElement }) {
  const gesture = useContext(BodyGesture);
  return gesture ? (
    <GestureDetector gesture={gesture}>{children}</GestureDetector>
  ) : (
    children
  );
}

/** Suppresses Pressable's tap on release after native pickup. */
export const holdPress = { delayLongPress: HOLD_MS, onLongPress() {} };

/** Retains a measured slot while live content may expand or disappear. */
export function ReorderRow({
  stationaryRelease,
  bodyOnly,
  dragging,
  index,
  movable,
  accessibilityOnItem,
  label,
  pan,
  move,
  render,
}: {
  dragging: boolean;
  stationaryRelease: (() => void) | undefined;
  bodyOnly: boolean;
  index: number;
  movable: readonly boolean[];
  accessibilityOnItem: boolean;
  label: string;
  pan: PanGesture;
  move(event: ReorderableListReorderEvent): void;
  render(
    isActive: boolean,
    reorderAccessibility?: ReorderAccessibility
  ): ReactElement;
}) {
  const [height, setHeight] = useState<number>();
  const drag = useReorderableDrag();
  const isActive = useIsActive();
  const canMove = movable[index] ?? false;
  const hold = useMemo(
    () =>
      stationaryRelease
        ? Gesture.LongPress()
            .withTestId(`quick-actions-${label}`)
            .minDuration(HOLD_MS)
            .maxDistance(MOVE_SLOP)
            .runOnJS(true)
            .onEnd((_, success) => {
              if (success) stationaryRelease();
            })
        : Gesture.LongPress()
            .enabled(canMove)
            .minDuration(HOLD_MS)
            .simultaneousWithExternalGesture(pan)
            .onStart(() => {
              "worklet";
              drag();
            }),
    [canMove, drag, pan, stationaryRelease, label]
  );

  const previous = movable.lastIndexOf(true, index - 1);
  const next = movable.indexOf(true, index + 1);
  const actions: AccessibilityActionInfo[] = [];
  if (index > 0 && previous >= 0)
    actions.push({ name: "moveUp", label: "Move up" });
  if (next >= 0) actions.push({ name: "moveDown", label: "Move down" });
  if (accessibilityOnItem && index > 0 && previous >= 0)
    actions.push({ name: "moveToTop", label: "Move to top" });
  const reorderAccessibility: ReorderAccessibility = {
    accessibilityActions: actions,
    onAccessibilityAction: ({ nativeEvent, currentTarget }) => {
      if (
        nativeEvent.actionName === "moveToTop" &&
        index > 0 &&
        previous >= 0
      ) {
        move({ from: index, to: movable.indexOf(true) });
      } else if (
        nativeEvent.actionName === "moveUp" &&
        index > 0 &&
        previous >= 0
      ) {
        move({ from: index, to: previous });
      } else if (nativeEvent.actionName === "moveDown" && next >= 0) {
        move({ from: index, to: next });
      } else return;
      // The keyed cell moves with its host. Refocus after React applies its new position.
      if (
        accessibilityOnItem &&
        currentTarget &&
        typeof currentTarget !== "number"
      ) {
        requestAnimationFrame(() =>
          AccessibilityInfo.sendAccessibilityEvent(currentTarget, "focus")
        );
      }
    },
  };

  const content = (
    <View
      collapsable={false}
      className="min-h-touch justify-center"
      onLayout={({ nativeEvent }) => {
        if (!dragging || height === undefined)
          setHeight(nativeEvent.layout.height);
      }}
      style={
        dragging && height !== undefined
          ? { height, overflow: "hidden" }
          : undefined
      }
    >
      {/* Keep the row's buttons reachable as separate VoiceOver targets. */}
      {canMove && !accessibilityOnItem && actions.length > 0 && (
        <View
          className="absolute inset-0"
          pointerEvents="none"
          accessible
          accessibilityLabel={label}
          {...reorderAccessibility}
        />
      )}
      {render(
        dragging && isActive,
        canMove && accessibilityOnItem ? reorderAccessibility : undefined
      )}
    </View>
  );
  if (bodyOnly)
    return <BodyGesture.Provider value={hold}>{content}</BodyGesture.Provider>;
  return <GestureDetector gesture={hold}>{content}</GestureDetector>;
}
