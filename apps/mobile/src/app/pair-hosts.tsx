import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { useOptionalPhoneTransport } from "@/data/transport-context";
import { PairSelection } from "@/handover/pair-selection";
import { clearPairOffer, pairOffer } from "@/pairing/after-pair";
import { PairedDestination } from "@/pairing/paired-destination";
import { isNativeTransport } from "@/transport";
import { Button } from "@/ui/button";
import { ScreenScroll } from "@/ui/screen-scroll";
import { Text } from "@/ui/text";

export default function PairHosts() {
  const { host } = useLocalSearchParams<{ host?: string }>();
  const router = useRouter();
  const core = useOptionalPhoneTransport();
  const [offer] = useState(() => (core ? pairOffer(core, host) : undefined));
  const [finished, setFinished] = useState(false);
  useEffect(
    () => () => {
      if (core && offer) clearPairOffer(core, offer);
    },
    [core, offer]
  );
  function done() {
    if (offer && core && pairOffer(core, host) === offer) {
      setFinished(true);
      return;
    }
    router.replace("/(hosts)");
  }
  return (
    <ScreenScroll
      className="flex-1"
      contentContainerClassName="gap-4 px-6 pt-4 pb-safe-or-6"
    >
      {offer && isNativeTransport(core) && pairOffer(core, host) === offer ? (
        finished ? (
          <PairedDestination host={offer} />
        ) : (
          <PairSelection core={core} offer={offer} done={done} />
        )
      ) : (
        <>
          <Text variant="body">No host offer to review.</Text>
          <Button label="Go to Hosts" onPress={done} />
        </>
      )}
    </ScreenScroll>
  );
}
