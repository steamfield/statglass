import { View } from "react-native";
import { LIVE_PROCESS_LIMIT } from "@/data/processes";
import { Text } from "@/ui/text";

/** Process pages have a fixed limit. Event counts are unknown until history arrives. */
export function WaitingRows({ kind }: { kind: "processes" | "events" }) {
  const processes = kind === "processes";
  const label = processes ? "Waiting for live processes…" : "Loading events…";
  return (
    <View
      accessible
      accessibilityLabel={label}
      accessibilityState={{ busy: true }}
    >
      <View className="min-h-touch justify-center">
        <Text variant="label">{label}</Text>
      </View>
      {Array.from(
        { length: processes ? LIVE_PROCESS_LIMIT - 1 : 1 },
        (_, index) => (
          <View
            key={String(index + 1)}
            className="min-h-touch flex-row items-center justify-between border-border border-t"
          >
            <View className="h-3 w-1/3 rounded bg-track" />
            <View className="h-3 w-16 rounded bg-track" />
          </View>
        )
      )}
    </View>
  );
}
