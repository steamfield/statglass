import type { MockTransport } from "./contracts";
import type { Scan } from "./disk-space";
import { MOCK_HOST_ID } from "./fixtures";
import { fail, ok } from "./protocol";
export type LocalReports = Pick<
  MockTransport,
  | "diskSpaceLocate"
  | "diskSpaceDeveloperFiles"
  | "diskSpaceRevealDeveloperFolder"
  | "diskSpaceForgetComparison"
>;
const gone = fail({
  kind: "disk_space",
  message: "This report is no longer available. Scan again.",
});
function locate(
  scan: Scan,
  parts: string[],
  largest: number | null,
  previous: number | null,
  now: number
) {
  const parent = largest === null ? null : scan.largest(now)[largest]?.parent;
  if (parent === undefined) return gone;
  const names = parent === null ? parts : parent.split("/").filter(Boolean);
  let current = scan.root;
  let exact = true;
  for (const name of names) {
    const next = scan
      .breakdown(current, 1)
      .find((n) => n.name === name && n.openable);
    const child = next?.id == null ? null : scan.byId.get(next.id);
    if (!child) {
      exact = false;
      break;
    }
    current = child;
  }
  const bytes = scan.measured(current, 1).bytes;
  return ok({
    node: current === scan.root ? null : current.id,
    exact,
    previous_ms: previous,
    current_bytes: bytes,
    previous_bytes: previous === null ? null : bytes,
  });
}
export function localReports(
  appstore: boolean,
  now: () => number,
  current: () => Scan | null,
  lastId: () => number
): LocalReports {
  let forgetThrough = -1;
  const prior = (scan: Scan) =>
    scan.id <= forgetThrough + 1 ? null : scan.previous;
  return {
    diskSpaceLocate: async (host, id, parts, largest) => {
      const report = current();
      if (appstore || host !== MOCK_HOST_ID || report?.id !== id) return gone;
      return locate(report, parts, largest, prior(report), now());
    },
    diskSpaceDeveloperFiles: async (host, id) => {
      const report = current();
      if (appstore || host !== MOCK_HOST_ID || report?.id !== id) return gone;
      return ok(developerFixture(report.root, prior(report)));
    },
    diskSpaceRevealDeveloperFolder: async (host, id, handle) => {
      const report = current();
      if (appstore || host !== MOCK_HOST_ID || report?.id !== id) return gone;
      return developerFixture(report.root, prior(report)).rows.some((row) =>
        row.folders.some((folder) => folder.handle === handle)
      )
        ? ok(null)
        : gone;
    },
    diskSpaceForgetComparison: async (host) => {
      if (appstore || host !== MOCK_HOST_ID) return gone;
      forgetThrough = lastId();
      return ok(null);
    },
  };
}

import type { DeveloperFiles } from "@core/generated/types";
import { type Node, nodes } from "./disk-space-tree";

function size(node: Node): number {
  return node.kind === "folder"
    ? node.kids.reduce((sum, kid) => sum + size(kid), 0)
    : node.bytes;
}

/** Project folders in the synthetic volume, including their generated files. */
function developerFixture(
  root: Node,
  previous_ms: number | null
): DeveloperFiles {
  const rows: DeveloperFiles["rows"] = [];
  for (const node of nodes(root)) {
    if (node.parent?.name !== "Projects") continue;
    const folders = node.kids
      .filter((n) => n.name === "target" || n.name === "node_modules")
      .map((n) => ({
        handle: n.id,
        path: `/${n.rel}`,
        bytes: size(n),
        dependencies: n.name === "node_modules",
      }));
    if (!folders.length) continue;
    const builds = folders.find((f) => !f.dependencies)?.bytes ?? 0;
    const dependencies = folders.find((f) => f.dependencies)?.bytes ?? 0;
    rows.push({
      path: `/${node.rel}`,
      checkout: true,
      builds,
      dependencies,
      complete: true,
      previous_bytes: previous_ms === null ? null : builds + dependencies,
      folders,
    });
  }
  return {
    rows,
    previous_ms,
    partial: false,
    truncated: false,
    shared_excluded: false,
  };
}
