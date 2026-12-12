import { displayUnits, MISSING } from "@core/format";
import type { HostVitals } from "@core/generated/types";
import { describe, expect, it } from "vitest";
import { hostReadings } from "./host-readings";

const VITALS: HostVitals = {
  as_of_ms: 1,
  cpu_pct: 12,
  memory_pct: 40,
  load_1m: 1.5,
  cores: 8,
  memory_pressure: { kind: "level", level: 0 },
  disk_used_bytes: 500e9,
  disk_free_bytes: 500e9,
  disk_total_bytes: 1000e9,
  disk_low: false,
  net_rx_bps: 12.5e6,
  net_tx_bps: 250e6,
};

const DEFAULT_UNITS = displayUnits(null);
const MAC_UNITS = displayUnits({
  memory: "binary",
  network: "bits_per_sec",
  temperature: "celsius",
});

describe("hostReadings", () => {
  it("reads free disk in GB and network in MB/s with the default units", () => {
    expect(hostReadings(VITALS, true, DEFAULT_UNITS).vitals).toEqual([
      { label: "Load", value: "1.50", secondary: "of 8 cores" },
      { label: "Mem pressure", value: "Normal" },
      { label: "Disk", value: "50%", secondary: "500 GB free" },
      { label: "Network", value: "↓ 12.5 MB/s", secondary: "↑ 250 MB/s" },
    ]);
  });

  it("reads free disk in GiB and network in bits per second with a GiB, bits/s setting", () => {
    expect(hostReadings(VITALS, true, MAC_UNITS).vitals).toEqual([
      { label: "Load", value: "1.50", secondary: "of 8 cores" },
      { label: "Mem pressure", value: "Normal" },
      { label: "Disk", value: "50%", secondary: "466 GiB free" },
      { label: "Network", value: "↓ 100 Mb/s", secondary: "↑ 2.0 Gb/s" },
    ]);
  });

  it("leaves every reading blank for a host that isn't live, whatever the units", () => {
    const readings = hostReadings(VITALS, false, MAC_UNITS);
    expect(readings.diskWarning).toBeNull();
    expect(readings.vitals).toEqual([
      { label: "Load", value: MISSING },
      { label: "Mem pressure", value: MISSING },
      { label: "Disk", value: MISSING },
      { label: "Network", value: MISSING },
    ]);
  });
});
