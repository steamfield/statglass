/** The completed volume's checkout candidates and measured output folders. */
import { formatBytes } from "@core/format";
import type {
  DeveloperFiles,
  DeveloperLocation,
  SpaceReport,
} from "@core/generated/types";
import { unwrap } from "@core/transport";
import { ChevronDown, ChevronRight } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import {
  columnHelper,
  DataTable,
  DataTableHead,
  gap,
  useDataTable,
} from "~/components/data-table";
import { InlineMessage } from "~/components/inline-message";
import { Button } from "~/components/ui/button";
import { Table, TableCell, TableHeader, TableRow } from "~/components/ui/table";
import { spaceErrorText } from "~/hooks/use-disk-space";
import { useUnits } from "~/hooks/use-units";
import { useTransport } from "~/lib/transport-context";
import { cn } from "~/lib/utils";
import { useHostId } from "~/stores/host-store";
import type { TableSort } from "../_hooks/use-space-navigation";

import { stamp } from "./folder-change";

function measured(row: DeveloperLocation, summary: DeveloperFiles) {
  const size =
    row.builds === null || row.dependencies === null
      ? null
      : row.builds + row.dependencies;
  const before =
    row.complete && !summary.truncated && summary.previous_ms !== null
      ? row.previous_bytes
      : null;
  const change = before === null || size === null ? null : size - before;
  return { ...row, size, before, change };
}
type Measured = ReturnType<typeof measured>;
const helper = columnHelper<Measured>();
const category = "[@container(max-width:600px)]:hidden";
const columns = helper.columns([
  helper.accessor("path", {
    header: "Location",
    sortFn: "text",
    meta: { align: "left" },
  }),
  helper.accessor((row) => gap(row.builds), {
    id: "builds",
    header: "Builds",
    meta: { align: "right", className: category },
  }),
  helper.accessor((row) => gap(row.dependencies), {
    id: "dependencies",
    header: "Dependencies",
    meta: { align: "right", className: category },
  }),
  helper.accessor((row) => gap(row.size), {
    id: "size",
    header: "Size",
    meta: { align: "right" },
  }),
  helper.accessor((row) => gap(row.change), {
    id: "change",
    header: "Change",
    meta: { align: "right" },
  }),
]);
const firstColumns = columns.slice(0, -1);
const rowId = (row: Measured) => row.path;

function coverage(summary: DeveloperFiles) {
  if (summary.truncated)
    return "Partial results. The scan reached the developer folder limit. Can’t compare scans.";
  if (summary.partial)
    return "Partial results. Some locations couldn’t be measured. Only complete locations can be compared.";
  return summary.previous_ms === null
    ? "No earlier scan with the same scope."
    : null;
}

/** Keep folder handles bound to the report that produced them. */
export function DeveloperTable({
  summary,
  report,
  sort,
}: {
  summary: DeveloperFiles;
  report: SpaceReport;
  sort: TableSort;
}) {
  const transport = useTransport();
  const host = useHostId();
  const rows = useMemo(
    () => summary.rows.map((row) => measured(row, summary)),
    [summary]
  );
  const compared = summary.previous_ms !== null;
  const data = useDataTable({
    data: rows,
    columns: compared ? columns : firstColumns,
    getRowId: rowId,
    ...sort,
    sorting:
      !compared && sort.sorting[0]?.id === "change"
        ? [{ id: "size", desc: true }]
        : sort.sorting,
  });
  const [error, setError] = useState<string | null>(null);
  const sequence = useRef(0);
  async function reveal(handle: number) {
    const request = ++sequence.current;
    setError(null);
    try {
      await unwrap(
        transport.diskSpaceRevealDeveloperFolder(host, report.id, handle)
      );
    } catch (cause) {
      if (sequence.current === request) setError(spaceErrorText(cause));
    }
  }
  return (
    <>
      <p className="figures text-fg-subtle text-small">
        {report.volume.name} ·{" "}
        {summary.previous_ms !== null && `${stamp(summary.previous_ms)} → `}
        {report.finished_ms === null
          ? "Scan complete"
          : stamp(report.finished_ms)}
        {report.skipped.length > 0 && ` · Skipped ${report.skipped.join(", ")}`}
      </p>
      {coverage(summary) && (
        <InlineMessage tone="status">{coverage(summary)}</InlineMessage>
      )}
      {error && (
        <InlineMessage tone="error">
          {error}{" "}
          <button
            type="button"
            className="underline"
            onClick={() => setError(null)}
          >
            Dismiss
          </button>
        </InlineMessage>
      )}
      <div className="@container min-w-0 overflow-x-auto">
        <Table
          aria-label="Developer files"
          className="[&_th]:whitespace-nowrap"
        >
          <TableHeader>
            <DataTableHead table={data.table} />
          </TableHeader>
          <DataTable
            table={data.table}
            rows={data.rows}
            empty="No project builds or dependencies found in the measured locations. StatGlass checks target, .next and node_modules."
            renderRow={({ original }) => (
              <LocationRow row={original} reveal={reveal} compared={compared} />
            )}
          />
        </Table>
      </div>
      <InlineMessage tone="note">
        Checkout candidates are grouped by path.{" "}
        {summary.shared_excluded && "Shared hard links excluded. "}Allocated
        sizes can differ from space freed because clones and snapshots share
        storage.
      </InlineMessage>
    </>
  );
}

function LocationRow({
  row,
  reveal,
  compared,
}: {
  row: Measured;
  reveal: (handle: number) => void;
  compared: boolean;
}) {
  const [open, setOpen] = useState(false);
  const units = useUnits().bytes;
  const size = (bytes: number | null) => {
    if (row.complete || bytes === null) return formatBytes(bytes, { units });
    return bytes > 0 ? `≥ ${formatBytes(bytes, { units })}` : "—";
  };
  const Icon = open ? ChevronDown : ChevronRight;
  const name = row.checkout
    ? row.path.split("/").at(-1) || row.path
    : "Other locations";
  const cell = "figures whitespace-nowrap text-right";
  return (
    <>
      <TableRow data-hint={JSON.stringify(["location", row.path])}>
        <TableCell className="w-full min-w-32 max-w-0">
          <button
            type="button"
            aria-expanded={open}
            className="flex w-full items-center gap-1 text-left"
            onClick={() => setOpen(!open)}
          >
            <Icon aria-hidden className="size-3.5 shrink-0 text-fg-subtle" />
            <span className="min-w-0">
              <span className="block truncate font-medium">{name}</span>
              <span
                className="block truncate text-muted-foreground"
                title={row.path}
              >
                {row.path}
              </span>
            </span>
          </button>
          {!row.complete && (
            <span className="text-muted-foreground">Partial measurement</span>
          )}
        </TableCell>
        <TableCell className={cn(cell, category)}>{size(row.builds)}</TableCell>
        <TableCell className={cn(cell, category)}>
          {size(row.dependencies)}
        </TableCell>
        <TableCell className={cell}>{size(row.size)}</TableCell>
        {compared && (
          <TableCell className={cell}>
            {row.change === null
              ? "Can’t compare"
              : `${row.change > 0 ? "+" : row.change < 0 ? "−" : ""}${size(Math.abs(row.change))}`}
          </TableCell>
        )}
      </TableRow>
      {open && (
        <TableRow>
          <TableCell colSpan={compared ? 5 : 4}>
            <div className="flex flex-col gap-2 pl-5">
              <p className="figures hidden [@container(max-width:600px)]:block">
                Builds {size(row.builds)} · Dependencies{" "}
                {size(row.dependencies)}
              </p>
              {compared && (
                <p className="figures text-fg-subtle">
                  {row.change === null
                    ? "No matching complete measurement for these folders."
                    : `${size(row.before)} → ${size(row.size)}`}
                </p>
              )}
              {row.folders.map((folder) => (
                <div
                  key={folder.handle}
                  className="flex flex-wrap items-center gap-3"
                >
                  <span className="min-w-0 flex-1 break-all [@container(max-width:600px)]:flex-none [@container(max-width:600px)]:basis-full">
                    {folder.path}
                  </span>
                  <span className="figures whitespace-nowrap text-fg-subtle">
                    {folder.dependencies ? "Dependencies" : "Build"} ·{" "}
                    {size(folder.bytes)}
                  </span>
                  <Button
                    variant="outline"
                    size="sm"
                    aria-label={`Reveal ${folder.path} in Finder`}
                    onClick={() => reveal(folder.handle)}
                  >
                    Reveal in Finder
                  </Button>
                </div>
              ))}
            </div>
          </TableCell>
        </TableRow>
      )}
    </>
  );
}
