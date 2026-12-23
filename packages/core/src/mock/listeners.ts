import type { ListenerRow } from "@core/generated/types";
import type { Transport } from "@core/transport/contracts";
import { MOCK_HOST_ID, PROCESSES } from "./fixtures";
import { PORTS } from "./ports";
import { invalid, ok } from "./protocol";

type Methods = Pick<
  Transport,
  "readListeners" | "releaseListeners" | "listenerAction"
>;

export function mockListeners(
  now: () => number,
  appstore: boolean,
  docker: Transport["dockerSnapshot"]
): Methods {
  let snapshot = 0;
  let rows: ListenerRow[] = [];
  const changed = invalid(
    "This listener changed. Refresh Ports and try again."
  );
  return {
    readListeners: async (host, port) => {
      if (
        host !== MOCK_HOST_ID ||
        appstore ||
        (port !== null && (!Number.isInteger(port) || port < 1 || port > 65535))
      )
        return invalid("Ports unavailable");
      const id = ++snapshot;
      const inventory = await docker();
      if (id !== snapshot) return changed;
      const db =
        inventory.status === "ok" && inventory.data.status === "connected"
          ? inventory.data.containers.find((c) =>
              c.image.startsWith("postgres:")
            )
          : null;
      rows = fixture(port, db);
      return ok({
        snapshot,
        observed_ms: now(),
        truncated: false,
        unreadable: 0,
        rows,
      });
    },
    releaseListeners: async (host, id) => {
      if (host === MOCK_HOST_ID && snapshot === id) rows = [];
      return ok(null);
    },
    listenerAction: async (host, id, index, action) => {
      const row = rows[index];
      if (host !== MOCK_HOST_ID || snapshot !== id || !row) return changed;
      if (action === "container") return row.publication ? ok("") : changed;
      if (!row.actionable) return changed;
      return ok(`${row.binding === "::1" ? "[::1]" : row.binding}:${row.port}`);
    },
  };
}

function fixture(
  port: number | null,
  db: import("@core/generated/types").DockerContainer | null | undefined
) {
  return PROCESSES.flatMap(({ pid, start_time_us, name }) =>
    (PORTS.get(pid) ?? [])
      .filter((p) => port === null || port === p)
      .map((p) => {
        const checkout =
          pid === 5531 ? "/Users/riley/Projects/statglass" : null;
        return {
          pid,
          start_time_us,
          process: name,
          port: p,
          binding: fixtureBinding(p, pid),
          actionable: pid === 5531,
          directory: checkout,
          checkout,
          branch: checkout ? "main" : null,
          publication:
            p === 5432 && db
              ? {
                  engine: db.engine_id,
                  id: db.id,
                  name: db.name,
                  private_port: 5432,
                }
              : null,
        };
      })
  ).sort((a, b) => a.port - b.port);
}
function fixtureBinding(port: number, pid: number) {
  return port === 5173 ? "::1" : pid === 5531 ? "127.0.0.1" : "0.0.0.0";
}
