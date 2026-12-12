/** The host page’s Network card. */
import { networkCard } from "@core/popover/cards";
import { View } from "react-native";
import { ModuleCard } from "@/cards/module-card";
import { NetworkAddresses } from "@/cards/network-addresses";
import type { NetworkCardProps } from "@/cards/types";
import { Text } from "@/ui/text";
import { MirrorBars, MirrorBarsPlot } from "@/widgets/mirror-bars";

const MIRROR_HEIGHT = 44;

/** Render the Network readings and chart at the selected density. */
export function NetworkCard({
  network,
  bars,
  addresses,
  rate,
  ...chrome
}: NetworkCardProps) {
  const card = networkCard(network, {
    ...(rate !== undefined && { rate }),
    chartLabel: bars?.ariaLabel,
  });
  // Keep each rate together when Dynamic Type wraps the headline.
  const headline = card.headline
    .replaceAll(" ", "\u00a0")
    .replace("\u00a0·\u00a0", " · ");
  return (
    <ModuleCard
      {...chrome}
      card="network"
      content={card}
      accent="net"
      headline={headline}
      spokenHeadline={card.spokenHeadline}
      compactDetails={bars?.ariaLabel}
    >
      {chrome.compact ? (
        bars && <MirrorBarsPlot {...bars} upHeight={6} downHeight={8} />
      ) : (
        <>
          <Text variant="caption">{card.subtitle}</Text>
          <NetworkAddresses addresses={addresses} />
          {bars ? (
            <MirrorBars
              {...bars}
              upHeight={MIRROR_HEIGHT}
              downHeight={MIRROR_HEIGHT}
            />
          ) : (
            <View className="flex-row flex-wrap justify-between gap-x-2">
              {card.items.map(({ label }) => (
                <Text key={label} variant="axis">
                  {label}
                </Text>
              ))}
            </View>
          )}
        </>
      )}
    </ModuleCard>
  );
}
