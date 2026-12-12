/** Props and live selectors shared by the host page's live card wirings. */
import type { HostId } from "@core/generated/types";
import type { ViewProps } from "react-native";
import type { CardChrome } from "@/cards/types";
import { type PhoneLive, subscribing } from "@/data/live";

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
