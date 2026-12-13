/** Coordinates lift, release and commit for nested cards and standalone lists. */
import * as Haptics from "expo-haptics";
import {
  type ReactElement,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { AccessibilityInfo, AppState } from "react-native";
import { runOnJS } from "react-native-reanimated";
import ReorderableList, {
  NestedReorderableList,
  type ReorderableListDragEndEvent,
  type ReorderableListDragStartEvent,
  type ReorderableListProps,
  type ReorderableListReorderEvent,
  reorderItems,
} from "react-native-reorderable-list";
import { useUnlocked } from "@/lock/unlocked";
import { useMotion } from "./motion";
import { useReorderPan } from "./reorder-pan";
import { type ReorderAccessibility, ReorderRow } from "./reorder-row";

const STILL_CELL = { opacity: 1, transform: [] };
/** Reorder controls plus the list chrome that Hosts already supplies. */
export interface ReorderListProps<T>
  extends Pick<
    ReorderableListProps<T>,
    | "accessibilityLabel"
    | "style"
    | "contentContainerStyle"
    | "contentInsetAdjustmentBehavior"
    | "onViewableItemsChanged"
    | "ItemSeparatorComponent"
    | "refreshControl"
    | "ListHeaderComponent"
    | "ListEmptyComponent"
  > {
  enabled?: boolean;
  bodyOnly?: boolean;
  onDraggingChange?(dragging: boolean): void;
  data: readonly T[];
  keyOf(item: T): string;
  itemLabel(item: T): string;
  isItemMovable?(item: T): boolean;
  accessibilityOnItem?: boolean;
  nested?: boolean;
  renderItem(info: {
    item: T;
    index: number;
    isActive: boolean;
    reorderAccessibility?: ReorderAccessibility;
  }): ReactElement;
  onReorder(ids: string[]): void;
  onReleaseWithoutMove?(id: string): void;
}

/** A drag saves only when it still refers to the same visible order. */
export function ReorderList<T>({
  enabled = true,
  bodyOnly = false,
  onDraggingChange,
  data,
  keyOf,
  itemLabel,
  isItemMovable,
  accessibilityOnItem = false,
  nested,
  renderItem,
  onReorder,
  onReleaseWithoutMove,
  ...listProps
}: ReorderListProps<T>) {
  const unlocked = useUnlocked();
  const [dragging, setDragging] = useState(false);
  const [interrupted, interrupt] = useState(false);
  const { fast } = useMotion();
  const List = nested ? NestedReorderableList : ReorderableList;
  const items = useMemo(() => [...data], [data]);
  const movable = useMemo(() => {
    const flags = items.map(
      (item) => enabled && unlocked && (isItemMovable?.(item) ?? true)
    );
    return flags.filter(Boolean).length > 1 ? flags : flags.fill(false);
  }, [enabled, unlocked, isItemMovable, items]);
  const canDrag = !interrupted && movable.some(Boolean);
  const trackRelease = onReleaseWithoutMove !== undefined;
  const { pan, moved } = useReorderPan(canDrag, trackRelease);
  const pickup = useRef<{
    index: number;
    id: string;
    order: string[];
    destination: number | null;
  } | null>(null);
  const committed = useRef({
    itemLabel,
    onDraggingChange,
    items,
    keyOf,
    movable,
    onReorder,
    onReleaseWithoutMove,
  });

  const cancel = useCallback(() => {
    if (!pickup.current) return;
    // Disabling the native pan returns the displaced rows to their slots.
    interrupt(true);
    pickup.current = null;
    setDragging(false);
    committed.current.onDraggingChange?.(false);
  }, []);

  useLayoutEffect(() => {
    if (!interrupted) return;
    const frame = requestAnimationFrame(() => interrupt(false));
    return () => cancelAnimationFrame(frame);
  }, [interrupted]);

  // The native gesture can still call a callback from before the last reorder.
  useLayoutEffect(() => {
    const lifted = pickup.current;
    if (
      lifted &&
      (!movable[lifted.index] ||
        items.length !== lifted.order.length ||
        items.some((item, i) => keyOf(item) !== lifted.order[i]))
    )
      cancel();
    committed.current = {
      itemLabel,
      onDraggingChange,
      items,
      keyOf,
      movable,
      onReorder,
      onReleaseWithoutMove,
    };
  }, [
    cancel,
    items,
    keyOf,
    movable,
    onReorder,
    onReleaseWithoutMove,
    itemLabel,
    onDraggingChange,
  ]);

  useLayoutEffect(() => {
    const listener = AppState.addEventListener("change", (phase) => {
      if (phase !== "active") cancel();
    });
    return () => {
      listener.remove();
      if (pickup.current) committed.current.onDraggingChange?.(false);
      pickup.current = null;
    };
  }, [cancel]);

  function lift(index: number) {
    const { items, keyOf, movable } = committed.current;
    const order = items.map(keyOf);
    const id = order[index];
    if (id === undefined || !movable[index]) return;
    if (
      pickup.current ||
      AppState.currentState === "background" ||
      AppState.currentState === "inactive"
    )
      return;
    pickup.current = { index, id, order, destination: null };
    setDragging(true);
    committed.current.onDraggingChange?.(true);
    impact(Haptics.ImpactFeedbackStyle.Medium);
  }

  function drop(
    { from, to, cancelled }: ReorderableListDragEndEvent,
    moved: boolean
  ) {
    const lifted = pickup.current;
    if (lifted?.index !== from) return;
    setDragging(false);
    committed.current.onDraggingChange?.(false);
    if (!accessibilityOnItem && !cancelled)
      impact(Haptics.ImpactFeedbackStyle.Light);
    if (cancelled || from === to) {
      pickup.current = null;
      const { items, keyOf, onReleaseWithoutMove } = committed.current;
      if (
        !cancelled &&
        !moved &&
        items.some((item) => keyOf(item) === lifted.id)
      ) {
        onReleaseWithoutMove?.(lifted.id);
      }
    } else {
      lifted.destination = to;
    }
  }

  function settle({ from, to }: ReorderableListReorderEvent) {
    const lifted = pickup.current;
    if (lifted?.index !== from || lifted.destination !== to) return;
    pickup.current = null;
    move({ from, to }, true);
  }

  function move({ from, to }: ReorderableListReorderEvent, drag = false) {
    const { items, keyOf, movable, onReorder } = committed.current;
    if (from === to || !movable[from] || items[to] === undefined) return;
    const order = items.map(keyOf);
    const movableIds = new Set(order.filter((_, index) => movable[index]));
    const reordered = reorderItems(order, from, to)
      .filter((id) => movableIds.has(id))
      .values();
    const next = order.map((id) =>
      movableIds.has(id) ? (reordered.next().value ?? id) : id
    );
    if (!next.some((id, index) => id !== order[index])) return;
    onReorder(next);
    if (drag && accessibilityOnItem) impact(Haptics.ImpactFeedbackStyle.Light);
    const item = items[from];
    if (!drag && accessibilityOnItem && item !== undefined)
      AccessibilityInfo.announceForAccessibility(
        `${committed.current.itemLabel(item)}, ${to + 1} of ${order.length}`
      );
  }

  return (
    <List
      {...listProps}
      data={items}
      keyExtractor={keyOf}
      scrollEnabled={!nested}
      shouldUpdateActiveItem
      animationDuration={fast}
      {...(fast === 0 && { cellAnimations: STILL_CELL })}
      // The library uses Gesture.Pan() internally. Its declaration resolves
      // PanGesture to the newer Gesture Handler 3 API with the same name.
      panGesture={
        pan as unknown as NonNullable<ReorderableListProps<T>["panGesture"]>
      }
      onDragStart={({ index }: ReorderableListDragStartEvent) => {
        "worklet";
        runOnJS(lift)(index);
      }}
      onDragEnd={(event: ReorderableListDragEndEvent) => {
        "worklet";
        runOnJS(drop)(event, trackRelease && moved.get());
      }}
      onReorder={settle}
      renderItem={({ item, index }) => (
        <ReorderRow
          dragging={dragging}
          bodyOnly={bodyOnly}
          index={index}
          movable={movable}
          accessibilityOnItem={accessibilityOnItem}
          stationaryRelease={
            items.length === 1 && enabled && unlocked && onReleaseWithoutMove
              ? () => onReleaseWithoutMove(keyOf(item))
              : undefined
          }
          label={itemLabel(item)}
          pan={pan}
          move={move}
          render={(isActive, reorderAccessibility) =>
            renderItem({
              item,
              index,
              isActive,
              ...(reorderAccessibility && { reorderAccessibility }),
            })
          }
        />
      )}
    />
  );
}

function impact(style: Haptics.ImpactFeedbackStyle) {
  void Haptics.impactAsync(style).catch((error: unknown) => {
    console.warn("Couldn’t play reorder haptic", error);
  });
}
