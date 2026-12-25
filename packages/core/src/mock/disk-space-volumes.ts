/**
 * The volumes each mock host can scan for a space report: the Mac's boot
 * volume and an external drive, or, in the `linux` scenario, linux-tailscale's
 * mounts as `linux/space.rs` lists them from `/proc/self/mountinfo` (D-117):
 * the mount point is the name, nothing is protected, and "/" is the boot
 * volume. Sizes match the `disk.*` series in `mock/linux.ts`.
 */
import type {
  SpaceHiddenFolder,
  SpaceVisibility,
  SpaceVolume,
} from "@core/generated/types";
import {
  BOOT_PROTECTED,
  BOOT_SIBLINGS,
  BOOT_TOTAL,
  BOOT_TREE,
  BOOT_UNATTRIBUTED,
  cacheFolder,
  EXTERNAL_TOTAL,
  EXTERNAL_TREE,
  EXTERNAL_UNATTRIBUTED,
  type FolderSpec,
  type SpaceSpec,
  UNREADABLE,
} from "./disk-space-fixture";
import { sum } from "./disk-space-tree";
import type { ScenarioName } from "./fixtures";

/** A scannable volume and what its scan finds. */
export interface MockVolume {
  volume: SpaceVolume;
  /** Everything on the volume, whoever may read it. */
  tree: SpaceSpec;
  /** Folders of `tree` the scan's account can't read, relative to the root. */
  denied: readonly string[];
  /** Other volumes in the same container (APFS only). */
  siblings: readonly { label: string; bytes: number }[];
  /** Folders the walk could not read: how many, and the first few. */
  unreadable: { count: number; paths: readonly string[] };
  /** Who scanned and what they may not read (D-170); null on a Mac. */
  visibility: SpaceVisibility | null;
}

const HOME = "Users/riley";
const GB = 1e9;
const NONE = { count: 0, paths: [] } as const;

const d = (name: string, kids: SpaceSpec[]): FolderSpec => ({
  t: "dir",
  name,
  kids,
});
const l = (
  name: string,
  gb: number,
  files?: readonly string[]
): FolderSpec => ({
  t: "leaf",
  name,
  bytes: gb * GB,
  ...(files && { files }),
});
const f = (name: string, gb: number): SpaceSpec => ({
  t: "file",
  name,
  bytes: gb * GB,
});
const s = (gb: number, count: number): SpaceSpec => ({
  t: "smaller",
  bytes: gb * GB,
  count,
});

/** linux-tailscale's root btrfs with these home folders: containers and Postgres. */
const linuxRootTree = (homes: SpaceSpec[]) =>
  d("/", [
    d("var", [
      d("lib", [
        d("docker", [
          l("overlay2", 31.4, ["opendata-worker.layer", "postgres.layer"]),
          l("volumes", 12.6, ["opendata-pg.data", "jellyfin-config.data"]),
        ]),
        l("pgsql", 21.8, ["16384.1", "16384", "000000010000002A00000041"]),
        l("jellyfin", 4.2, ["library.db", "transcodes.bin"]),
        s(1.3, 64),
      ]),
      l("log", 2.4, ["journal.archive", "messages", "dnf.log"]),
      l("cache", 3.1, ["dnf-metadata.solv", "libdnf5.cache"]),
    ]),
    d("home", homes),
    d("usr", [l("lib", 4.8), l("lib64", 1.9), l("share", 2.3), l("bin", 0.6)]),
    d("opt", [l("jellyfin", 0.9)]),
    l("root", 0.3),
    s(0.2, 18),
  ]);

/** What riley's home holds on every version of the volume. */
const RILEY_HOME = [
  l("projects", 6.2, ["census.parquet", "node_modules.tar"]),
  l(".cache", 2.9),
  s(0.4, 31),
];

/** riley is the only person on the host, with a media library. */
const LINUX_ROOT_TREE = linuxRootTree([
  d("riley", [
    l("media", 38.6, ["concert-2025.mkv", "lectures.mkv", "family.mp4"]),
    ...RILEY_HOME,
  ]),
]);

/** A CI account's Rust build output, 38.6 GB like the media library it replaces. */
const CI_BUILD_CACHE = cacheFolder(
  d("sg-target", [
    d("debug", [
      l("deps", 15.2, [
        "libstatglass_engine-7c1e0b5290ad41f3.rlib",
        "libtauri-2f9ad0c4e81b6d57.rlib",
        "statglass-91be6d3a0c47f528",
      ]),
      l("incremental", 6.8, ["dep-graph.bin", "query-cache.bin"]),
      l("build", 2.1, ["libsqlite3.a", "libring_core.a"]),
    ]),
    d("release", [
      l("deps", 11.9, [
        "statglass-4e02c9d7b16fa835",
        "libstatglass_store-d85f3b7a20c9e614.rlib",
      ]),
      l("build", 2.6, ["libsqlite3.a", "libring_core.a"]),
    ]),
  ])
);

/** The same volume shared with the CI account. */
const LINUX_SHARED_ROOT_TREE = linuxRootTree([
  d("ci", [d(".cache", [CI_BUILD_CACHE])]),
  d("riley", RILEY_HOME),
]);

/** A scan as riley, who has sudo and met no folder it couldn't read. */
const READS_EVERYTHING: SpaceVisibility = {
  account: "riley",
  denied: 0,
  hidden: [],
  sudo: "available",
};

/**
 * Folders on the shared volume riley can't read, ranked like Rust's list:
 * accounts' homes, root's home, then the folders nearest the root. The system
 * folders hold next to nothing, so the tree counts them in its "smaller items".
 */
const HIDDEN_FROM_RILEY: SpaceHiddenFolder[] = [
  { path: "/home/ci", owner: "ci" },
  { path: "/root", owner: "root" },
  { path: "/etc/audit", owner: "root" },
  { path: "/etc/sudoers.d", owner: "root" },
  { path: "/etc/ssh/sshd_config.d", owner: "root" },
  { path: "/var/cache/ldconfig", owner: "root" },
  { path: "/var/lib/NetworkManager", owner: "root" },
  { path: "/var/lib/private", owner: "root" },
  { path: "/var/log/audit", owner: "root" },
];

/** Every folder riley can't read, the unnamed small ones included. */
const HIDDEN_COUNT = 35;

const hiddenPaths = HIDDEN_FROM_RILEY.map((folder) => folder.path.slice(1));

/** What a scan of the shared volume as riley, without sudo, leaves out. */
const SCANNED_AS_RILEY: Pick<
  MockVolume,
  "denied" | "unreadable" | "visibility"
> = {
  denied: hiddenPaths,
  // Rust lists these in walk order, not by rank.
  unreadable: { count: HIDDEN_COUNT, paths: [...hiddenPaths].sort() },
  visibility: {
    ...READS_EVERYTHING,
    denied: HIDDEN_COUNT,
    hidden: HIDDEN_FROM_RILEY,
  },
};

const LINUX_BOOT_TREE = d("/boot", [
  f("initramfs-6.17.12-400.asahi.fc41.aarch64+16k.img", 0.11),
  f("initramfs-6.16.9-400.asahi.fc41.aarch64+16k.img", 0.1),
  f("vmlinuz-6.17.12-400.asahi.fc41.aarch64+16k", 0.017),
  f("vmlinuz-6.16.9-400.asahi.fc41.aarch64+16k", 0.016),
  l("loader", 0.01),
  s(0.03, 42),
]);

const LINUX_EFI_TREE = d("/boot/efi", [
  l("EFI", 0.06, ["shimaa64.efi", "grubaa64.efi", "mmaa64.efi"]),
  s(0.002, 6),
]);

/** A Linux mount: used is the files plus what the filesystem keeps itself. */
function linux(
  mount: string,
  tree: SpaceSpec,
  totalGb: number,
  metadataGb: number
): MockVolume {
  return {
    volume: {
      mount,
      name: mount,
      is_boot: mount === "/",
      used_bytes: sum(tree, new Set()) + metadataGb * GB,
      total_bytes: totalGb * GB,
      protected: [],
    },
    tree,
    denied: [],
    siblings: [],
    unreadable: NONE,
    visibility: READS_EVERYTHING,
  };
}

function mac(scenarios: readonly ScenarioName[]): MockVolume[] {
  const siblings = BOOT_SIBLINGS.reduce((a, x) => a + x.bytes, 0);
  const boot: MockVolume = {
    volume: {
      mount: "/",
      name: "Macintosh HD",
      is_boot: true,
      used_bytes: sum(BOOT_TREE, new Set()) + siblings + BOOT_UNATTRIBUTED,
      total_bytes: BOOT_TOTAL,
      protected: BOOT_PROTECTED.map(([rel, label]) => ({
        key: `${HOME}/${rel}`,
        label,
      })),
    },
    tree: BOOT_TREE,
    denied: [],
    siblings: BOOT_SIBLINGS,
    unreadable: { count: 312, paths: UNREADABLE },
    visibility: null,
  };
  const external: MockVolume = {
    volume: {
      mount: "/Volumes/SanDisk Extreme",
      name: "SanDisk Extreme",
      is_boot: false,
      used_bytes: sum(EXTERNAL_TREE, new Set()) + EXTERNAL_UNATTRIBUTED,
      total_bytes: EXTERNAL_TOTAL,
      protected: [],
    },
    tree: EXTERNAL_TREE,
    denied: [],
    siblings: [],
    unreadable: NONE,
    visibility: null,
  };
  return scenarios.includes("disk-space-boot-only") ? [boot] : [boot, external];
}

/** The Linux root: 141 GB used of 155 GB, as the `disk.*` series say. */
function linuxRoot(scenarios: readonly ScenarioName[]): MockVolume {
  if (!scenarios.includes("disk-space-hidden"))
    return linux("/", LINUX_ROOT_TREE, 155, 5.1);
  return {
    ...linux("/", LINUX_SHARED_ROOT_TREE, 155, 5.1),
    ...SCANNED_AS_RILEY,
  };
}

/** The volumes this host can scan, the boot volume first. */
export function mockVolumes(scenarios: readonly ScenarioName[]): MockVolume[] {
  if (!scenarios.includes("linux")) return mac(scenarios);
  return [
    linuxRoot(scenarios),
    linux("/boot", LINUX_BOOT_TREE, 1.0, 0.097),
    linux("/boot/efi", LINUX_EFI_TREE, 0.5, 0.008),
  ];
}
