/**
 * Overview-only selectors over a host's live state. Each returns a primitive
 * or a flat record of primitives, so `useShallow` keeps a frame that did not
 * move them from re-rendering the card.
 */
import type { HostLive } from "@core/live-state";
import { keyByLabel, parseLabels } from "@core/series-key";
import { held, keysOf } from "~/stores/live-selectors";

/** A series key with one of its labels, as `labelled` reads it. */
type LabelledKey = readonly [key: string, label: string];

/**
 * Pairs each key of a metric with its `name` label, leaving out keys without
 * it. The pairs are kept per key list, which a layout builds once, so a
 * selector that runs on every frame parses the labels once per layout.
 */
function labelled(
  name: string
): (keys: readonly string[]) => readonly LabelledKey[] {
  const byKeyList = new WeakMap<readonly string[], readonly LabelledKey[]>();
  return (keys) => {
    const known = byKeyList.get(keys);
    if (known) return known;
    const pairs = keys.flatMap((key): LabelledKey[] => {
      const label = parseLabels(key)[name];
      return label === undefined ? [] : [[key, label]];
    });
    byKeyList.set(keys, pairs);
    return pairs;
  };
}

const byIface = labelled("iface");
const byName = labelled("name");

/** `{ "rx|en0": 38.4e6, "tx|en0": 1.2e6, … }` for every interface. */
export function ifaceRates(s: HostLive): Record<string, number | null> {
  const out: Record<string, number | null> = {};
  for (const metric of ["net.rx", "net.tx"] as const) {
    for (const [key, iface] of byIface(keysOf(s, metric))) {
      out[`${metric.slice(4)}|${iface}`] = held(s, key);
    }
  }
  return out;
}

const linkRateKey = keyByLabel("net.link_rate", "iface");

/** `net.link_rate` of `iface`, bits/s. */
export function linkRate(s: HostLive, iface: string | null): number | null {
  if (iface === null) return null;
  return held(s, linkRateKey(iface));
}

/** `{ "NAND Flash Temperature": 40, … }`: every `thermal.sensor{name}`. */
export function thermalSensors(s: HostLive): Record<string, number | null> {
  const out: Record<string, number | null> = {};
  for (const [key, name] of byName(keysOf(s, "thermal.sensor"))) {
    out[name] = held(s, key);
  }
  return out;
}
