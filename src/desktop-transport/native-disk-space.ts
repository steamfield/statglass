import type { Transport } from "@core/transport/contracts";
import { commands } from "@desktop/commands";

export function nativeDiskSpace(): Pick<
  Transport,
  | "diskSpaceVolumes"
  | "diskSpaceStart"
  | "diskSpaceStartSudo"
  | "diskSpaceStatus"
  | "diskSpaceCancel"
  | "diskSpaceReport"
  | "diskSpaceSubtree"
  | "diskSpaceLargestFiles"
  | "diskSpaceReveal"
  | "diskSpacePath"
  | "diskSpaceHighlights"
  | "diskSpaceLocate"
  | "diskSpaceDeveloperFiles"
  | "diskSpaceRevealDeveloperFolder"
  | "diskSpaceForgetComparison"
  | "diskSpaceRevealHighlight"
> {
  return {
    diskSpaceVolumes: (host) => commands.diskSpaceVolumes(host),
    diskSpaceStart: (host, volume, include) =>
      commands.diskSpaceStart(host, volume, include),
    diskSpaceStartSudo: (host, volume) =>
      commands.diskSpaceStartSudo(host, volume),
    diskSpaceStatus: (host) => commands.diskSpaceStatus(host),
    diskSpaceCancel: (host) => commands.diskSpaceCancel(host),
    diskSpaceReport: (host) => commands.diskSpaceReport(host),
    diskSpaceSubtree: (host, report, node) =>
      commands.diskSpaceSubtree(host, report, node),
    diskSpaceLargestFiles: (host, report) =>
      commands.diskSpaceLargestFiles(host, report),
    diskSpaceReveal: (report, target) =>
      commands.diskSpaceReveal(report, target),
    diskSpacePath: (host, report, target) =>
      commands.diskSpacePath(host, report, target),
    diskSpaceHighlights: (host) => commands.diskSpaceHighlights(host),
    diskSpaceLocate: commands.diskSpaceLocate,
    diskSpaceDeveloperFiles: commands.diskSpaceDeveloperFiles,
    diskSpaceRevealDeveloperFolder: commands.diskSpaceRevealDeveloperFolder,
    diskSpaceForgetComparison: commands.diskSpaceForgetComparison,
    diskSpaceRevealHighlight: (path) => commands.diskSpaceRevealHighlight(path),
  };
}
