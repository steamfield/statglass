import { bytesParts, formatBytes, formatSpan, MISSING } from "@core/format";
import type { SpaceReport, SpaceScanStatus } from "@core/generated/types";
import { ChevronRight } from "lucide-react";
import type { ComponentProps } from "react";
import { Button } from "~/components/ui/button";
import { useHostNoun } from "~/hooks/use-host-record";
import { useNow } from "~/hooks/use-now";
import { agoLabel } from "~/lib/time-ago";
import { MeterTrack } from "~/widgets/meter-track";
import { StatList } from "~/widgets/stat-list";
import { hiddenNote, unreadableFolders } from "../_lib/hidden";
import { elapsedLabel, itemsLabel, middleTruncate } from "../_lib/space";

/**
 * A running scan (plan "Core action and feedback", item 4): bytes measured
 * against used space, labelled "about" because unattributed space can stop
 * it short of 100%, then items, time and the folder being read.
 */
export function SpaceProgress({
  status,
  onCancel,
}: {
  status: SpaceScanStatus;
  onCancel: () => void;
}) {
  const used = status.used_bytes ?? 0;
  const fraction = used > 0 ? (status.measured_bytes ?? 0) / used : null;
  const pct = Math.min(99, Math.floor((fraction ?? 0) * 100));
  return (
    <div role="status" className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
        <p className="figures text-body text-foreground">
          Scanning · about {pct}% measured
          <span className="text-fg-subtle">
            {" · "}
            {itemsLabel(status.items)} · {elapsedLabel(status.elapsed_ms)}
          </span>
        </p>
        <Button size="sm" variant="outline" onClick={onCancel}>
          Cancel
        </Button>
      </div>
      <MeterTrack fraction={fraction} fill="var(--color-disk)" height="h-1.5" />
      <p className="flex min-w-0 flex-wrap justify-between gap-x-6 gap-y-1 text-label text-muted-foreground">
        <span className="min-w-0 truncate" title={status.current ?? ""}>
          Reading {middleTruncate(`/${status.current ?? ""}`, 72)}
        </span>
        <span>
          StatGlass shows as a top disk reader in Processes while it scans.
        </span>
      </p>
    </div>
  );
}

/**
 * The finished report's figures (plan "The finished report", item 1). The
 * swatches are the treemap's key: files are the Disk ramp, other volumes the
 * track, and Other the gap hatch.
 */
export function SpaceSummary({
  report,
  ...buttons
}: { report: SpaceReport } & ComponentProps<typeof ScanButtons>) {
  const now = useNow(30_000);
  const used = bytesParts(report.used_bytes ?? 0);
  const items = [
    {
      label: "In files",
      value: formatBytes(report.files_bytes),
      swatch: 3 as const,
    },
    ...((report.volumes_bytes ?? 0) > 0
      ? [
          {
            label: "Other volumes",
            value: formatBytes(report.volumes_bytes),
            swatch: "track" as const,
          },
        ]
      : []),
    {
      label: "Other",
      value:
        report.other_bytes === null ? MISSING : formatBytes(report.other_bytes),
      swatch: "hatch" as const,
    },
    {
      label: "Scanned",
      value: agoLabel(now, report.finished_ms),
      secondary: scanLabel(report),
    },
  ];
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <StatList
          accent="disk"
          hero={{
            label: "Used",
            value: used.value,
            unit: `${used.unit} / ${formatBytes(report.volume.total_bytes)}`,
          }}
          items={items}
        />
        <ScanButtons report={report} {...buttons} />
      </div>
      <SpaceNotes report={report} />
    </div>
  );
}

const scannedWithSudo = (report: SpaceReport) =>
  report.visibility?.sudo === "used";

/** How the scan went: "8.0 s · 1.2 M items · with sudo". */
function scanLabel(report: SpaceReport): string {
  const parts = [formatSpan(report.duration_ms), itemsLabel(report.items)];
  if (scannedWithSudo(report)) parts.push("with sudo");
  return parts.join(" · ");
}

/** Whether root would read folders this report's account couldn't (D-170). */
function sudoWouldHelp({ visibility }: SpaceReport): boolean {
  return visibility?.sudo === "available" && visibility.denied > 0;
}

/**
 * Starts the next scan of this volume. The button that starts a sudo scan
 * says so while the host connects: "Scan with sudo" on an ordinary report,
 * "Scan again" on a sudo one.
 */
function ScanButtons({
  report,
  onRescan,
  onSudo,
  busy,
  connecting = false,
}: {
  report: SpaceReport;
  onRescan: () => void;
  onSudo?: () => void;
  /** A scan is starting, connecting or running, so none can start. */
  busy: boolean;
  /** A sudo scan is waiting for its host. */
  connecting?: boolean;
}) {
  return (
    <div className="flex flex-wrap gap-2">
      {onSudo && sudoWouldHelp(report) && (
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          title="Runs StatGlass's agent once as root over SSH. It reads file sizes and changes nothing on the host."
          onClick={onSudo}
        >
          {connecting ? "Connecting…" : "Scan with sudo"}
        </Button>
      )}
      <Button size="sm" variant="outline" disabled={busy} onClick={onRescan}>
        {connecting && scannedWithSudo(report) ? "Connecting…" : "Scan again"}
      </Button>
    </div>
  );
}

/** What Other holds, and the folders behind it. */
function SpaceNotes({ report }: { report: SpaceReport }) {
  const mac = useHostNoun() === "Mac";
  const parts = ["snapshots", mac ? "APFS metadata" : "filesystem metadata"];
  if (report.skipped.length > 0)
    parts.push(
      report.skipped.length === 1
        ? "1 location protected by macOS"
        : `${report.skipped.length} locations protected by macOS`
    );
  const hidden = hiddenNote(report);
  if (hidden) parts.push(hidden);
  // Folders that vanished during the scan or failed for another reason.
  const failed = report.unreadable - (report.visibility?.denied ?? 0);
  if (failed > 0)
    parts.push(
      failed === 1
        ? "1 folder that could not be read"
        : `${failed} folders that could not be read`
    );
  const last = parts.pop();
  const unreadable = unreadableFolders(report);
  return (
    <div className="flex flex-col gap-1 text-label text-muted-foreground">
      <p className="break-words">
        Other is used space no file accounts for: {parts.join(", ")} and {last}.
        {report.truncated &&
          " Very deep folders are summarized; every total is still complete."}
      </p>
      {(report.skipped.length > 0 || report.unreadable > 0) && (
        <details className="group">
          <summary className="flex w-fit cursor-default list-none items-center gap-1 rounded-chip outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
            <ChevronRight
              aria-hidden
              className="size-3 transition-transform duration-(--motion-fast) group-open:rotate-90"
            />
            Skipped folders
          </summary>
          <ul className="mt-1 flex flex-col gap-0.5 pl-4">
            {report.skipped.length > 0 && (
              <li>Protected by macOS: {report.skipped.join(", ")}</li>
            )}
            {unreadable.listed.map((folder) => (
              <li key={folder} className="truncate" title={folder}>
                {folder}
              </li>
            ))}
            {unreadable.more > 0 && (
              <li>and {unreadable.more} more that could not be read</li>
            )}
          </ul>
        </details>
      )}
    </div>
  );
}
