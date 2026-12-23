/** Supply local and remote host cards with their readings and dashboard history. */
import { commandErrorText } from "@core/command-error";
import type { HostRecord } from "@core/generated/types";
import { hostKeys } from "@core/query-keys";
import { unwrap } from "@core/transport";
import { useQuery } from "@tanstack/react-query";
import { memo, useCallback, useMemo, useState } from "react";
import { useNavigate } from "react-router";
import { QueryNotice } from "~/components/query-notice";
import { useHostRecentHistory } from "~/hooks/use-host-recent-history";
import { useRemoteHosts } from "~/hooks/use-remote-hosts";
import { useUnits } from "~/hooks/use-units";
import { HostClockContext } from "~/lib/host-clock";
import { useHostSelection } from "~/lib/host-selection";
import { useTransport } from "~/lib/transport-context";
import { HostStoreProvider, useHostId } from "~/stores/host-store";
import type { Corner } from "~/widgets/lib/accent";
import { version } from "../../../../../../package.json";
import {
  briefDropEndsMs,
  useBriefDrop,
} from "../../_components/use-brief-drop";
import {
  localHostCardModel,
  remoteHostCardModel,
} from "../_lib/host-card-model";
import { HostCard } from "./host-card";
import { HostSettingsDialog } from "./host-settings-dialog";

/** Show a saved host's connection state and mirrored history. */
export const RemoteHostCard = memo(function RemoteHostCard({
  id,
  origin,
}: {
  id: string;
  origin: Corner;
}) {
  const remote = useRemoteHosts((hosts) =>
    hosts.find((host) => host.config.id === id)
  ).data;
  const selection = useHostSelection();
  const navigate = useNavigate();
  const units = useUnits();
  const [editing, setEditing] = useState(false);
  const { history, query, window } = useHostRecentHistory(
    id,
    remote?.status.clock_offset_ms ?? 0,
    remote?.os === "linux"
  );
  const briefDrop = useBriefDrop(remote ? briefDropEndsMs(remote) : null);
  const host = selection?.hosts.find((host) => host.id === id);
  const select = useCallback(() => selection?.select(id), [selection, id]);
  const show = useCallback(() => {
    select();
    void navigate("/dashboard/overview");
  }, [select, navigate]);
  const openSettings = useCallback(() => setEditing(true), []);
  if (!remote || !window) return null;
  const model = remoteHostCardModel(
    remote,
    units,
    host,
    selection?.hosts,
    briefDrop
  );
  return (
    <>
      <div className="flex h-full flex-col gap-2">
        <HostCard
          model={model}
          remote={remote}
          history={history}
          loading={query.isPending}
          window={window}
          origin={origin}
          onShow={show}
          onSelect={select}
          onSettings={openSettings}
        />
        <QueryNotice
          query={query}
          loading={<span className="sr-only">Loading recent history…</span>}
          error={(error) =>
            commandErrorText(
              error,
              `Couldn't load recent history for ${model.name}.`
            )
          }
        />
      </div>
      {editing && (
        <HostSettingsDialog remote={remote} close={() => setEditing(false)} />
      )}
    </>
  );
});

function LocalCardData({
  host,
  origin,
  target,
}: {
  host: HostRecord;
  origin: Corner;
  target: string | null;
}) {
  const transport = useTransport();
  const selection = useHostSelection();
  const navigate = useNavigate();
  const units = useUnits();
  const vitals = useQuery({
    queryKey: hostKeys.vitals(host.id),
    queryFn: () => unwrap(transport.hostVitals(host.id)),
    refetchInterval: 5000,
  });
  const rr = useQuery({
    queryKey: hostKeys.localRr(host.id),
    queryFn: () => transport.localRrJob(),
    refetchInterval: 60_000,
    staleTime: 60_000,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const { history, query, window } = useHostRecentHistory(host.id);
  const select = useCallback(
    () => selection?.select(host.id),
    [selection, host.id]
  );
  const show = useCallback(() => {
    select();
    void navigate("/dashboard/overview");
  }, [select, navigate]);
  const model = useMemo(
    () =>
      localHostCardModel(
        host,
        vitals.data ?? null,
        version,
        target,
        units,
        rr.data ?? null,
        selection?.hosts
      ),
    [host, vitals.data, target, rr.data, selection?.hosts, units]
  );
  if (!window) return null;
  return (
    <div className="flex h-full flex-col gap-2">
      <HostCard
        model={model}
        history={history}
        loading={query.isPending}
        window={window}
        origin={origin}
        local
        onSelect={select}
        onShow={show}
      />
      <QueryNotice
        query={rr}
        loading="Reading local rr job…"
        error={(error) =>
          commandErrorText(error, "Couldn't read the local rr job.")
        }
      />
      <QueryNotice
        query={vitals}
        loading="Loading vitals…"
        error={(error) =>
          commandErrorText(error, "Couldn't load vitals for This Mac.")
        }
      />
      <QueryNotice
        query={query}
        loading={<span className="sr-only">Loading recent history…</span>}
        error={(error) =>
          commandErrorText(error, "Couldn't load recent history for This Mac.")
        }
      />
    </div>
  );
}

const localNow = () => Date.now();
const LOCAL_SERIES = [
  { metric: "cpu.total", labels: [] },
  { metric: "mem.used", labels: [] },
];
type LocalCardProps = Parameters<typeof LocalCardData>[0];

/** Only This Mac may need a card-owned stream when a remote host is selected. */
export const LocalHostCard = memo(function LocalHostCard(
  props: LocalCardProps
) {
  const current = useHostId();
  if (current === props.host.id) return <LocalCardData {...props} />;
  return (
    <HostClockContext.Provider value={localNow}>
      <HostStoreProvider
        hostId={props.host.id}
        series={LOCAL_SERIES}
        backfillMs={0}
      >
        <LocalCardData {...props} />
      </HostStoreProvider>
    </HostClockContext.Provider>
  );
});
