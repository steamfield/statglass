import type { SpaceSubtree } from "@core/generated/types";
import type { CommandResult } from "@core/transport";
import { describe, expect, it } from "vitest";
import { createMockDiskSpace, MOCK_SCAN_MS } from "./disk-space";
import { BOOT_UNATTRIBUTED } from "./disk-space-fixture";
import { MOCK_HOST_ID as H, type ScenarioName } from "./fixtures";

function setup(scenarios: ScenarioName[] = []) {
  let t = 1_000_000;
  const space = createMockDiskSpace(scenarios, () => t);
  return {
    space,
    advance: (ms: number) => {
      t += ms;
    },
  };
}

function data<T>(r: CommandResult<T>): T {
  if (r.status !== "ok") throw new Error(JSON.stringify(r.error));
  return r.data;
}

const sumDone = (tree: SpaceSubtree) =>
  tree.children.filter((c) => c.done).reduce((a, c) => a + (c.bytes ?? 0), 0);

describe("mock disk space", () => {
  it("previews each folder's entries, through a folder holding nearly all of it", async () => {
    const { space, advance } = setup();
    const id = data(await space.diskSpaceStart(H, "/", [])).report_id ?? -1;
    advance(MOCK_SCAN_MS * 2);
    const root = data(await space.diskSpaceSubtree(H, id, null));
    const users = root.children.find((c) => c.name === "Users");
    const riley = users?.children[0];
    expect(riley?.name).toBe("riley");
    // riley holds all of Users, so its own entries come along.
    expect(riley?.children.map((c) => c.name)).toContain("Library");
    const apps = root.children.find((c) => c.name === "Applications");
    expect(apps?.children.length).toBeLessThanOrEqual(25);
    expect(apps?.children.some((c) => c.children.length > 0)).toBe(false);
    for (const c of root.children.filter((c) => c.kind !== "folder"))
      expect(c.children).toEqual([]);
  });

  it("fills the root in progressively against used bytes", async () => {
    const { space, advance } = setup();
    const started = data(await space.diskSpaceStart(H, "/", []));
    const id = started.report_id ?? -1;
    const first = data(await space.diskSpaceSubtree(H, id, null));
    expect(first.folder.done).toBe(false);
    expect(first.children.map((c) => c.name)).toContain("Users");
    expect(first.unmeasured_bytes).toBeGreaterThan(0);
    advance(MOCK_SCAN_MS / 2);
    const mid = data(await space.diskSpaceSubtree(H, id, null));
    expect((mid.unmeasured_bytes ?? 0) + sumDone(mid)).toBeCloseTo(
      mid.total_bytes ?? 0
    );
    advance(MOCK_SCAN_MS);
    const done = data(await space.diskSpaceSubtree(H, id, null));
    expect(done.folder.done).toBe(true);
    expect(done.unmeasured_bytes).toBeNull();
    expect(sumDone(done)).toBeCloseTo(done.total_bytes ?? 0, -3);
  });

  it("puts skipped protected folders into Other and lists them", async () => {
    const { space, advance } = setup();
    const id = data(await space.diskSpaceStart(H, "/", [])).report_id ?? -1;
    advance(MOCK_SCAN_MS);
    const report = data(await space.diskSpaceReport(H));
    expect(report?.id).toBe(id);
    expect(report?.skipped).toContain("Downloads");
    expect(report?.other_bytes).toBeGreaterThan(BOOT_UNATTRIBUTED + 22e9);
    const included = setup();
    const keys = data(await included.space.diskSpaceVolumes(H))[0]?.protected;
    await included.space.diskSpaceStart(
      H,
      "/",
      (keys ?? []).map((p) => p.key)
    );
    included.advance(MOCK_SCAN_MS);
    const full = data(await included.space.diskSpaceReport(H));
    expect(full?.skipped).toEqual([]);
    expect(full?.other_bytes).toBeCloseTo(BOOT_UNATTRIBUTED, -3);
  });

  it("drills into finished folders and folds small entries", async () => {
    const { space, advance } = setup();
    const id = data(await space.diskSpaceStart(H, "/", [])).report_id ?? -1;
    advance(MOCK_SCAN_MS);
    const root = data(await space.diskSpaceSubtree(H, id, null));
    const users = root.children.find((c) => c.name === "Users");
    const sub = data(await space.diskSpaceSubtree(H, id, users?.id ?? null));
    expect(sub.path.map((c) => c.name)).toEqual(["Macintosh HD", "Users"]);
    expect(sub.children.some((c) => c.kind === "smaller")).toBe(true);
    const files = data(await space.diskSpaceLargestFiles(H, id));
    expect(files).toHaveLength(50);
    expect(files[0]?.bytes).toBeGreaterThanOrEqual(files[1]?.bytes ?? 0);
  });

  it("runs one scan at a time and keeps the last report on cancel", async () => {
    const { space, advance } = setup();
    await space.diskSpaceStart(H, "/", []);
    advance(MOCK_SCAN_MS);
    const first = data(await space.diskSpaceReport(H))?.id;
    await space.diskSpaceStart(H, "/", []);
    expect((await space.diskSpaceStart(H, "/", [])).status).toBe("error");
    await space.diskSpaceCancel(H);
    expect(data(await space.diskSpaceStatus(H)).phase).toBe("cancelled");
    expect(data(await space.diskSpaceReport(H))?.id).toBe(first);
  });

  it("fails a scan whose volume disconnects", async () => {
    const { space, advance } = setup(["disk-space-eject"]);
    await space.diskSpaceStart(H, "/Volumes/SanDisk Extreme", []);
    advance(MOCK_SCAN_MS);
    const status = data(await space.diskSpaceStatus(H));
    expect(status.phase).toBe("failed");
    expect(status.error).toContain("disconnected");
    expect(data(await space.diskSpaceReport(H))).toBeNull();
  });

  it("scans a Linux host's mounts, named by mount point, nothing protected", async () => {
    const { space, advance } = setup(["linux"]);
    const volumes = data(await space.diskSpaceVolumes(H));
    expect(volumes.map((v) => [v.name, v.is_boot])).toEqual([
      ["/", true],
      ["/boot", false],
      ["/boot/efi", false],
    ]);
    expect(volumes.flatMap((v) => v.protected)).toEqual([]);
    expect(volumes[0]?.used_bytes).toBeCloseTo(141e9, -6);
    const id = data(await space.diskSpaceStart(H, "/", [])).report_id ?? -1;
    advance(MOCK_SCAN_MS);
    const report = data(await space.diskSpaceReport(H));
    expect(report?.unreadable_paths).toEqual([]);
    expect(report?.volumes_bytes).toBe(0);
    const root = data(await space.diskSpaceSubtree(H, id, null));
    const varDir = root.children.find((c) => c.name === "var");
    const sub = data(await space.diskSpaceSubtree(H, id, varDir?.id ?? null));
    const lib = sub.children.find((c) => c.name === "lib");
    expect(
      data(
        await space.diskSpacePath(H, id, { kind: "node", id: lib?.id ?? -1 })
      )
    ).toBe("/var/lib");
  });

  it("moves what a Linux account can't read into Other, and says whose it is", async () => {
    const scan = async (scenarios: ScenarioName[]) => {
      const { space, advance } = setup(["linux", ...scenarios]);
      const id = data(await space.diskSpaceStart(H, "/", [])).report_id ?? -1;
      advance(MOCK_SCAN_MS);
      const report = data(await space.diskSpaceReport(H));
      if (!report) throw new Error("no report");
      return { report, root: data(await space.diskSpaceSubtree(H, id, null)) };
    };
    const open = await scan([]);
    expect(open.report.unreadable).toBe(0);
    expect(open.report.visibility).toEqual({
      account: "riley",
      denied: 0,
      hidden: [],
      sudo: "available",
    });

    const { report, root } = await scan(["disk-space-hidden"]);
    // The volume holds the same data; less of it could be read.
    expect(report.used_bytes).toBe(open.report.used_bytes);
    expect(report.other_bytes).toBeGreaterThan(38e9);
    expect(report.unreadable).toBe(35);
    expect(report.unreadable_paths).toContain("home/ci");
    expect(report.visibility).toMatchObject({
      account: "riley",
      denied: 35,
      sudo: "available",
    });
    expect(report.visibility?.hidden.slice(0, 2)).toEqual([
      { path: "/home/ci", owner: "ci" },
      { path: "/root", owner: "root" },
    ]);
    // A folder that couldn't be read is in the tree with nothing in it.
    expect(root.children.map((c) => c.name)).not.toContain("root");
  });

  it("marks cache folders, and says nothing of a cache for what isn't a folder", async () => {
    const { space, advance } = setup();
    const id = data(await space.diskSpaceStart(H, "/", [])).report_id ?? -1;
    advance(MOCK_SCAN_MS);
    let at = data(await space.diskSpaceSubtree(H, id, null));
    for (const c of at.children)
      expect(c.cache).toBe(c.kind === "folder" ? false : null);
    for (const name of ["Users", "riley", "Projects", "statglass"]) {
      const next = at.children.find((c) => c.name === name);
      at = data(await space.diskSpaceSubtree(H, id, next?.id ?? -1));
    }
    const caches = at.children.filter((c) => c.cache).map((c) => c.name);
    expect(caches).toEqual(["target"]);
  });

  it("is unavailable in the App Store edition", async () => {
    const { space } = setup(["appstore"]);
    expect((await space.diskSpaceVolumes(H)).status).toBe("error");
    expect((await space.diskSpaceStart(H, "/", [])).status).toBe("error");
  });
});
