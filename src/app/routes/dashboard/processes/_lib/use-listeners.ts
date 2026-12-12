import type { ListenerSnapshot } from "@core/generated/types";
import { useEffect, useState } from "react";
import { useWindowVisibility } from "~/hooks/use-window-visibility";
import { useTransport } from "~/lib/transport-context";
import { useHostId } from "~/stores/host-store";

/** A snapshot lives only as long as this visible view. No timer or query cache. */
export function useListeners(port: number | null) {
  const transport = useTransport();
  const host = useHostId();
  const visible = useWindowVisibility(transport);
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<ListenerSnapshot | "failed" | null>(
    null
  );
  useEffect(() => {
    setResult(null);
    if (!visible) return;
    let current = true;
    let snapshot: number | undefined;
    function release(id: number) {
      void transport
        .releaseListeners(host, id)
        .then((r) => {
          if (r.status === "error")
            console.warn("[ports] release failed", r.error);
        })
        .catch((cause: unknown) =>
          console.error("[ports] release failed", cause)
        );
    }
    void transport
      .readListeners(host, port)
      .then((r) => {
        if (r.status === "error") {
          if (current) setResult("failed");
          return;
        }
        if (!current) {
          release(r.data.snapshot);
          return;
        }
        snapshot = r.data.snapshot;
        setResult(r.data);
      })
      .catch((cause: unknown) => {
        console.error("[ports] read failed", { revision, cause });
        if (current) setResult("failed");
      });
    return () => {
      current = false;
      if (snapshot !== undefined) release(snapshot);
    };
  }, [visible, transport, host, port, revision]);
  return { result, refresh: () => setRevision((n) => n + 1) };
}
