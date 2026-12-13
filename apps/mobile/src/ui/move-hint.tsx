/** Dismissible instructions shown until a list has been rearranged. */
import { View } from "react-native";
import { Button } from "./button";
import { Text } from "./text";

/** A touch-sized dismissal next to the gesture, outside the drag surface. */
export function MoveHint({
  message,
  dismiss,
}: {
  message: string;
  dismiss(): void;
}) {
  return (
    <View className="flex-row items-center justify-between gap-2">
      <Text variant="label" className="shrink">
        {message}
      </Text>
      <Button
        variant="link"
        label="Dismiss"
        accessibilityLabel={`Dismiss: ${message}`}
        onPress={dismiss}
      />
    </View>
  );
}
