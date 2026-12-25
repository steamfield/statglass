/**
 * The wording for folders a scan's account had no permission to read (D-170).
 * Their space ends up in Other, so the report names them there. Nothing here
 * states a size: none was measured.
 */
import type { SpaceReport, SpaceVisibility } from "@core/generated/types";

/** How many folders `otherHint` names before it counts the rest. */
const NAMED_IN_HINT = 2;

const folderCount = (n: number) => `${n} ${n === 1 ? "folder" : "folders"}`;

/** Who scanned and what they couldn't read, or null when nothing was denied. */
function deniedTo(report: SpaceReport): SpaceVisibility | null {
  const { visibility } = report;
  return visibility && visibility.denied > 0 ? visibility : null;
}

/** Whether root made this report, through sudo. */
export const scannedWithSudo = (report: SpaceReport): boolean =>
  report.visibility?.sudo === "used";

/** Whether root would read folders this report's account couldn't. */
export const sudoWouldHelp = (report: SpaceReport): boolean =>
  deniedTo(report)?.sudo === "available";

/**
 * The denied folders as a part of the summary note: "35 folders riley can't
 * read, including /home/ci". Null when the account could read every folder,
 * or the host doesn't say who scanned.
 */
export function hiddenNote(report: SpaceReport): string | null {
  const visibility = deniedTo(report);
  if (!visibility) return null;
  const { account, denied, hidden } = visibility;
  const first = hidden[0]?.path;
  if (first === undefined)
    return `${folderCount(denied)} ${account} can't read`;
  return denied === 1
    ? `${first}, which ${account} can't read`
    : `${folderCount(denied)} ${account} can't read, including ${first}`;
}

/**
 * What Other includes, for its row and tile: "Includes /home/ci, /root and 33
 * more folders riley can't read". Null when `hiddenNote` is.
 */
export function otherHint(report: SpaceReport): string | null {
  const visibility = deniedTo(report);
  if (!visibility) return null;
  const { account, denied, hidden } = visibility;
  const named = hidden.slice(0, NAMED_IN_HINT).map((folder) => folder.path);
  const unnamed = denied - named.length;
  if (named.length === 0)
    return `Includes ${folderCount(denied)} ${account} can't read`;
  if (unnamed <= 0)
    return `Includes ${named.join(" and ")}, which ${account} can't read`;
  const more = `${unnamed} more ${unnamed === 1 ? "folder" : "folders"}`;
  return `Includes ${named.join(", ")} and ${more} ${account} can't read`;
}

/**
 * The lines behind "Skipped folders": the denied folders with their owners,
 * or the unreadable paths when the report names no denied folder. `more`
 * counts the unreadable folders that aren't listed.
 */
export function unreadableFolders(report: SpaceReport): {
  listed: string[];
  more: number;
} {
  const hidden = deniedTo(report)?.hidden ?? [];
  const listed =
    hidden.length > 0
      ? hidden.map(({ path, owner }) =>
          owner === null ? path : `${path}, owned by ${owner}`
        )
      : report.unreadable_paths.map((path) => `Could not read /${path}`);
  return { listed, more: Math.max(0, report.unreadable - listed.length) };
}
