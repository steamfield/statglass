import { View } from "react-native";
import { Button } from "@/ui/button";
import { Text } from "@/ui/text";

/**
 * One line of page state, with an optional Retry.
 * @param spokenMessage - What VoiceOver reads when `message` changes too often to repeat.
 */
export function ModuleNotice({
  message,
  spokenMessage,
  error = false,
  onRetry,
}: {
  message: string;
  spokenMessage?: string;
  error?: boolean;
  onRetry?: (() => void) | undefined;
}) {
  return (
    <View className="gap-1">
      <Text
        variant="label"
        accessibilityLabel={spokenMessage}
        accessibilityLiveRegion="polite"
        accessibilityRole={error ? "alert" : undefined}
        tone={error ? "destructive" : undefined}
      >
        {message}
      </Text>
      {onRetry && (
        <Button
          variant="link"
          label="Retry"
          onPress={onRetry}
          className="self-start"
        />
      )}
    </View>
  );
}
