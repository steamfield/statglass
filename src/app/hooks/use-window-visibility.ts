import type { Transport } from "@core/transport";
import { useEffect, useState } from "react";
export function useWindowVisibility(transport: Transport): boolean {
  const [windowVisible, setWindowVisible] = useState(false);

  useEffect(() => {
    let active = true;
    let eventSeen = false;
    const unsubscribe = transport.onWindowVisibility((visible) => {
      eventSeen = true;
      if (active) {
        setWindowVisible(visible);
      }
    });
    transport.windowVisible().then(
      (visible) => {
        if (active && !eventSeen) {
          setWindowVisible(visible);
        }
      },
      (err: unknown) => {
        console.error("[dashboard] windowVisible failed", err);
      }
    );
    return () => {
      active = false;
      unsubscribe();
    };
  }, [transport]);

  return windowVisible;
}
