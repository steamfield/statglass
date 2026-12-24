/**
 * The Timeline's Docker lane: container CPU and memory history for the shown
 * range, with container events marked on both charts.
 */
import { errorTone } from "@core/command-error";
import { InlineMessage } from "~/components/inline-message";
import { useIsLocalHost } from "~/hooks/use-is-local-host";
import { useSettings } from "~/stores/settings-store";
import {
  useDocker,
  useDockerEvents,
  useDockerHistory,
} from "../_hooks/use-docker";
import { dockerErrorMessage } from "../_lib/presentation";
import { ContainerHistory } from "./container-history";

function LiveTimelineLane({ from, to }: { from: number; to: number }) {
  const { snapshot } = useDocker();
  const engine = snapshot?.engine?.id ?? "";
  const history = useDockerHistory(
    engine,
    null,
    from,
    to,
    snapshot?.generation
  );
  const events = useDockerEvents(engine, null, from, to, snapshot?.generation);
  if (!engine) return null;
  return (
    <section aria-label="Docker timeline" className="flex flex-col gap-2">
      <ContainerHistory
        aggregate
        title="Container workload · CPU"
        metric="cpu_pct"
        page={history.data}
        from={from}
        to={to}
        events={events.data?.events}
      />
      <ContainerHistory
        aggregate
        title="Container workload · Working-set memory"
        metric="working_set_bytes"
        page={history.data}
        from={from}
        to={to}
        events={events.data?.events}
      />
      {events.error && (
        <InlineMessage tone={errorTone(events.error)}>
          Container events unavailable: {dockerErrorMessage(events.error)}
        </InlineMessage>
      )}
      {!!events.data?.coverage.length && (
        <p className="text-label text-muted-foreground">
          Container event history is incomplete in parts of this range.
        </p>
      )}
      {history.error && (
        <InlineMessage tone={errorTone(history.error)}>
          Container history unavailable: {dockerErrorMessage(history.error)}
        </InlineMessage>
      )}
    </section>
  );
}

/** The Docker lane, or nothing on a remote host or with monitoring off. */
export function DockerTimelineLane(props: { from: number; to: number }) {
  const local = useIsLocalHost();
  const enabled = useSettings((settings) => settings.docker?.enabled);
  return local && enabled ? <LiveTimelineLane {...props} /> : null;
}
