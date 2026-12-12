/** The expanded Network card's address lines. */
import type { CardAddresses } from "@/cards/types";
import { Text } from "@/ui/text";

const PUBLIC_LABEL = "Public IP";
const UNAVAILABLE = "Addresses unavailable";

/**
 * The lines to show, as the popover does: nothing until a local address is
 * known, then each local address and the public one. A failed read says so
 * once; an unsupported host or a missing address leaves no line.
 */
export function addressLines(addresses: CardAddresses | undefined): string[] {
  if (!addresses) return [];
  if (addresses.error !== null) return [UNAVAILABLE];
  const local = addresses.rows.filter(({ label }) => label !== PUBLIC_LABEL);
  if (local.length === 0) return [];
  return addresses.rows.map(({ label, value }) => `${label} ${value}`);
}

/** Render the address lines under the Network card's subtitle. */
export function NetworkAddresses({
  addresses,
}: {
  addresses: CardAddresses | undefined;
}) {
  return addressLines(addresses).map((line) => (
    <Text key={line} variant="caption" selectable>
      {line}
    </Text>
  ));
}
