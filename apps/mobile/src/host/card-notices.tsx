/** The notices a live card shows under its plot: read failure and failed history. */
import type { HostId } from "@core/generated/types";
import { readFailureMs, readFailureText } from "@core/read-failure";
import type { ReactNode } from "react";
import type { CardHistoryQuery } from "@/data/card-window";
import { type PhoneLive, useHostLive } from "@/data/live";
import { HistoryNotice } from "@/module/history-notice";

/**
 * The first of `keys` whose collector stopped, as its last good time (`null`
 * when never measured). `readFailureMs` says nothing for a stale or paused
 * host, so a lost connection shows its connection state instead.
 */
function selectReadFailure(keys: readonly string[]) {
  return (state: PhoneLive) => {
    if (!state.receipt) return undefined;
    for (const key of keys) {
      const lastGoodMs = readFailureMs(state, key);
      if (lastGoodMs !== undefined) return lastGoodMs;
    }
    return undefined;
  };
}

/** The popover's "Sensor read failed" notice for a card's headline series. */
export function useReadNotice(host: HostId, ...keys: string[]) {
  return readFailureText(useHostLive(host, selectReadFailure(keys)));
}

/**
 * The compact history notice with retry for a card whose first history read
 * failed, or nothing when the card has a reply to draw.
 */
export function historyNoticeFor(
  failure: CardHistoryQuery | null | undefined
): ReactNode {
  if (!failure) return undefined;
  return (
    <HistoryNotice
      query={failure}
      hostName={undefined}
      hasSamples
      showLoading={false}
    />
  );
}
