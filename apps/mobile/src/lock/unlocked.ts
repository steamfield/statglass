/** Exposes the lock gate to consumers that must discard covered content. */
import { createContext, useContext } from "react";

export const Unlocked = createContext(true);

/** Whether the navigation stack is currently visible through the app lock. */
export function useUnlocked() {
  return useContext(Unlocked);
}
