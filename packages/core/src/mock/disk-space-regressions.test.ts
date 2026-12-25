import type { SpaceNode } from "@core/generated/types";
import type { CommandResult } from "@core/transport";
import { describe, expect, it } from "vitest";
import { createMockDiskSpace, MOCK_SCAN_MS, Scan } from "./disk-space";
import { mockVolumes } from "./disk-space-volumes";
import { MOCK_HOST_ID as H, type ScenarioName } from "./fixtures";

const SHARED: ScenarioName[] = ["linux", "disk-space-hidden"];

function data<T>(r: CommandResult<T>): T {
  if (r.status !== "ok") throw new Error(JSON.stringify(r.error));
  return r.data;
}

const named = (nodes: readonly SpaceNode[] | undefined, name: string) =>
  nodes?.find((n) => n.name === name);

describe("a Linux volume shared with a CI account", () => {
  it("leaves the CI account's home out of the tree, in a report kept from before too", async () => {
    const space = createMockDiskSpace(SHARED, () => 1_000_000, new Map(), "/");
    const report = data(await space.diskSpaceReport(H));
    expect(report?.visibility?.denied).toBe(35);
    const root = data(await space.diskSpaceSubtree(H, report?.id ?? -1, null));
    const home = named(root.children, "home");
    expect(home?.children.map((c) => c.name)).toEqual(["riley"]);
    const parts = root.children.reduce((a, c) => a + (c.bytes ?? 0), 0);
    expect(parts).toBeCloseTo(report?.used_bytes ?? 0, -3);
  });

  it("lists the unreadable folders from the root, in walk order", async () => {
    const space = createMockDiskSpace(SHARED, () => 1_000_000, new Map(), "/");
    const report = data(await space.diskSpaceReport(H));
    const paths = report?.unreadable_paths ?? [];
    expect(paths.slice(0, 2)).toEqual(["etc/audit", "etc/ssh/sshd_config.d"]);
    expect(paths.indexOf("home/ci")).toBeLessThan(paths.indexOf("root"));
    const hidden = report?.visibility?.hidden.map((f) => f.path) ?? [];
    expect(paths.map((p) => `/${p}`).toString()).toBe(
      [...hidden].sort().toString()
    );
  });

  it("holds the CI account's build cache for a scan that may read everything", () => {
    const volume = mockVolumes(SHARED)[0];
    if (!volume) throw new Error("no root volume");
    const scan = new Scan(
      1,
      { ...volume, skipped: [], skip: new Set(), ejectAt: null },
      0
    );
    const ci = [...scan.byId.values()].find((n) => n.rel === "home/ci");
    const cacheParent = scan.subtree(ci?.id ?? -1, MOCK_SCAN_MS)?.children[0];
    expect(cacheParent).toMatchObject({ name: ".cache", cache: false });
    const cache = named(cacheParent?.children, "sg-target");
    // The preview inside a folder keeps the flag.
    expect(cache).toMatchObject({ cache: true, openable: true });
    expect(cache?.bytes).toBeCloseTo(38.6e9, -3);
    expect(cache?.children.map((c) => [c.name, c.cache])).toEqual([
      ["debug", false],
      ["release", false],
    ]);
  });
});

it("says who scanned on every Linux volume and on no Mac volume", () => {
  const accounts = (scenarios: ScenarioName[]) =>
    mockVolumes(scenarios).map((v) => v.visibility?.account ?? null);
  expect(accounts(SHARED)).toEqual(["riley", "riley", "riley"]);
  expect(accounts(["disk-space-hidden"])).toEqual([null, null]);
});
