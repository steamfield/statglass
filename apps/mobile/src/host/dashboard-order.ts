/** Project the phone's saved order and visibility onto one machine's capabilities. */
import type { HostLive } from "@core/live-state";
import { moduleState } from "@core/module-state";
import {
  type PopoverCard,
  type PopoverSlot,
  popoverSlots,
} from "@core/popover/card-order";
import { isHistoryModule, MODULE_TITLES } from "@/data/history";
import { DEFAULT_PHONE_SETTINGS } from "@/data/phone-settings";

/** All phone modules, in the order restored by the editor. */
export const cardIds = Object.keys(
  DEFAULT_PHONE_SETTINGS.compact
) as PopoverCard[];

/** Capability states before local visibility choices, for the editor. */
export const cardModuleStates = (capabilities: HostLive["capabilities"]) => ({
  cpu: moduleState(capabilities, null, "cpu"),
  memory: moduleState(capabilities, null, "memory"),
  gpu: moduleState(capabilities, null, "gpu"),
  power: moduleState(capabilities, null, "power"),
  network: moduleState(capabilities, null, "network"),
  battery: moduleState(capabilities, null, "battery"),
  disk: moduleState(capabilities, null, "disk"),
});

/** Stable ID across transitions into and out of an unavailable state. */
export const slotId = (slot: PopoverSlot) =>
  slot.kind === "card" ? slot.card : slot.module;

/** Spoken name of a moved module. */
export function slotLabel(slot: PopoverSlot) {
  const id = slotId(slot);
  return isHistoryModule(id) ? MODULE_TITLES[id] : "Disk";
}

/** Merge Battery into Power only if the user wants both visible. */
export function dashboardSlots(
  states: ReturnType<typeof cardModuleStates>,
  hidden: PopoverCard[],
  order: PopoverCard[] | null
) {
  const visible = { ...states };
  for (const card of hidden) visible[card] = "disabled";
  const slots = popoverSlots(visible);
  const rank = new Map<string, number>(
    [...new Set([...(order ?? []), ...cardIds])].map((key, index) => [
      key,
      index,
    ])
  );
  return slots.sort(
    (a, b) =>
      (rank.get(slotId(a)) ?? rank.size) - (rank.get(slotId(b)) ?? rank.size)
  );
}

/** Keep absent, embedded and hidden positions in the order for other hosts. */
export function refillSlots(order: PopoverCard[] | null, ids: string[]) {
  const visible = ids.filter(isHistoryModule);
  const moved = new Set(visible);
  const reordered = visible.values();
  return [...new Set([...(order ?? []), ...cardIds])].map((card) =>
    moved.has(card) ? (reordered.next().value ?? card) : card
  );
}
