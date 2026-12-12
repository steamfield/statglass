/**
 * The expanded Network card's address line, as the Mac popover shows it (D-164):
 * one line, the local address then the public one.
 */
import type { CardAddresses } from "@/cards/types";
import { Text } from "@/ui/text";

const PUBLIC_LABEL = "Public IP";
const UNAVAILABLE = "Addresses unavailable";
const PUBLIC_PENDING = "…";
const PUBLIC_UNAVAILABLE = "public unavailable";
// The public row's values for a lookup still running and a failed one, as
// `useHostAddresses` words them for the Network page's address list.
const ROW_LOOKING_UP = "Looking up…";
const ROW_UNAVAILABLE = "Unavailable";

/** The local address the popover shows: the first IPv4, else the first IPv6. */
function lanAddress(rows: CardAddresses["rows"]): string | null {
  const ipv4 = rows.find(({ label }) => label === "IPv4");
  const ipv6 = rows.find(({ label }) => label === "IPv6");
  return ipv4?.value ?? ipv6?.value ?? null;
}

/** The public half: the address, "…" while it is looked up, or "public unavailable". */
function publicAddress(rows: CardAddresses["rows"]): string {
  const value = rows.find(({ label }) => label === PUBLIC_LABEL)?.value;
  if (value === ROW_LOOKING_UP) return PUBLIC_PENDING;
  if (value === undefined || value === ROW_UNAVAILABLE)
    return PUBLIC_UNAVAILABLE;
  return value;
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
  const lan = lanAddress(addresses.rows);
  if (lan === null) return null;
  return `${lan} · ${publicAddress(addresses.rows)}`;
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
