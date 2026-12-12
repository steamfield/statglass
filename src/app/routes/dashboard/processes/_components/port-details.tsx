import type { ListenerAction, ListenerRow } from "@core/generated/types";
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { Button } from "~/components/ui/button";
import { useCopyToClipboard } from "~/hooks/use-copy-to-clipboard";
import { useTransport } from "~/lib/transport-context";
import { useHostId } from "~/stores/host-store";
import { containerPath } from "../../containers/_lib/presentation";

export type Owner = Pick<ListenerRow, "pid" | "start_time_us">;

export function PortDetails({
  row,
  index,
  snapshot,
  onShow,
}: {
  row: ListenerRow;
  index: number;
  snapshot: number;
  onShow: (owner: Owner) => void;
}) {
  const transport = useTransport();
  const host = useHostId();
  const navigate = useNavigate();
  const { copy, status } = useCopyToClipboard("ports");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const active = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  async function perform(action: ListenerAction) {
    setBusy(true);
    try {
      const result = await transport.listenerAction(
        host,
        snapshot,
        index,
        action
      );
      if (!active.current) return;
      if (result.status === "error") {
        setError(
          "message" in result.error
            ? result.error.message
            : "Listener unavailable. Refresh Ports."
        );
        return;
      }
      if (action === "copy") await copy(result.data);
      if (action === "container" && row.publication)
        void navigate(
          containerPath(row.publication.engine, row.publication.id)
        );
    } catch (cause) {
      console.error("[ports] action failed", cause);
      setError("Couldn’t verify the listener. Refresh Ports.");
    } finally {
      setBusy(false);
    }
  }
  const actionButton = (name: string, action: ListenerAction) => (
    <Button
      size="sm"
      variant="outline"
      disabled={busy || !!error}
      onClick={() => void perform(action)}
    >
      {name}
    </Button>
  );
  return (
    <div className="flex flex-col gap-2 py-1 pl-5">
      {(!row.checkout || row.checkout !== row.directory) && (
        <div className="break-all text-fg-subtle">
          Directory · <bdi>{row.directory ?? "Unavailable"}</bdi>
        </div>
      )}
      {row.checkout && (
        <div className="break-all text-fg-subtle">
          Checkout · <bdi>{row.checkout}</bdi> ·{" "}
          <bdi>{row.branch ?? "Branch unknown"}</bdi>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="outline"
          size="sm"
          onClick={() =>
            onShow({ pid: row.pid, start_time_us: row.start_time_us })
          }
        >
          Show in All processes
        </Button>
        {row.publication && actionButton("View container", "container")}
        {row.actionable && (
          <>
            {actionButton("Copy address", "copy")}
            {actionButton("Open as HTTP", "http")}
            {actionButton("Open as HTTPS", "https")}
          </>
        )}
        <span role="status" className="text-muted-foreground">
          {error ||
            { idle: "", copied: "Copied", failed: "Couldn’t copy" }[status]}
        </span>
      </div>
    </div>
  );
}
