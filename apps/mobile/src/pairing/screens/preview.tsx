/** Shows the host and pairing code until the user confirms or cancels. */
import type { PairingPreview } from "@core/generated/types";
import { useEffect, useState } from "react";
import { View } from "react-native";
import { Button } from "@/ui/button";
import { Card } from "@/ui/card";
import { Icon, type IconName } from "@/ui/icons";
import { Text } from "@/ui/text";
import { PairingStep } from "./pairing-step";

const GLYPHS = new Map<string, IconName>([["macos", "apple.logo"]]);
const SECOND_MS = 1000;

function useCountdown(expires: number, confirm: () => void) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    function tick() {
      const current = Date.now();
      setNow(current);
      const remaining = expires - current;
      if (remaining <= 0) return;
      // The last partial second ends at the deadline, independent of mount time.
      timer = setTimeout(tick, remaining % SECOND_MS || SECOND_MS);
    }
    tick();
    return () => clearTimeout(timer);
  }, [expires]);

  function confirmIfCurrent() {
    // A press can reach JS before the timer when the phone wakes.
    const current = Date.now();
    if (current < expires) confirm();
    else setNow(current);
  }

  const seconds = Math.max(0, Math.ceil((expires - now) / SECOND_MS));
  return { seconds, confirmIfCurrent };
}

/** Presents the pairing offer with Confirm available only while the code is valid. */
export function Preview({
  offer,
  confirm,
  cancel,
}: {
  offer: PairingPreview;
  confirm(): void;
  cancel(): void;
}) {
  const { seconds, confirmIfCurrent } = useCountdown(offer.expires_ms, confirm);
  return (
    <PairingStep
      title="Check the host"
      explanation="Confirm this is the host you want to add."
      actions={
        <>
          <Button
            label="Confirm"
            disabled={seconds === 0}
            onPress={confirmIfCurrent}
          />
          <Button label="Cancel" variant="secondary" onPress={cancel} />
        </>
      }
    >
      <OfferCard offer={offer} seconds={seconds} />
    </PairingStep>
  );
}

function OfferCard({
  offer,
  seconds,
}: {
  offer: PairingPreview;
  seconds: number;
}) {
  const platform = offer.os.toLowerCase().split(" ")[0] ?? "";
  const glyph = GLYPHS.get(platform) ?? "server.rack";
  return (
    <Card padding="lg" className="gap-2">
      <View className="flex-row items-center gap-2">
        <Icon name={glyph} size={20} />
        <Text variant="title" className="shrink">
          {offer.name}
        </Text>
      </View>
      <Text variant="label">{offer.os}</Text>
      <Text variant="body">User {offer.user}</Text>
      {offer.targets.map(({ route, host }) => (
        <Text key={`${route}:${host}`} variant="body">
          {route === "lan" ? "LAN" : "Tailscale"} · {host}
        </Text>
      ))}
      {offer.can_hand_over && (
        <Text variant="body">Can also add the hosts it monitors</Text>
      )}
      <Text variant="cardFigure">{offer.code}</Text>
      {seconds === 0 ? (
        <Text
          variant="label"
          accessibilityRole="alert"
          accessibilityLabel="The pairing code expired."
        >
          Code expired
        </Text>
      ) : (
        <Text variant="label">Expires in {seconds}s</Text>
      )}
    </Card>
  );
}
