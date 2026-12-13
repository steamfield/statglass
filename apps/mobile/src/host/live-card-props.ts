/** Props and live selectors shared by the host page's live card wirings. */
import type { HostId } from "@core/generated/types";
import type { ViewProps } from "react-native";
import { shallow } from "zustand/shallow";
import type { CardChrome } from "@/cards/types";
import { type PhoneLive, subscribing, useHostLive } from "@/data/live";

/** What every live card takes: the shared card chrome and the host it reads. */
export type LiveProps = CardChrome &
  Pick<ViewProps, "accessibilityActions" | "onAccessibilityAction"> & {
    host: HostId;
  };

/**
 * A subscribe is on its way but no layout has arrived, so nothing says yet
 * which series the host reports. A failed subscribe isn't awaiting anything.
 */
export const selectAwaiting = (state: PhoneLive) =>
  state.layoutNo === null && subscribing(state);

/** Keep the card layout while clearing current figures on a broken connection. */
export function useCardReading<T>(
  host: HostId,
  stale: boolean,
  select: (state: PhoneLive) => T
): T {
  return useHostLive(
    host,
    (state) =>
      select(
        stale || !state.receipt ? { ...state, held: {}, status: null } : state
      ),
    shallow
  );
}
