/** Who records a module page's host, so its gap captions name the right program. */
import type { HostId } from "@core/generated/types";
import { createContext, type ReactNode } from "react";
import { useHosts } from "@/data/hosts-list";

/** True when the headless agent records the host (Linux) instead of the app. */
export const RecordedByAgent = createContext(false);

/**
 * Tells the charts below which program records `host`.
 * @throws Outside the transport provider, or before a transport is chosen.
 */
export function RecorderProvider({
  host,
  children,
}: {
  host: HostId;
  children: ReactNode;
}) {
  const os = useHosts().data?.find(({ id }) => id === host)?.info.os;
  return (
    <RecordedByAgent.Provider value={os === "linux"}>
      {children}
    </RecordedByAgent.Provider>
  );
}
