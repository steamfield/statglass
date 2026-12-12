/** Legend, scrub markers and the pinned readout under a module chart. */

import type { Accent } from "@core/widget-models/tokens";
import { useColorScheme, View } from "react-native";
import { Button } from "@/ui/button";
import { Text } from "@/ui/text";
import { resolveColor } from "@/widgets/colors";
import type { ScrubMarker } from "./chart-scrub";
import type { ChartFigure, ChartSeries } from "./chart-types";

const DOT_SIZE = 7;
const DOT_RADIUS = DOT_SIZE / 2;

/** Series swatches and labels; hidden for a single series. */
export function ChartLegend({
  series,
  accent,
}: {
  series: readonly ChartSeries[];
  accent: Accent;
}) {
  const scheme = useColorScheme() === "dark" ? "dark" : "light";
  if (series.length < 2) return null;
  return (
    <View className="flex-row flex-wrap gap-3">
      {series.map(({ key, label, step }) => (
        <View key={key} className="flex-row items-center gap-1.5">
          <View
            accessible={false}
            className="size-2 rounded-full"
            style={{
              backgroundColor: resolveColor(
                { kind: "accent", step, ink: true },
                scheme,
                accent
              ),
            }}
          />
          <Text variant="caption">{label}</Text>
        </View>
      ))}
    </View>
  );
}

/** A dot on each series at the scrubbed bucket. */
export function ScrubMarkers({
  markers,
  left,
  accent,
}: {
  markers: readonly ScrubMarker[];
  left: number;
  accent: Accent;
}) {
  const scheme = useColorScheme() === "dark" ? "dark" : "light";
  return (
    <>
      {markers.map(({ key, step, top }) => (
        <View
          key={key}
          testID="scrub-marker"
          accessible={false}
          pointerEvents="none"
          className="absolute size-[7px] rounded-full border-[1.5px] bg-background"
          // Runtime pixel coordinates and resolved accent ink for the scrubbed point.
          style={{
            left: left - DOT_RADIUS,
            top: top - DOT_RADIUS,
            borderColor: resolveColor(
              { kind: "accent", step, ink: true },
              scheme,
              accent
            ),
          }}
        />
      ))}
    </>
  );
}

/** The scrubbed time, resolution and per-series figures, with a clear button when pinned. */
export function ChartReadout({
  time,
  resolution,
  values,
  gapNote,
  accent,
  clear,
}: {
  time: string;
  resolution: string | null;
  values: readonly ChartFigure[];
  gapNote: string | null;
  accent: Accent;
  clear?: (() => void) | undefined;
}) {
  const scheme = useColorScheme() === "dark" ? "dark" : "light";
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
          values.map(({ key, label, step, figure }) => (
            <View key={key} className="flex-row items-center gap-1.5">
              <View
                accessible={false}
                className="size-2 rounded-full"
                // Theme-resolved series ink color.
                style={{
                  backgroundColor: resolveColor(
                    { kind: "accent", step, ink: true },
                    scheme,
                    accent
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
