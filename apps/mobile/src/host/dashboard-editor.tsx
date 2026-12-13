/** A local dashboard draft. Only Done writes the three dashboard preferences. */
import { unavailableText } from "@core/module-state";
import type { PopoverCard } from "@core/popover/card-order";
import { useState } from "react";
import { ScrollView, Switch, View } from "react-native";
import { MODULE_TITLES } from "@/data/history";
import {
  DEFAULT_PHONE_SETTINGS,
  type PhoneSettings,
  usePhoneSettingsActions,
} from "@/data/phone-settings";
import { Button } from "@/ui/button";
import { GroupedList } from "@/ui/grouped-list";
import { SegmentedControl } from "@/ui/segmented-control";
import { Sheet } from "@/ui/sheet";
import { Text } from "@/ui/text";
import { cardIds, type cardModuleStates } from "./dashboard-order";

type Dashboard = Pick<PhoneSettings, "hiddenCards" | "compact" | "cardOrder">;
type States = ReturnType<typeof cardModuleStates>;

/** Edit the common phone dashboard without changing host capabilities. */
export function DashboardEditor({
  initial,
  modules,
  onClose,
}: {
  initial: Dashboard;
  modules: States;
  onClose(): void;
}) {
  const [draft, update] = useState(initial);
  const { set } = usePhoneSettingsActions();
  const { compact, hiddenCards } = draft;
  function show(card: PopoverCard, shown: boolean) {
    update({
      ...draft,
      hiddenCards: shown
        ? hiddenCards.filter((id) => id !== card)
        : [...hiddenCards, card],
    });
  }
  function restore() {
    update({
      compact: DEFAULT_PHONE_SETTINGS.compact,
      cardOrder: null,
      hiddenCards: [],
    });
  }
  return (
    <Sheet
      visible
      title="Edit dashboard"
      onClose={onClose}
      onDone={() => {
        set(draft);
        onClose();
      }}
    >
      <ScrollView>
        <View className="gap-3 pb-4">
          <Text variant="label">Applies to all machines on this iPhone</Text>
          <GroupedList>
            {cardIds.map((card) => {
              const shown = !hiddenCards.includes(card);
              const merged =
                card === "battery" &&
                shown &&
                !hiddenCards.includes("power") &&
                modules.power === "on" &&
                modules.battery === "on";
              const title = card === "power" ? "Power" : MODULE_TITLES[card];
              const reason = merged
                ? "Shown in Power"
                : modules[card] === "on"
                  ? null
                  : (unavailableText(modules[card], "host") ??
                    "Not available on this host");
              return (
                <View key={card} className="gap-1 px-3 pb-2">
                  <View className="min-h-touch flex-row items-center justify-between gap-2">
                    <View className="shrink">
                      <Text variant="body">{title}</Text>
                      {reason && <Text variant="label">{reason}</Text>}
                    </View>
                    <Switch
                      accessibilityLabel={`Show ${title}`}
                      accessibilityHint={reason ?? undefined}
                      className="min-h-touch min-w-touch"
                      value={shown}
                      onValueChange={(value) => show(card, value)}
                    />
                  </View>
                  {shown && !reason && (
                    <SegmentedControl
                      accessibilityLabel={title}
                      segments={[
                        { label: "Expanded", value: "expanded" },
                        { label: "Compact", value: "compact" },
                      ]}
                      value={compact[card] ? "compact" : "expanded"}
                      onChange={(value) =>
                        update({
                          ...draft,
                          compact: { ...compact, [card]: value === "compact" },
                        })
                      }
                    />
                  )}
                </View>
              );
            })}
          </GroupedList>
          <Button label="Restore defaults" variant="link" onPress={restore} />
        </View>
      </ScrollView>
    </Sheet>
  );
}
