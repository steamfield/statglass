import type {
  AgentUpdate,
  RemoteHostRecord,
  RemoteState,
  UpdatePhase,
} from "@core/generated/types";
import { hostRecord, scenarioFlags } from "@core/mock/fixtures";
import { mockHostVitals } from "@core/mock/remote-updates";
import {
  localHostCardModel,
  remoteHostCardModel,
  DEFAULT_READING_UNITS as units,
} from "./host-card-model";

function remoteFixture(): RemoteHostRecord {
  return {
    config: {
      id: "box",
      name: "Build box",
      enabled: true,
      lan: "box.local",
      tailscale: null,
      mirror_budget_mb: 500,
    },
    os: "linux",
    status: {
      state: "connected",
      route: "lan",
      sync: "current",
      sync_percent: null,
      last_seen_ms: 1791000000000,
      synced_through_ms: 1791000000000,
      error: null,
      failure_kind: null,
      route_failures: [],
      next_attempt_ms: null,
      attempt: 0,
      dialing: false,
      waiting_for_network: false,
      identity_changed: null,
      clock_offset_ms: 0,
      agent_version: "1.0.0",
      agent_update: { kind: "up_to_date", installed: "1.0.0" },
      update: null,
      last_update_failure: null,
      rr: null,
      vitals: mockHostVitals(true),
    },
  };
}

describe("host card model", () => {
  it.each<[RemoteState, string, string | null, boolean]>([
    ["connected", "Live", null, true],
    ["connecting", "Connecting…", null, false],
    ["offline", "Offline", "Retry", false],
    ["disabled", "Connection off", "Turn on", false],
    ["error", "Connection failed", "Retry", false],
  ])(
    "presents %s with its state and action",
    (state, status, action, isLive) => {
      const remote = remoteFixture();
      remote.status.state = state;
      if (state === "error") {
        remote.status.error = "Permission denied (publickey)";
      }
      const model = remoteHostCardModel(remote, units);
      expect(model).toMatchObject({ status, stateAction: action, isLive });
      if (!isLive) {
        expect(model.cpu).toBe("—");
        expect(model.memory).toBe("—");
        expect(model.vitals.every((vital) => vital.value === "—")).toBe(true);
        expect(model.diskWarning).toBeNull();
      }
      if (state === "offline") expect(model.route).toMatch(/^Last seen /);
      if (state === "error")
        expect(model.message).toEqual({
          tone: "error",
          text: "Permission denied (publickey)",
        });
    }
  );

  it("gives identity and required updates priority over connection errors", () => {
    const remote = remoteFixture();
    remote.status.state = "error";
    remote.status.identity_changed = "new-box";
    expect(remoteHostCardModel(remote, units)).toMatchObject({
      status: "Identity changed",
      mark: "warn",
      stateAction: "Re-pair…",
      isLive: false,
    });
    remote.status.identity_changed = null;
    remote.status.agent_update = {
      kind: "required",
      installed: "0.0.1",
      target: "1.0.0",
    };
    expect(remoteHostCardModel(remote, units)).toMatchObject({
      status: "Update required",
      mark: "warn",
      stateAction: null,
      isLive: false,
    });
  });

  it("names the route and catching-up history", () => {
    const remote = remoteFixture();
    remote.status.sync = "catching_up";
    remote.status.route = "tailscale";
    expect(remoteHostCardModel(remote, units).route).toBe(
      "Tailscale · syncing history"
    );
  });

  it("keeps partial vitals missing and trusts Rust's disk warning", () => {
    const remote = remoteFixture();
    remote.status.vitals = {
      ...mockHostVitals(true),
      load_1m: null,
      cores: null,
      disk_free_bytes: null,
      net_rx_bps: null,
      memory_pressure: null,
      disk_low: true,
    };
    const model = remoteHostCardModel(remote, units);
    expect(model.vitals.map((v) => v.value)).toEqual(["—", "—", "56%", "—"]);
    expect(model.diskWarning).toBe("Disk 56%");
    remote.status.vitals.disk_low = false;
    expect(remoteHostCardModel(remote, units).diskWarning).toBeNull();
  });

  it.each([0, 1, 2])("names memory pressure level %s", (level) => {
    const remote = remoteFixture();
    remote.status.vitals.memory_pressure = { kind: "level", level };
    expect(remoteHostCardModel(remote, units).vitals[1]?.value).toBe(
      ["Normal", "Warn", "Critical"][level]
    );
  });

  it("formats stall pressure and each available vital", () => {
    const model = remoteHostCardModel(remoteFixture(), units);
    expect(model.vitals).toEqual([
      { label: "Load", value: "0.72", secondary: "of 8 cores" },
      { label: "Mem pressure", value: "Some 0.12%" },
      { label: "Disk", value: "56%", secondary: "220 GB free" },
      { label: "Network", value: "↓ 1.3 MB/s", secondary: "↑ 148 KB/s" },
    ]);
  });

  it.each<[AgentUpdate, string]>([
    [{ kind: "unknown" }, "unknown"],
    [{ kind: "up_to_date", installed: "1.0.0" }, "latest"],
    [{ kind: "newer_than_this", installed: "2.0.0" }, "newer"],
    [{ kind: "available", installed: "0.9.0", target: "1.0.0" }, "available"],
    [
      {
        kind: "required",
        installed: "0.1.0",
        target: "1.0.0",
      },
      "required",
    ],
  ])("carries the version state %o", (agent_update, kind) => {
    const remote = remoteFixture();
    remote.status.agent_update = agent_update;
    expect(remoteHostCardModel(remote, units).version.kind).toBe(kind);
  });

  it.each<UpdatePhase>([
    { kind: "queued" },
    { kind: "probing" },
    { kind: "uploading", sent_bytes: 6100000, total_bytes: 9400000 },
    { kind: "installing" },
    { kind: "restarting" },
    { kind: "reconnecting" },
    { kind: "unknown" },
  ])("carries update phase %o ahead of failure", (phase) => {
    const remote = remoteFixture();
    remote.status.update = { target: "1.0.1", phase };
    remote.status.last_update_failure = {
      target: "1.0.0",
      message: "timeout",
    };
    expect(remoteHostCardModel(remote, units).version).toMatchObject({
      kind: "updating",
      progress: phase,
    });
  });

  it("carries the last failure and retry action", () => {
    const remote = remoteFixture();
    remote.status.agent_update = {
      kind: "available",
      installed: "0.9.0",
      target: "1.0.0",
    };
    remote.status.last_update_failure = {
      target: "1.0.0",
      message: "timeout",
    };
    expect(remoteHostCardModel(remote, units).version).toMatchObject({
      kind: "failed",
      action: { label: "Retry update" },
    });
  });

  it("builds This Mac from the local host and exposes Settings for its update", () => {
    const host = hostRecord(scenarioFlags([]), 1791000000000);
    const model = localHostCardModel(host, null, "1.0.0", "1.0.1", units);
    expect(model).toMatchObject({
      name: "This Mac",
      status: "Live",
      route: "This Mac",
      isLive: true,
      cpu: "—",
      memory: "—",
      version: { action: { kind: "settings", label: "Update" } },
    });
    expect(model.vitals.every((v) => v.value === "—")).toBe(true);
  });
});

describe("rr band", () => {
  const job = {
    command: "cargo test",
    user: "me",
    client_hostname: "Riley’s MacBook Pro",
    started_ms: 1_000_000,
    peers: ["one", "two", "three"],
  };
  const hosts = ["one", "two", "three"].map((id) => ({
    ...hostRecord(scenarioFlags([]), 0),
    id,
    is_local: false,
    display_name: `Saved ${id}`,
  }));

  it("omits the band without a job", () => {
    expect(remoteHostCardModel(remoteFixture(), units).rr).toBeNull();
  });

  it("resolves peer ids to saved names and carries host clock facts", () => {
    const remote = remoteFixture();
    remote.status.rr = { ...job, peers: ["one", "two"] };
    remote.status.clock_offset_ms = 120_000;
    expect(remoteHostCardModel(remote, units, undefined, hosts).rr).toEqual({
      command: "cargo test",
      detail: "From Riley’s MacBook Pro · also on Saved one, Saved two",
      startedMs: 1_000_000,
      clockOffsetMs: 120_000,
    });
  });

  it("limits peers to two names and a remainder count", () => {
    const remote = remoteFixture();
    remote.status.rr = job;
    expect(
      remoteHostCardModel(remote, units, undefined, hosts).rr?.detail
    ).toBe(
      "From Riley’s MacBook Pro · also on Saved one, Saved two and 1 more"
    );
  });

  it("keeps a null command and no-peer detail", () => {
    const remote = remoteFixture();
    remote.status.rr = { ...job, command: null, peers: [] };
    expect(remoteHostCardModel(remote, units).rr).toMatchObject({
      command: null,
      detail: "From Riley’s MacBook Pro",
    });
  });

  it.each<RemoteState>(["offline", "disabled", "connecting", "error"])(
    "omits stale rr state while %s",
    (state) => {
      const remote = remoteFixture();
      remote.status.state = state;
      remote.status.rr = job;
      expect(remoteHostCardModel(remote, units).rr).toBeNull();
    }
  );

  it("omits a job when identity or required updates prevent live data", () => {
    const remote = remoteFixture();
    remote.status.rr = job;
    remote.status.identity_changed = "other";
    expect(remoteHostCardModel(remote, units).rr).toBeNull();
    remote.status.identity_changed = null;
    remote.status.agent_update = {
      kind: "required",
      installed: "0.1",
      target: "1.0",
    };
    expect(remoteHostCardModel(remote, units).rr).toBeNull();
  });

  it("shows the local job and names a local peer This Mac", () => {
    const host = hostRecord(scenarioFlags([]), 0);
    expect(
      localHostCardModel(host, null, "1", null, units, { ...job, peers: [] }).rr
    ).toMatchObject({ command: "cargo test", clockOffsetMs: 0 });
    const remote = remoteFixture();
    remote.status.rr = { ...job, peers: [host.id] };
    expect(
      remoteHostCardModel(remote, units, undefined, [host]).rr?.detail
    ).toContain("also on This Mac");
  });
});

it("uses Rust's local memory percentage independently of local byte readings", () => {
  const host = hostRecord(scenarioFlags([]), 0);
  const vitals = { ...mockHostVitals(false), memory_pct: 37 };
  expect(localHostCardModel(host, vitals, "1", null, units).memory).toBe("37%");
  expect(
    localHostCardModel(host, { ...vitals, memory_pct: null }, "1", null, units)
      .memory
  ).toBe("—");
});

describe("host card model while syncing or reconnecting", () => {
  it("names how much history has arrived beside the route", () => {
    const remote = remoteFixture();
    remote.status.sync = "catching_up";
    remote.status.sync_percent = 40;
    expect(remoteHostCardModel(remote, units).route).toBe(
      "LAN · syncing history 40%"
    );
  });

  it("keeps every reading through a brief drop, without counting as live", () => {
    const live = remoteHostCardModel(remoteFixture(), units);
    const remote = remoteFixture();
    remote.status.state = "connecting";
    remote.status.route = null;
    const model = remoteHostCardModel(remote, units, undefined, [], true);
    expect(model).toEqual({
      ...live,
      status: "Reconnecting",
      mark: "idle",
      route: "",
      isLive: false,
      lastReadingMs: 1791000000000,
    });
    expect(model.cpu).toBe("18%");
    expect(model.reconnect).toBeNull();
  });
});

describe("host card model network causes", () => {
  it("reads Waiting for network while this Mac is offline", () => {
    const remote = remoteFixture();
    remote.status.state = "connecting";
    remote.status.failure_kind = "local_offline";
    remote.status.route_failures = [{ route: "lan", kind: "local_offline" }];
    const model = remoteHostCardModel(remote, units);
    expect(model).toMatchObject({
      status: "Waiting for network",
      mark: "idle",
      stateAction: "Retry",
      message: { tone: "note", text: "This Mac is offline." },
    });
  });

  it("shows the specific cause on a reconnecting card", () => {
    const remote = remoteFixture();
    remote.status.state = "connecting";
    remote.status.failure_kind = "refused";
    remote.status.route_failures = [{ route: "lan", kind: "refused" }];
    const model = remoteHostCardModel(remote, units);
    expect(model).toMatchObject({
      status: "Reconnecting…",
      mark: "warn",
      message: { tone: "note", text: "SSH connection refused." },
    });
  });
});
