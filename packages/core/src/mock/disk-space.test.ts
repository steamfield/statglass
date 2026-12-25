import {
  type SpaceNode,
  type SpaceSubtree,
  SUDO_REPORT_IDS,
} from "@core/generated/types";
import type { CommandResult } from "@core/transport";
import { describe, expect, it } from "vitest";
import { createMockDiskSpace, MOCK_SCAN_MS, Scan } from "./disk-space";
import { BOOT_UNATTRIBUTED } from "./disk-space-fixture";
import { mockVolumes } from "./disk-space-volumes";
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

const SHARED: ScenarioName[] = ["linux", "disk-space-hidden"];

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

describe("a sudo scan (D-170)", () => {
  const refusal = (message: string) => ({
    status: "error",
    error: { kind: "disk_space", message },
  });
  const BUSY = refusal("a scan is already running");
  const GONE = refusal("this report is no longer available; scan again");

  /** The shared Linux volume with an ordinary report and then a sudo one. */
  async function scannedTwice() {
    const { space, advance } = setup(SHARED);
    const own = data(await space.diskSpaceStart(H, "/", [])).report_id ?? -1;
    advance(MOCK_SCAN_MS);
    const sudo = data(await space.diskSpaceStartSudo(H, "/")).report_id ?? -1;
    advance(MOCK_SCAN_MS);
    return { space, advance, own, sudo };
  }

  type Space = ReturnType<typeof setup>["space"];
  const homes = async (space: Space, id: number) => {
    const root = data(await space.diskSpaceSubtree(H, id, null));
    return named(root.children, "home")?.children.map((c) => c.name);
  };

  it("is refused on this Mac, which stays idle", async () => {
    const { space } = setup();
    expect(await space.diskSpaceStartSudo(H, "/")).toEqual(
      refusal("Only a Linux host can be scanned with sudo")
    );
    expect(data(await space.diskSpaceStatus(H)).phase).toBe("idle");
  });

  it("is refused for a mount that isn't a volume, as an ordinary scan is", async () => {
    const { space } = setup(SHARED);
    const sudo = await space.diskSpaceStartSudo(H, "/nope");
    expect(sudo).toEqual(refusal("/nope is not a volume StatGlass can scan"));
    expect(await space.diskSpaceStart(H, "/nope", [])).toEqual(sudo);
  });

  it("is refused while either kind of scan runs, which goes on", async () => {
    const { space, advance } = setup(SHARED);
    const own = data(await space.diskSpaceStart(H, "/", [])).report_id;
    expect(await space.diskSpaceStartSudo(H, "/")).toEqual(BUSY);
    expect(data(await space.diskSpaceStatus(H))).toMatchObject({
      phase: "scanning",
      report_id: own,
    });
    advance(MOCK_SCAN_MS);
    const sudo = data(await space.diskSpaceStartSudo(H, "/")).report_id;
    expect(await space.diskSpaceStartSudo(H, "/")).toEqual(BUSY);
    expect(data(await space.diskSpaceStatus(H))).toMatchObject({
      phase: "scanning",
      report_id: sudo,
    });
  });

  it("is shown first, and each report id is answered by its own scan", async () => {
    const { space, own, sudo } = await scannedTwice();
    expect([own, sudo]).toEqual([1, SUDO_REPORT_IDS]);
    expect(data(await space.diskSpaceStatus(H))).toMatchObject({
      phase: "done",
      report_id: sudo,
    });
    expect(data(await space.diskSpaceReport(H))).toMatchObject({
      id: sudo,
      unreadable: 0,
      unreadable_paths: [],
      visibility: { account: "root", denied: 0, hidden: [], sudo: "used" },
    });
    expect(await homes(space, own)).toEqual(["riley"]);
    expect(await homes(space, sudo)).toEqual(["ci", "riley"]);
    // Only root's largest files hold the CI account's build output.
    const parents = async (id: number) =>
      data(await space.diskSpaceLargestFiles(H, id)).map((f) => f.parent);
    const inCi = expect.stringMatching(/^home\/ci\//);
    expect(await parents(own)).not.toContainEqual(inCi);
    expect(await parents(sudo)).toContainEqual(inCi);
  });

  it("leaves the reports from before when it is cancelled", async () => {
    const { space, sudo } = await scannedTwice();
    await space.diskSpaceStartSudo(H, "/");
    await space.diskSpaceCancel(H);
    expect(data(await space.diskSpaceStatus(H)).phase).toBe("cancelled");
    expect(data(await space.diskSpaceReport(H))?.id).toBe(sudo);
  });

  it("loses its report to an ordinary scan, and never gives its id out again", async () => {
    const { space, advance, own, sudo } = await scannedTwice();
    const next = data(await space.diskSpaceStart(H, "/", [])).report_id;
    expect(await space.diskSpaceSubtree(H, sudo, null)).toEqual(GONE);
    expect(data(await space.diskSpaceStatus(H)).report_id).toBe(next);
    // The account's own last report is what a cancelled scan would return to.
    expect(data(await space.diskSpaceReport(H))?.id).toBe(own);
    advance(MOCK_SCAN_MS);
    expect(data(await space.diskSpaceReport(H))).toMatchObject({
      id: next,
      visibility: { account: "riley", denied: 35 },
    });
    const later = data(await space.diskSpaceStartSudo(H, "/")).report_id;
    expect(later).toBe(sudo + 1);
  });

  it("loses its report to an ordinary start that is refused", async () => {
    const { space, own, sudo } = await scannedTwice();
    expect((await space.diskSpaceStart(H, "/nope", [])).status).toBe("error");
    expect(await space.diskSpaceSubtree(H, sudo, null)).toEqual(GONE);
    expect(data(await space.diskSpaceReport(H))?.id).toBe(own);
  });

  it("is forgotten with the ordinary one when the session ends", async () => {
    const { space, own, sudo } = await scannedTwice();
    space.endSpaceSession();
    expect(data(await space.diskSpaceStatus(H)).phase).toBe("idle");
    expect(data(await space.diskSpaceReport(H))).toBeNull();
    for (const id of [own, sudo])
      expect(await space.diskSpaceSubtree(H, id, null)).toEqual(GONE);
  });
});
