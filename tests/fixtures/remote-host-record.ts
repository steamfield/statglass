import type { RemoteHostRecord } from "@core/generated/types";
import { mockHostVitals } from "@core/mock/remote-updates";

export function remoteHostRecord(
  overrides: Partial<RemoteHostRecord["status"]> = {},
  configOverrides: Partial<RemoteHostRecord["config"]> = {},
  os: RemoteHostRecord["os"] = "mac_os"
): RemoteHostRecord {
  return {
    config: {
      id: "m4-mini",
      name: "M4 Mini",
      lan: "m4-mini.local",
      tailscale: "m4-mini-ts",
      enabled: true,
      mirror_budget_mb: 100,
      ...configOverrides,
    },
    os,
    status: {
      state: "connecting",
      route: null,
      last_seen_ms: null,
      synced_through_ms: null,
      error: null,
      failure_kind: null,
      route_failures: [],
      next_attempt_ms: null,
      attempt: 0,
      dialing: false,
      waiting_for_network: false,
      sync: "idle",
      sync_percent: null,
      clock_offset_ms: 0,
      agent_version: "0.12.0",
      agent_update: { kind: "up_to_date", installed: "0.12.0" },
      identity_changed: null,
      rr: null,
      vitals: mockHostVitals(os === "linux"),
      update: null,
      last_update_failure: null,
      ...overrides,
    },
  };
}
