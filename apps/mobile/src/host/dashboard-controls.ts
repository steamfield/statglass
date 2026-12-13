/** Coordinates the active dashboard with its native header and pager. */
import { createContext } from "react";

export const DashboardControls = createContext({
  active: true,
  setDragging(_dragging: boolean) {},
  editing: false,
  setEditing(_editing: boolean) {},
  showSwitchHint: false,
});
