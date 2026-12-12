/**
 * The expanded Network card's address line, as the Mac popover shows it (D-164):
 * one line, the local address then the public one.
 */
import type { CardAddresses } from "@/cards/types";
import { Text } from "@/ui/text";

const UNAVAILABLE = "Addresses unavailable";
const PUBLIC_PENDING = "…";
const PUBLIC_UNAVAILABLE = "public unavailable";

/** The public half: the address, "…" while it is looked up, or "public unavailable". */
function publicAddress({ state, ip }: CardAddresses["publicIp"]): string {
  if (state === "pending") return PUBLIC_PENDING;
  return state === "ready" && ip !== undefined ? ip : PUBLIC_UNAVAILABLE;
}

/**
 * The line to show, as the popover does: "Addresses unavailable" when the read
 * failed, nothing until a local address is known, then `<lan> · <public>`. An
 * unsupported host leaves no line.
 */
export function addressLine(
  addresses: CardAddresses | undefined
): string | null {
  if (!addresses) return null;
  if (addresses.error !== null) return UNAVAILABLE;
  if (addresses.lan === null) return null;
  return `${addresses.lan} · ${publicAddress(addresses.publicIp)}`;
}

/** Render the address line under the Network card's subtitle. */
export function NetworkAddresses({
  addresses,
}: {
  addresses: CardAddresses | undefined;
}) {
  const line = addressLine(addresses);
  if (line === null) return null;
  return (
    <Text variant="caption" selectable>
      {line}
    </Text>
  );
}
