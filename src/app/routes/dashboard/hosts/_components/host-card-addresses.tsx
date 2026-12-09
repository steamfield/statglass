import type { HostId } from "@core/generated/types";
import { CopyValue } from "~/components/copy-value";
import { useAddressesFor } from "~/hooks/use-addresses";

/**
 * The host's LAN and Tailscale addresses as rows of the card's detail list,
 * each copying on click. LAN comes from the host's own address read (the
 * Network page's cadence, never 1 Hz); Tailscale is the address saved in the
 * host's config. A host that can't report addresses shows no LAN row, not an
 * error.
 */
export function HostCardAddresses({
  hostId,
  tailscale,
  shown,
}: {
  hostId: HostId;
  tailscale: string | null;
  shown: boolean;
}) {
  const { lan } = useAddressesFor(hostId, null, shown);
  const tailscaleShown = shown ? tailscale : null;
  return (
    <>
      {lan !== null && (
        <AddressRow term="LAN" value={lan} label="LAN address" />
      )}
      {tailscaleShown && (
        <AddressRow
          term="Tailscale"
          value={tailscaleShown}
          label="Tailscale address"
        />
      )}
    </>
  );
}

function AddressRow({
  term,
  value,
  label,
}: {
  term: string;
  value: string;
  label: string;
}) {
  return (
    <>
      <dt className="text-muted-foreground">{term}</dt>
      <dd className="min-w-0 truncate">
        <CopyValue value={value} label={label} />
      </dd>
    </>
  );
}
