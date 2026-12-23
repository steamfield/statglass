/** The connection line and card above a remote host's page, by connection state. */
import type { RemoteHostRecord } from "@core/generated/types";
import { mockHostVitals } from "@core/mock/remote-updates";
import { createMockTransport } from "@core/mock-transport";
import { act, cleanup, screen } from "@testing-library/react";
import { renderWithProviders } from "@tests/test-utils";
import { useEffect, useState } from "react";
import { HostConnectionNotice } from "./host-connection-notice";

const NOW = 1_795_000_000_000;

type Status = RemoteHostRecord["status"];

function buildBox(status: Partial<Status>): RemoteHostRecord {
  return {
    config: {
      id: "box",
      name: "Build box",
      lan: "box.local",
      tailscale: null,
      enabled: true,
      mirror_budget_mb: 100,
    },
    os: "linux",
    status: {
      state: "connected",
      route: "lan",
      last_seen_ms: NOW,
      synced_through_ms: NOW,
      error: null,
      failure_kind: null,
      route_failures: [],
      next_attempt_ms: null,
      attempt: 0,
      dialing: false,
      waiting_for_network: false,
      sync: "current",
      sync_percent: null,
      clock_offset_ms: 0,
      agent_version: "1.0.0",
      agent_update: { kind: "up_to_date", installed: "1.0.0" },
      identity_changed: null,
      rr: null,
      vitals: mockHostVitals(true),
      update: null,
      last_update_failure: null,
      ...status,
    },
  };
}

const dropped = (status: Partial<Status> = {}) =>
  buildBox({ state: "connecting", route: null, sync: "idle", ...status });

/** Mounts the notice and returns a way to give it the host's next status. */
function showNotice(first: RemoteHostRecord) {
  let show: (remote: RemoteHostRecord) => void = () => {};
  function Host() {
    const [remote, setRemote] = useState(first);
    useEffect(() => {
      show = setRemote;
    }, []);
    return <HostConnectionNotice remote={remote} />;
  }
  const transport = createMockTransport({ autoTick: false, historyRows: 1 });
  onTestFinished(() => transport.dispose());
  const { container } = renderWithProviders(<Host />, { transport });
  return {
    container,
    update: (remote: RemoteHostRecord) => act(() => show(remote)),
  };
}

const card = () => screen.queryByRole("region", { name: "Host connection" });
const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("shows the sync percent, updates it in place and drops it once synced", () => {
  const syncing = (sync_percent: number | null) =>
    buildBox({ sync: "catching_up", sync_percent });
  const { update } = showNotice(syncing(null));
  const line = screen.getByRole("status");
  expect(line).toHaveTextContent(/^Build box · LAN · syncing history$/);
  update(syncing(40));
  expect(line).toHaveTextContent(/^Build box · LAN · syncing history 40%$/);
  update(syncing(41));
  expect(line).toHaveTextContent(/^Build box · LAN · syncing history 41%$/);
  update(buildBox({}));
  expect(line).toHaveTextContent(/^Build box · LAN · connected$/);
  expect(line).toBeInTheDocument();
});

it("counts the age of the last reading through a short drop, then goes back", async () => {
  const { container, update } = showNotice(buildBox({}));
  update(dropped());
  await advance(5_000);
  expect(container).toHaveTextContent(
    /^Build box · Reconnecting · last reading 5 s ago$/
  );
  expect(card()).toBeNull();
  update(buildBox({ last_seen_ms: NOW + 5_000 }));
  expect(container).toHaveTextContent(/^Build box · LAN · connected$/);
});

it("shows the card once the last reading is 30 seconds old", async () => {
  const { container } = showNotice(dropped());
  await advance(29_999);
  expect(card()).toBeNull();
  expect(container).toHaveTextContent("Reconnecting");
  await advance(1);
  expect(card()).toHaveTextContent("Connecting to Build box…");
  expect(container).not.toHaveTextContent("last reading");
});

it.each<[string, Partial<Status>]>([
  ["a failed host key check", { failure_kind: "host_key" }],
  ["a timeout", { failure_kind: "timeout" }],
  ["another machine answering", { identity_changed: "other-box" }],
  ["a host never read before", { last_seen_ms: null }],
])("goes straight to the card for %s", (_, status) => {
  showNotice(dropped(status));
  expect(card()).toBeVisible();
  expect(screen.queryByText(/Reconnecting ·|last reading/)).toBeNull();
});

it("keeps the line for a closed connection with no known cause", () => {
  const { container } = showNotice(
    dropped({ failure_kind: "unreachable", error: "remote stream closed" })
  );
  expect(card()).toBeNull();
  expect(container).toHaveTextContent("last reading 0 s ago");
});

it("re-renders only the age each second", async () => {
  // The notice reads `config` on every render; the age only gets a number.
  let configReads = 0;
  const { config, ...rest } = dropped();
  const counted: RemoteHostRecord = {
    ...rest,
    get config() {
      configReads++;
      return config;
    },
  };
  const { container } = showNotice(counted);
  const before = configReads;
  expect(before).toBeGreaterThan(0);
  await advance(3_000);
  expect(container).toHaveTextContent("last reading 3 s ago");
  expect(configReads).toBe(before);
});
