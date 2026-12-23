import type {
  AgentUpdate,
  RemoteHostRecord,
  RemoteRoute,
  RemoteState,
  RemoteSync,
  UpdatePhase,
  UpdateStatus,
} from "@core/generated/types";
import { mockHostVitals } from "./mock/remote-updates";
import {
  agentVersionLine,
  agentVersionState,
  connectionLabel,
  hostUpdateNotice,
  localUpdateTarget,
  reachable,
  releaseUrl,
  routeLabel,
  updatable,
  updatePhaseText,
} from "./remote-hosts";

function host(
  agent_update: AgentUpdate,
  state: RemoteState = "connected"
): RemoteHostRecord {
  return {
    config: {
      id: "h",
      name: "box",
      lan: "box",
      tailscale: null,
      enabled: true,
      mirror_budget_mb: 100,
    },
    os: "linux",
    status: {
      state,
      route: "lan",
      last_seen_ms: null,
      synced_through_ms: null,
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
      agent_version:
        "installed" in agent_update ? agent_update.installed : null,
      agent_update,
      identity_changed: null,
      rr: null,
      vitals: mockHostVitals(true),
      update: null,
      last_update_failure: null,
    },
  };
}

const behind = host({
  kind: "available",
  installed: "0.3.0",
  target: "0.3.1",
});
const current = host({ kind: "up_to_date", installed: "0.3.1" });
const blocked = host({
  kind: "required",
  installed: "0.2.0",
  target: "0.3.1",
});

describe("hostUpdateNotice", () => {
  it("says nothing when every host is current or unknown", () => {
    expect(
      hostUpdateNotice([current, host({ kind: "unknown" })], null, null)
    ).toBeNull();
  });

  it("counts hosts behind and keys the dismissal to the target", () => {
    const notice = hostUpdateNotice([behind, behind, current], null, null);
    expect(notice).toEqual({ kind: "hosts", count: 2, key: "hosts:0.3.1" });
    expect(hostUpdateNotice([behind], null, "hosts:0.3.1")).toBeNull();
    expect(hostUpdateNotice([behind], null, "hosts:0.3.0")).not.toBeNull();
  });

  it("puts this Mac's own pending update first", () => {
    const available: UpdateStatus = {
      kind: "available",
      version: "0.3.2",
      notes: "",
    };
    expect(hostUpdateNotice([behind], available, "hosts:0.3.1")).toEqual({
      kind: "local_first",
      version: "0.3.2",
      key: "local:0.3.2",
    });
    expect(
      hostUpdateNotice([behind], { kind: "ready", version: "0.3.2" }, null)
    ).toMatchObject({ kind: "local_restart" });
    expect(hostUpdateNotice([behind], available, "local:0.3.2")).toBeNull();
  });

  it("can't dismiss a host that can't connect", () => {
    expect(hostUpdateNotice([blocked, behind], null, "hosts:0.3.1")).toEqual({
      kind: "required",
      count: 1,
    });
  });
});

describe("localUpdateTarget", () => {
  it.each<[UpdateStatus, string | null]>([
    [{ kind: "idle" }, null],
    [{ kind: "up_to_date" }, null],
    [{ kind: "checking" }, null],
    [{ kind: "failed", message: "x" }, null],
    [{ kind: "compatibility_blocked", version: "0.4.0", message: "x" }, null],
    [{ kind: "downloading", version: "0.3.2", percent: 10 }, "0.3.2"],
    [{ kind: "needs_authorization", version: "0.3.2" }, "0.3.2"],
    [{ kind: "installing", version: "0.3.2" }, "0.3.2"],
  ])("%o → %s", (status, target) => {
    expect(localUpdateTarget(status)).toBe(target);
  });
});

describe("agentVersionLine", () => {
  it("shares the current and available copy with cards", () => {
    expect(agentVersionLine(behind, null)?.text).toBe(
      "StatGlass 0.3.0 · 0.3.1 available"
    );
    expect(agentVersionLine(current, "0.3.2")?.text).toBe(
      "StatGlass 0.3.1 · Latest · 0.3.2 after updating this Mac"
    );
    expect(agentVersionLine(host({ kind: "unknown" }), null)?.text).toBe(
      "Version not reported yet"
    );
  });
  it("defers offline updates and offers a one-click update to a reachable Mac", () => {
    const offline = host(behind.status.agent_update, "offline");
    expect(agentVersionState(offline)).toMatchObject({
      text: "StatGlass 0.3.0 · 0.3.1 available, updates once reachable",
      action: null,
    });
    const mac: RemoteHostRecord = {
      ...host({ kind: "available", installed: "0.3.0", target: "0.3.1" }),
      os: "mac_os",
    };
    expect(agentVersionState(mac)).toMatchObject({
      action: { kind: "update", label: "Update to 0.3.1" },
    });
    expect(updatable(mac)).toBe(true);
  });
  it("offers updates to incompatible hosts, and names newer hosts", () => {
    expect(agentVersionState(blocked)).toMatchObject({
      text: "Needs 0.3.1 to connect",
      action: { kind: "update", label: "Update to 0.3.1" },
    });
    expect(
      agentVersionState(host({ kind: "newer_than_this", installed: "0.4.0" }))
        .text
    ).toBe("StatGlass 0.4.0 · Newer than this Mac");
  });
  it("keeps disabled and identity-changed hosts out of updates", () => {
    expect(
      agentVersionState({
        ...behind,
        config: { ...behind.config, enabled: false },
      }).action
    ).toBeNull();
    expect(
      agentVersionState({
        ...behind,
        status: { ...behind.status, identity_changed: "new" },
      }).action
    ).toBeNull();
  });
  it.each<[UpdatePhase, string]>([
    [{ kind: "queued" }, "Waiting for another update"],
    [{ kind: "probing" }, "Checking the host"],
    [
      { kind: "uploading", sent_bytes: 6100000, total_bytes: 9400000 },
      "Uploading 6.1 of 9.4 MB",
    ],
    [{ kind: "installing" }, "Installing"],
    [{ kind: "restarting" }, "Restarting"],
    [{ kind: "reconnecting" }, "Reconnecting"],
    [{ kind: "unknown" }, "Updating"],
  ])("names update phase %o", (phase, text) => {
    expect(updatePhaseText(phase)).toBe(text);
    expect(
      agentVersionState({
        ...behind,
        status: { ...behind.status, update: { target: "0.3.1", phase } },
      }).text
    ).toBe(`Updating to 0.3.1 · ${text}`);
  });
  it("names failures and offers a retry", () => {
    expect(
      agentVersionState({
        ...behind,
        status: {
          ...behind.status,
          last_update_failure: {
            target: "0.3.1",
            message: "timeout",
          },
        },
      })
    ).toMatchObject({
      text: "Update to 0.3.1 failed",
      icon: "error",
      action: { label: "Retry update" },
    });
  });
});

describe("releaseUrl", () => {
  it("links only plain versions", () => {
    expect(releaseUrl("0.3.1")).toBe(
      "https://github.com/steamfield/statglass/releases/tag/v0.3.1"
    );
    expect(releaseUrl("0.3.1/../../settings")).toBeNull();
  });
});

it("offers failed-update recovery while monitoring is disconnected", () => {
  const remote: RemoteHostRecord = {
    ...behind,
    status: {
      ...behind.status,
      state: "offline",
      last_update_failure: {
        target: "0.3.1",
        message: "The new agent did not reconnect",
      },
    },
  };
  expect(agentVersionState(remote).action).toEqual({
    kind: "update",
    label: "Retry update",
  });
  expect(
    agentVersionState({
      ...remote,
      config: { ...remote.config, enabled: false },
    }).action
  ).toBeNull();
  expect(
    agentVersionState({
      ...remote,
      status: { ...remote.status, identity_changed: "new-id" },
    }).action
  ).toBeNull();
});

it.each<RemoteHostRecord["os"]>(["linux", "mac_os"])(
  "offers Retry update after a failure on %s regardless of current version state",
  (os) => {
    for (const agent_update of [
      current.status.agent_update,
      behind.status.agent_update,
    ]) {
      const remote: RemoteHostRecord = {
        ...current,
        os,
        status: {
          ...current.status,
          agent_update,
          last_update_failure: { target: "1.0.0", message: "timeout" },
        },
      };
      expect(agentVersionState(remote).action).toEqual({
        kind: "update",
        label: "Retry update",
      });
    }
  }
);

describe("route labels", () => {
  it.each<[RemoteRoute, RemoteSync, string, string]>([
    ["lan", "current", "LAN", "LAN · connected"],
    ["lan", "idle", "LAN", "LAN · connected"],
    ["tailscale", "current", "Tailscale", "Tailscale · connected"],
    ["lan", "catching_up", "LAN · syncing history", "LAN · syncing history"],
    [
      "tailscale",
      "unavailable",
      "Tailscale · history unavailable",
      "Tailscale · history unavailable",
    ],
  ])(
    "shares %s / %s copy without stripping connection text",
    (route, sync, label, connected) => {
      const remote = host({ kind: "unknown" });
      remote.status.route = route;
      remote.status.sync = sync;
      expect(routeLabel(remote)).toBe(label);
      expect(connectionLabel(remote)).toBe(connected);
      remote.status.state = "offline";
      expect(connectionLabel(remote)).toBe("Offline");
    }
  );
});

it("says how much history has arrived once the amount is known", () => {
  const remote = host({ kind: "unknown" });
  remote.status.sync = "catching_up";
  remote.status.sync_percent = 40;
  expect(routeLabel(remote)).toBe("LAN · syncing history 40%");
  remote.status.sync_percent = 0;
  expect(routeLabel(remote)).toBe("LAN · syncing history 0%");
});

it("shares the update-all reachability and update eligibility predicates", () => {
  const remote = host({
    kind: "available",
    installed: "0.1.0",
    target: "0.2.0",
  });
  expect(updatable(remote)).toBe(true);
  expect(reachable(remote)).toBe(true);
  expect(agentVersionState(remote).action?.kind).toBe("update");
  remote.status.state = "offline";
  expect(reachable(remote)).toBe(false);
  expect(agentVersionState(remote).action).toBeNull();
  remote.status.agent_update = {
    kind: "required",
    installed: "0.1.0",
    target: "0.2.0",
  };
  expect(reachable(remote)).toBe(true);
  expect(agentVersionState(remote).action?.kind).toBe("update");
  remote.config.enabled = false;
  expect(updatable(remote)).toBe(false);
  expect(agentVersionState(remote).action).toBeNull();
  remote.config.enabled = true;
  remote.status.identity_changed = "other";
  expect(updatable(remote)).toBe(false);
  expect(agentVersionState(remote).action).toBeNull();
});
