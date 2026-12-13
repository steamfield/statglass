/** Supplies move actions to the single accessible button inside a host row. */
import { createContext } from "react";
import type { PressableProps } from "react-native";

export const HostDrag = createContext<
  Pick<
    PressableProps,
    | "accessibilityActions"
    | "onAccessibilityAction"
    | "onLongPress"
    | "delayLongPress"
  >
>({});
