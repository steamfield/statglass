/** Supplies move actions to the single accessible button inside a host row. */
import { createContext } from "react";
import type { AccessibilityProps } from "react-native";

export const HostDrag = createContext<AccessibilityProps>({});
