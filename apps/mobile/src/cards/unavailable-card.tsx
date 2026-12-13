import { type UiModule, unavailableText } from "@core/module-state";
import type { Accent } from "@core/widget-models/tokens";
import { View, type ViewProps } from "react-native";
import { CARD_TITLE_ROLE, CardGlow, StatusIcon } from "@/cards/module-card";
import type { UnavailableCardProps } from "@/cards/types";
import { Card, PressableCard } from "@/ui/card";
import { holdPress, ReorderBody } from "@/ui/reorder-row";
import { Text } from "@/ui/text";
import { BarSwatch } from "@/widgets/stack-bar";

const MESSAGE_ROLE = "label";

const MODULES: Record<UiModule, readonly [title: string, accent: Accent]> = {
  cpu: ["CPU", "cpu"],
  gpu: ["GPU", "gpu"],
  memory: ["Memory", "mem"],
  power: ["Power & Sensors", "power"],
  network: ["Network", "net"],
  disk: ["Disk", "disk"],
  battery: ["Battery", "battery"],
};

/** An unavailable module stays in the stack with its explanation. */
export function UnavailableCard({
  module,
  state,
  ...moves
}: UnavailableCardProps &
  Pick<ViewProps, "accessibilityActions" | "onAccessibilityAction">) {
  const [title, accent] = MODULES[module];
  return (
    <UnavailableCardRow
      {...moves}
      title={title}
      accent={accent}
      reason={unavailableText(state, "host") ?? "Not available"}
    />
  );
}

export function UnavailableCardRow({
  title,
  accent,
  reason,
  onOpen,
  accessibilityActions,
  onAccessibilityAction,
}: {
  title: string;
  accent: Accent;
  reason: string;
  onOpen?: () => void;
} & Pick<ViewProps, "accessibilityActions" | "onAccessibilityAction">) {
  const label = `${title}, ${reason}`;
  const className = "flex-row flex-wrap items-center justify-between gap-x-2";
  const row = (
    <>
      <CardGlow accent={accent} />
      <View className="flex-row items-center gap-2">
        <BarSwatch step={1} accent={accent} />
        <Text variant={CARD_TITLE_ROLE}>{title}</Text>
      </View>
      <View className="ml-auto flex-row items-center gap-1.5">
        <StatusIcon kind="info" />
        <Text variant={MESSAGE_ROLE} className="shrink">
          {reason}
        </Text>
      </View>
    </>
  );
  return (
    <ReorderBody>
      {onOpen ? (
        <PressableCard
          {...holdPress}
          accessibilityLabel={label}
          accessibilityActions={accessibilityActions}
          onAccessibilityAction={onAccessibilityAction}
          className={className}
          onPress={onOpen}
        >
          {row}
        </PressableCard>
      ) : (
        <Card
          accessibilityActions={accessibilityActions}
          onAccessibilityAction={onAccessibilityAction}
          accessible
          accessibilityLabel={label}
          className={className}
        >
          {row}
        </Card>
      )}
    </ReorderBody>
  );
}
