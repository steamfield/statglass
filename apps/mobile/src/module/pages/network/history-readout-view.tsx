/** The scrubbed bucket's readout under the Network history chart, with a swatch per direction. */
import { NETWORK_HERO } from "@core/module-hero";
import { useColorScheme, View } from "react-native";
import { Button } from "@/ui/button";
import { Text } from "@/ui/text";
import { resolveColor } from "@/widgets/colors";

const { upKey, downKey, upLabel, downLabel } = NETWORK_HERO.chart;

/** The time, resolution and both rates (or the gap's note), with Clear pin while pinned. */
export function NetworkReadout({
  time,
  resolution,
  upload,
  download,
  gapNote,
  clear,
}: {
  time: string;
  resolution: string | null;
  upload: string;
  download: string;
  gapNote: string | null;
  clear?: (() => void) | undefined;
}) {
  const scheme = useColorScheme() === "dark" ? "dark" : "light";
  const rows = [
    { key: upKey, label: upLabel, figure: upload, step: 2 as const },
    { key: downKey, label: downLabel, figure: download, step: 1 as const },
  ];
  return (
    <View className="flex-row flex-wrap items-start justify-between gap-2">
      <View className="shrink gap-1">
        <View className="flex-row flex-wrap items-baseline gap-2">
          <Text variant="caption" tabular>
            {time}
          </Text>
          {resolution && <Text variant="caption">{resolution}</Text>}
        </View>
        {gapNote !== null ? (
          <Text variant="caption">{gapNote}</Text>
        ) : (
          rows.map(({ key, label, figure, step }) => (
            <View key={key} className="flex-row items-center gap-1.5">
              <View
                accessible={false}
                className="size-2 rounded-full"
                // Theme-resolved series ink color.
                style={{
                  backgroundColor: resolveColor(
                    { kind: "accent", step, ink: true },
                    scheme,
                    "net"
                  ),
                }}
              />
              <Text variant="value">
                {label} · {figure}
              </Text>
            </View>
          ))
        )}
      </View>
      {clear && <Button variant="link" label="Clear pin" onPress={clear} />}
    </View>
  );
}
