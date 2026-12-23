import type {
  RemoteFailureKind,
  RemoteHostRecord,
  RemoteRouteFailure,
} from "@core/generated/types";
import { remoteHostRecord as makeRemote } from "@tests/fixtures/remote-host-record";
import {
  lastReadingText,
  type RemoteConnectionView,
  remoteConnectionView,
} from "./remote-connection";

const NOW = 1_795_000_000_000;

describe("remoteConnectionView", () => {
  it("diagnoses dual-route Tailscale + LAN timeout with durable history after restart", () => {
    const view = remoteConnectionView(
      makeRemote({
        state: "connecting",
        failure_kind: "timeout",
        last_seen_ms: null,
        synced_through_ms: NOW - 54 * 60_000,
        error: "LAN: dns failed; Tailscale: Operation timed out",
      }),
      NOW
    );
    expect(view.kind).toBe("timeout");
    expect(view.tone).toBe("warning");
    expect(view.gifTheme).toBe("timeout");
    expect(view.hasSavedHistory).toBe(true);
    expect(view.summary).toContain("LAN (m4-mini.local)");
    expect(view.summary).toContain("Tailscale (m4-mini-ts)");
    expect(view.meta).toContain("Saved history through");
    expect(view.meta).not.toContain("Never connected");
    expect(view.meta).not.toContain("Auto-retrying");
    expect(view.primaryAction).toBe("retry");
    expect(view.diagnostics).toContain("Tailscale=m4-mini-ts");
  });

  it("reports never connected only when both last_seen_ms and synced_through_ms are null", () => {
    const view = remoteConnectionView(
      makeRemote(
        {
          state: "error",
          failure_kind: "unreachable",
          error: "ssh: Could not resolve hostname",
        },
        { lan: null, tailscale: "m4-mini-ts" }
      ),
      NOW
    );
    expect(view.kind).toBe("unreachable");
    expect(view.hasSavedHistory).toBe(false);
    expect(view.meta).toBe("Never connected");
    expect(view.gifTheme).toBe("network-error");
    expect(view.summary).toContain("Tailscale (m4-mini-ts)");
  });

  it("keeps calm initial connecting free of error GIFs", () => {
    const view = remoteConnectionView(makeRemote({ state: "connecting" }), NOW);
    expect(view.kind).toBe("connecting");
    expect(view.gifTheme).toBeNull();
    expect(view.tone).toBe("info");
  });

  it.each<{
    label: string;
    status: Partial<RemoteHostRecord["status"]>;
    expected: Partial<RemoteConnectionView>;
  }>([
    {
      label: "unverified SSH host key",
      status: {
        state: "error",
        failure_kind: "host_key",
        error: "Host key changed",
      },
      expected: {
        kind: "host_key",
        primaryAction: "open_hosts",
        showRetry: false,
      },
    },
    {
      label: "changed identity",
      status: { state: "error", identity_changed: "other-id" },
      expected: {
        kind: "identity_changed",
        gifTheme: "not-found",
        primaryAction: "open_hosts",
      },
    },
    {
      label: "older remote agent",
      status: {
        state: "error",
        agent_update: {
          kind: "required",
          installed: "0.1.0",
          target: "0.12.0",
        },
      },
      expected: {
        kind: "update_required",
        title: expect.stringContaining("0.12.0"),
        primaryAction: "open_hosts",
      },
    },
    {
      label: "newer remote agent",
      status: {
        state: "error",
        failure_kind: "incompatible",
        agent_version: "2.0.0",
        agent_update: { kind: "newer_than_this", installed: "2.0.0" },
      },
      expected: {
        kind: "update_required",
        title: "Update StatGlass on this Mac",
        summary: expect.stringContaining("2.0.0"),
      },
    },
    {
      label: "reconnecting with history unavailable",
      status: {
        state: "connecting",
        error: "Remote history is disabled or unavailable",
      },
      expected: { kind: "connecting", gifTheme: null },
    },
  ])("presents the right state for $label", ({ status, expected }) => {
    expect(remoteConnectionView(makeRemote(status), NOW)).toMatchObject(
      expected
    );
  });

  it("offers direct enable action when disabled and tailored copy for Linux vs Mac agent stopped", () => {
    const disabled = remoteConnectionView(
      makeRemote({ state: "disabled" }, { enabled: false }),
      NOW
    );
    expect(disabled.kind).toBe("disabled");
    expect(disabled.primaryAction).toBe("enable");
    expect(disabled.gifTheme).toBeNull();

    const linuxStopped = remoteConnectionView(
      makeRemote(
        { state: "connecting", failure_kind: "agent_not_running" },
        {},
        "linux"
      ),
      NOW
    );
    expect(linuxStopped.summary).toContain("systemd");
    expect(linuxStopped.gifTheme).toBe("overloaded");

    const macStopped = remoteConnectionView(
      makeRemote(
        { state: "connecting", failure_kind: "agent_not_running" },
        {},
        "mac_os"
      ),
      NOW
    );
    expect(macStopped.summary).toContain("Open StatGlass");
  });
});

const studio = {
  id: "studio",
  name: "Studio",
  lan: "studio.local",
  tailscale: "studio-ts",
};

function failing(
  failure_kind: RemoteFailureKind,
  route_failures: RemoteRouteFailure[],
  config: Partial<RemoteHostRecord["config"]> = {},
  os: RemoteHostRecord["os"] = "mac_os"
): RemoteHostRecord {
  return makeRemote(
    {
      last_seen_ms: NOW - 5 * 60_000,
      error: "LAN: studio.local: ssh failed; Tailscale: studio-ts: ssh failed",
      failure_kind,
      route_failures,
    },
    { ...studio, ...config },
    os
  );
}

const view = (remote: RemoteHostRecord) => remoteConnectionView(remote, NOW);

describe("remoteConnectionView for network causes", () => {
  it.each<[RemoteFailureKind, string]>([
    ["name_not_resolved", "name_not_resolved"],
    ["refused", "refused"],
    ["no_route", "no_route"],
    ["local_offline", "local_offline"],
    ["tailscale_down", "tailscale_down"],
  ])("maps %s to its own view kind with a retry", (failure, kind) => {
    const v = view(
      failing(failure, [{ route: "tailscale", kind: failure }], { lan: null })
    );
    expect(v.kind).toBe(kind);
    expect(v.tone).toBe("warning");
    expect(v.primaryAction).toBe("retry");
    expect(v.showRetry).toBe(true);
    expect(v.meta).not.toContain("Auto-retrying");
  });

  it("says this Mac is offline instead of blaming the host", () => {
    const v = view(
      failing("local_offline", [
        { route: "lan", kind: "local_offline" },
        { route: "tailscale", kind: "local_offline" },
      ])
    );
    expect(v.title).toBe("This Mac is offline");
    expect(v.summary).toBe(
      "StatGlass will reconnect to Studio when this Mac is back online. Saved history stays available."
    );
    expect(v.shortReason).toBe("This Mac is offline.");
    expect(v.sidebarLabel).toBe("Reconnecting…");
  });

  it("asks to turn on Tailscale for a Tailscale-only host", () => {
    const v = view(
      failing(
        "tailscale_down",
        [{ route: "tailscale", kind: "tailscale_down" }],
        {
          lan: null,
        }
      )
    );
    expect(v.title).toBe("Tailscale is off on this Mac");
    expect(v.summary).toBe(
      "Studio connects over Tailscale (studio-ts). Turn on Tailscale on this Mac to reconnect."
    );
    expect(v.shortReason).toBe("Tailscale is off on this Mac.");
  });

  it("explains both routes when LAN missed and Tailscale is off", () => {
    const v = view(
      failing("tailscale_down", [
        { route: "lan", kind: "name_not_resolved" },
        { route: "tailscale", kind: "tailscale_down" },
      ])
    );
    expect(v.summary).toBe(
      "Studio isn’t reachable on this network, and Tailscale is off on this Mac. Turn on Tailscale to reconnect."
    );
    expect(v.routeLines).toEqual([
      "LAN (studio.local): name not found on this network",
      "Tailscale (studio-ts): Tailscale is off on this Mac",
    ]);
  });

  it("tells a silent Tailscale peer apart from a generic timeout", () => {
    const v = view(
      failing("timeout", [
        { route: "lan", kind: "name_not_resolved" },
        { route: "tailscale", kind: "timeout" },
      ])
    );
    expect(v.kind).toBe("timeout");
    expect(v.title).toBe("Studio isn’t responding");
    expect(v.summary).toBe(
      "Tailscale is on, but Studio didn’t answer at studio-ts. It may be asleep, shut down or signed out of Tailscale."
    );
    expect(v.shortReason).toBe("Not responding on Tailscale.");
  });

  it("keeps the generic timeout copy for a LAN-only timeout", () => {
    const v = view(
      failing("timeout", [{ route: "lan", kind: "timeout" }], {
        tailscale: null,
      })
    );
    expect(v.title).toBe("Can’t connect to Studio");
    expect(v.shortReason).toBe("LAN (studio.local) timed out.");
  });

  it("points a LAN name miss at the Tailscale setting", () => {
    const v = view(
      failing(
        "name_not_resolved",
        [{ route: "lan", kind: "name_not_resolved" }],
        {
          tailscale: null,
        }
      )
    );
    expect(v.title).toBe("Can’t find Studio");
    expect(v.summary).toBe(
      "studio.local didn’t resolve on this network. If you’re away from Studio’s network, add a Tailscale address in host settings."
    );
    expect(v.shortReason).toBe("studio.local wasn’t found.");
    expect(v.gifTheme).toBe("not-found");
  });

  it("points a Tailscale name miss at the host's settings", () => {
    const v = view(
      failing(
        "name_not_resolved",
        [{ route: "tailscale", kind: "name_not_resolved" }],
        { lan: null }
      )
    );
    expect(v.summary).toBe(
      "Tailscale couldn’t find studio-ts. Check the name in host settings."
    );
  });

  it("names the macOS and Linux fix for a refused SSH connection", () => {
    const mac = view(
      failing("refused", [{ route: "lan", kind: "refused" }], {
        tailscale: null,
      })
    );
    expect(mac.title).toBe("Studio refused SSH");
    expect(mac.summary).toBe(
      "Studio answered but isn’t accepting SSH. Turn on Remote Login in System Settings › General › Sharing on Studio."
    );
    expect(mac.shortReason).toBe("SSH connection refused.");
    const linux = view(
      failing(
        "refused",
        [{ route: "lan", kind: "refused" }],
        { tailscale: null },
        "linux"
      )
    );
    expect(linux.summary).toBe(
      "Studio answered but isn’t accepting SSH. Start sshd on Studio."
    );
  });

  it("reports no route with the network hint", () => {
    const v = view(
      failing("no_route", [{ route: "lan", kind: "no_route" }], {
        tailscale: null,
      })
    );
    expect(v.title).toBe("Can’t reach Studio");
    expect(v.summary).toBe(
      "This Mac has no route to LAN (studio.local). Check that both machines are on the same network and Studio is awake."
    );
    expect(v.shortReason).toBe("No route to Studio.");
  });

  it("lists each route failure in Technical details", () => {
    const v = view(
      failing("timeout", [
        { route: "lan", kind: "refused" },
        { route: "tailscale", kind: "timeout" },
      ])
    );
    expect(v.routeLines).toEqual([
      "LAN (studio.local): SSH refused the connection",
      "Tailscale (studio-ts): didn’t answer in time",
    ]);
    expect(v.diagnostics).toContain("Route LAN: refused");
    expect(v.diagnostics).toContain("Route Tailscale: timeout");
  });

  it("has no route lines while connected", () => {
    const remote = failing("timeout", []);
    remote.status.state = "connected";
    remote.status.failure_kind = null;
    expect(view(remote).routeLines).toEqual([]);
  });
});

it.each([
  [
    "app_not_running",
    "StatGlass isn’t running on Studio Mac",
    "Open StatGlass",
  ],
  [
    "monitoring_off",
    "Remote monitoring is off on Studio Mac",
    "Turn on Allow remote monitoring",
  ],
] as const)(
  "shows the %s marker and retry advice for a saved Mac",
  (kind, title, recovery) => {
    const connection = view(
      failing(kind, [{ route: "lan", kind }], {
        name: "Studio Mac",
        tailscale: null,
      })
    );
    expect(connection.title).toBe(title);
    expect(connection.summary).toContain(recovery);
    expect(connection.kind).toBe(kind);
    expect(connection.showRetry).toBe(true);
    expect(connection.routeLines).not.toContainEqual(
      expect.stringContaining("connection failed")
    );
  }
);

function retrying(
  status: Partial<RemoteHostRecord["status"]>
): RemoteHostRecord {
  return makeRemote(
    {
      last_seen_ms: NOW - 60_000,
      error: "studio.local: Operation timed out",
      failure_kind: "timeout",
      route_failures: [{ route: "lan", kind: "timeout" }],
      ...status,
    },
    { ...studio, tailscale: null }
  );
}

describe("remoteConnectionView retry fields", () => {
  it("passes the next attempt time through for the countdown", () => {
    const view = remoteConnectionView(
      retrying({ next_attempt_ms: NOW + 12_000, attempt: 3 }),
      NOW
    );
    expect(view.nextAttemptMs).toBe(NOW + 12_000);
    expect(view.dialing).toBe(false);
    expect(view.waitingForNetwork).toBe(false);
  });

  it("reports an attempt in flight", () => {
    const view = remoteConnectionView(retrying({ dialing: true }), NOW);
    expect(view.dialing).toBe(true);
    expect(view.nextAttemptMs).toBeNull();
  });

  it("reports waiting for the network", () => {
    const view = remoteConnectionView(
      retrying({
        failure_kind: "local_offline",
        route_failures: [{ route: "lan", kind: "local_offline" }],
        waiting_for_network: true,
      }),
      NOW
    );
    expect(view.waitingForNetwork).toBe(true);
    expect(view.kind).toBe("local_offline");
  });

  it("drops the auto-retrying suffix now that the countdown says it", () => {
    const view = remoteConnectionView(
      retrying({ next_attempt_ms: NOW + 4_000 }),
      NOW
    );
    expect(view.meta).toBe("Last seen 1 min ago");
  });
});

describe("lastReadingText", () => {
  it.each([
    [0, "last reading 0 s ago"],
    [12_900, "last reading 12 s ago"],
    [59_999, "last reading 59 s ago"],
    [60_000, "last reading 1 min ago"],
    [3 * 3_600_000, "last reading 3 h ago"],
    [50 * 3_600_000, "last reading 2 d ago"],
    // A clock that stepped back never shows a negative age.
    [-5_000, "last reading 0 s ago"],
  ])("after %d ms reads %s", (age, text) => {
    expect(lastReadingText(1_000_000_000, 1_000_000_000 + age)).toBe(text);
  });
});
