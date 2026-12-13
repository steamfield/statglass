/** Ordered module cards and their controls on the host screen. */
import type { HostRecord } from "@core/generated/types";
import type { HostLive } from "@core/live-state";
import type { PopoverCard } from "@core/popover/card-order";
import * as Haptics from "expo-haptics";
import { useRouter } from "expo-router";
import { memo, useContext, useMemo } from "react";
import {
  type AccessibilityActionInfo,
  ActionSheetIOS,
  View,
} from "react-native";
import Animated, {
  Easing,
  useAnimatedStyle,
  withTiming,
} from "react-native-reanimated";
import { UnavailableCard } from "@/cards/unavailable-card";
import { isHistoryModule, MODULE_TITLES } from "@/data/history";
import { useHostLive } from "@/data/live";
import {
  usePhoneSettings,
  usePhoneSettingsActions,
} from "@/data/phone-settings";
import { Button } from "@/ui/button";
import { LiftedCard } from "@/ui/card";
import { Entrance } from "@/ui/entrance";
import { useMotion } from "@/ui/motion";
import { MoveHint } from "@/ui/move-hint";
import { ReorderList } from "@/ui/reorder-list";
import { DashboardControls } from "./dashboard-controls";
import { DashboardEditor } from "./dashboard-editor";
import {
  cardIds,
  cardModuleStates,
  dashboardSlots,
  refillSlots,
  slotId,
  slotLabel,
} from "./dashboard-order";
import { LiveCard } from "./live-card";

const selectCapabilities = ({ capabilities }: HostLive) => capabilities;

const selectOrder = (settings: { cardOrder: PopoverCard[] | null }) =>
  settings.cardOrder;
const selectDensity = (settings: { compact: Record<PopoverCard, boolean> }) =>
  settings.compact;

const cardActions: AccessibilityActionInfo[] = [
  { name: "toggleCompact", label: "Toggle compact" },
  { name: "open", label: "Open" },
];
/**
 * Render a host's module cards with their order and density controls.
 * @throws If a card has no matching controls.
 */
export const CardStack = memo(function CardStack({
  host,
  dimmed,
}: {
  host: HostRecord;
  dimmed: boolean;
}) {
  const { id } = host;
  const { active, setDragging, editing, setEditing, showSwitchHint } =
    useContext(DashboardControls);
  const hiddenCards = usePhoneSettings((s) => s.hiddenCards);
  const dismissed = usePhoneSettings((s) => s.dismissedCardHint);
  const router = useRouter();
  const { set } = usePhoneSettingsActions();
  const cardOrder = usePhoneSettings(selectOrder);
  const compact = usePhoneSettings(selectDensity);
  const capabilities = useHostLive(id, selectCapabilities);
  const modules = useMemo(() => cardModuleStates(capabilities), [capabilities]);
  const { fast, easeOut } = useMotion();
  const opacity = useAnimatedStyle(() => {
    const target = dimmed ? 0.5 : 1;
    return {
      opacity:
        fast === 0
          ? target
          : withTiming(target, {
              duration: fast,
              easing: Easing.bezier(...easeOut),
            }),
    };
  });
  const slots = useMemo(
    () => dashboardSlots(modules, hiddenCards, cardOrder),
    [modules, hiddenCards, cardOrder]
  );
  const movable = active && capabilities !== null && !editing;
  const controls = useMemo(
    () =>
      new Map(
        cardIds.map((card) => [
          card,
          {
            onOpen: () =>
              router.push({
                pathname: "/(hosts)/[host]/[module]",
                params: { host: id, module: card },
              }),
            onToggleDensity: () => {
              set(({ compact }) => ({
                compact: { ...compact, [card]: !compact[card] },
              }));
              void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(
                (error: unknown) =>
                  console.warn("Couldn’t play card density haptic", error)
              );
            },
          },
        ])
      ),
    [id, router, set]
  );

  function reorder(ids: string[]) {
    set(({ cardOrder }) => ({
      cardOrder: refillSlots(cardOrder, ids),
      dismissedCardHint: true,
    }));
  }

  function moveToTop(card: PopoverCard) {
    reorder([card, ...slots.map(slotId).filter((id) => id !== card)]);
  }

  function showMenu(id: string) {
    if (!isHistoryModule(id)) return;
    const canMoveToTop = slots.findIndex((slot) => slotId(slot) === id) > 0;
    if (modules[id] !== "on") {
      if (canMoveToTop)
        ActionSheetIOS.showActionSheetWithOptions(
          { options: ["Move to top", "Cancel"], cancelButtonIndex: 1 },
          (index) => {
            if (index === 0) moveToTop(id);
          }
        );
      return;
    }
    const control = controls.get(id);
    if (!control) return;
    ActionSheetIOS.showActionSheetWithOptions(
      {
        options: [
          compact[id] ? "Expand" : "Compact",
          `Open ${MODULE_TITLES[id]}`,
          ...(canMoveToTop ? ["Move to top"] : []),
          "Cancel",
        ],
        cancelButtonIndex: canMoveToTop ? 3 : 2,
      },
      (index) => {
        if (index === 0) control.onToggleDensity();
        if (index === 1) control.onOpen();
        if (index === 2 && canMoveToTop) moveToTop(id);
      }
    );
  }

  return (
    <>
      {movable && slots.length > 1 && !showSwitchHint && !dismissed && (
        <MoveHint
          message="Touch and hold a card to move it"
          dismiss={() => set({ dismissedCardHint: true })}
        />
      )}
      <Animated.View accessibilityLabel="Module cards" style={opacity}>
        <ReorderList
          nested
          data={slots}
          keyOf={slotId}
          itemLabel={slotLabel}
          enabled={movable}
          bodyOnly
          onDraggingChange={setDragging}
          accessibilityOnItem
          onReorder={reorder}
          onReleaseWithoutMove={showMenu}
          renderItem={({ item, index, isActive, reorderAccessibility }) => {
            const spacing = index === 0 ? "" : "pt-2";
            if (item.kind === "unavailable") {
              return (
                <LiftedCard.Provider value={isActive}>
                  <View className={spacing}>
                    <Entrance>
                      <UnavailableCard
                        {...reorderAccessibility}
                        module={item.module}
                        state={item.state}
                      />
                    </Entrance>
                  </View>
                </LiftedCard.Provider>
              );
            }
            const { card } = item;
            const control = controls.get(card);
            if (!control) throw new Error(`Missing controls for ${card}`);
            const moveActions =
              reorderAccessibility?.accessibilityActions ?? [];
            return (
              <LiftedCard.Provider value={isActive}>
                <View className={spacing}>
                  <Entrance>
                    <LiveCard
                      {...control}
                      card={card}
                      host={id}
                      compact={compact[card]}
                      stale={dimmed}
                      totalBytes={host.info.mem_total_bytes}
                      includeBattery={
                        modules.battery === "on" &&
                        !hiddenCards.includes("battery")
                      }
                      macOs={host.info.os === "mac_os"}
                      accessibilityActions={[...cardActions, ...moveActions]}
                      onAccessibilityAction={(event) => {
                        const { nativeEvent } = event;
                        if (nativeEvent.actionName === "toggleCompact")
                          control.onToggleDensity();
                        else if (nativeEvent.actionName === "open")
                          control.onOpen();
                        else
                          reorderAccessibility?.onAccessibilityAction?.(event);
                      }}
                    />
                  </Entrance>
                </View>
              </LiftedCard.Provider>
            );
          }}
        />
      </Animated.View>
      <Button
        variant="link"
        label="Edit dashboard"
        className="self-center"
        onPress={() => setEditing(true)}
      />
      {active && editing && (
        <DashboardEditor
          initial={{ cardOrder, hiddenCards, compact }}
          modules={modules}
          onClose={() => setEditing(false)}
        />
      )}
    </>
  );
});
