/** Holds an optional handover only for the native session that paired. */
import type { HostId, PairedHost } from "@core/generated/types";
import type { useRouter } from "expo-router";

const offers = new WeakMap<object, PairedHost>();

/** Unavailable hosts also need an explanation before continuing. */
export function hasOffer(host: PairedHost) {
  return Boolean(host.offered?.length || host.unavailable?.length);
}

/** Read the offer matching this route and transport. */
export function pairOffer(session: object, host: HostId | undefined) {
  const offer = offers.get(session);
  return offer?.id === host ? offer : undefined;
}

/** Ignore late cleanup from a previous pairing on the same machine. */
export function clearPairOffer(session: object, offer: PairedHost) {
  if (offers.get(session) === offer) offers.delete(session);
}

/** Review shared machines before opening the newly paired machine. */
export function afterPair(
  router: Pick<ReturnType<typeof useRouter>, "replace">,
  result: PairedHost,
  session: object,
  open: (host: PairedHost) => void
) {
  offers.delete(session);
  if (!hasOffer(result)) {
    open(result);
    return;
  }
  offers.set(session, result);
  router.replace({ pathname: "/pair-hosts", params: { host: result.id } });
}
