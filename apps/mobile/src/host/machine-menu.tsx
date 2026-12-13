/** The machine picker follows the same filtered roster as swipe navigation. */
import type { HostRecord } from "@core/generated/types";
import { Pressable, ScrollView, View } from "react-native";
import { GroupedList } from "@/ui/grouped-list";
import { Icon } from "@/ui/icons";
import { ListRow } from "@/ui/list-row";
import { Sheet } from "@/ui/sheet";
import { Text } from "@/ui/text";

/** Shows the position independently of UIKit's collapsing machine title. */
export function PagePosition({
  index,
  count,
  hint,
  dismiss,
}: {
  index: number;
  count: number;
  hint: boolean;
  dismiss(): void;
}) {
  if (count < 2) return null;
  return (
    <View className="flex-row items-center gap-3 px-4 pt-1">
      <Text variant="value" tone="muted">
        {index + 1} of {count}
      </Text>
      {hint && (
        <>
          <Text variant="label" className="flex-1">
            Swipe to switch machines
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Dismiss swipe hint"
            className="min-h-touch min-w-touch items-center justify-center active:opacity-70"
            onPress={dismiss}
          >
            <Icon name="xmark" size={14} />
          </Pressable>
        </>
      )}
    </View>
  );
}

/** Lists all reachable machines, including those without a live connection. */
export function MachineMenu({
  hosts,
  current,
  close,
  choose,
  edit,
}: {
  hosts: HostRecord[];
  current: string;
  close(): void;
  choose(id: string): void;
  edit(): void;
}) {
  return (
    <Sheet visible title="Switch machine" onClose={close}>
      <ScrollView contentContainerClassName="gap-4 pb-4">
        <GroupedList>
          {hosts.map(({ id, display_name }) => (
            <ListRow
              key={id}
              title={display_name}
              accessory="checkmark"
              selected={id === current}
              onPress={() => choose(id)}
            />
          ))}
        </GroupedList>
        <GroupedList>
          <ListRow title="Edit dashboard" onPress={edit} />
        </GroupedList>
      </ScrollView>
    </Sheet>
  );
}
