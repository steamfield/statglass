import type {
  SpaceCrumb,
  SpaceNode,
  SpaceReport,
  SpaceScanStatus,
} from "@core/generated/types";
import { ChevronRight } from "lucide-react";
import { useCallback } from "react";
import { InlineMessage } from "~/components/inline-message";
import { SectionCard } from "~/components/section-card";
import { useIsLocalHost } from "~/hooks/use-is-local-host";
import { useSeriesFocus } from "~/hooks/use-series-focus";
import { cn } from "~/lib/utils";
import {
  fileNotice,
  type ReturnPlace,
  useSpaceNavigation,
} from "../_hooks/use-space-navigation";
import {
  useDeveloperFiles,
  useSpaceItemActions,
  useSpaceLargest,
  useSpaceSubtree,
} from "../_hooks/use-space-report";
import { useTableDestination } from "../_hooks/use-table-destination";
import { otherHint, scannedWithSudo } from "../_lib/hidden";
import { canOpen } from "../_lib/space";
import { ActiveFolderChange } from "./folder-change";
import { SpaceMap } from "./space-map";
import { TableCard, TableMessages, VolumeTables } from "./space-report-tables";
import { SpaceProgress, SpaceSummary } from "./space-summary";
import { SpaceTable } from "./space-table";

/**
 * One volume's report, running or finished: figures, the drillable treemap
 * and the linked table. Remount it (`key`) for a new report so the open
 * folder and finish order start over.
 */
export function SpaceReportView({
  reportId,
  status,
  report,
  busy,
  connecting,
  onRescan,
  restore,
  onNavigate,
  onCancel,
  onVolumes,
}: {
  reportId: number;
  /** The running scan's status; `null` once finished. */
  status: SpaceScanStatus | null;
  report: SpaceReport | null;
  /** A scan is starting, connecting or running, so none can start. */
  busy: boolean;
  /** A sudo scan is waiting for its host. */
  connecting: boolean;
  onRescan: (place: ReturnPlace | null, sudo: boolean) => void;
  restore: ReturnPlace | null;
  onNavigate: () => void;
  onCancel: () => void;
  onVolumes: () => void;
}) {
  const scanning = status !== null;
  const local = useIsLocalHost();
  const nav = useSpaceNavigation(reportId, scanning, restore, onNavigate);
  const { tab, folder, open: go } = nav;
  const { active: hovered, setHovered, clear } = useSeriesFocus();
  const subtree = useSpaceSubtree(reportId, folder, scanning);
  const largest = useSpaceLargest(reportId, tab === "largest" && !!report);
  const developer = useDeveloperFiles(
    tab === "developer" && local && report ? reportId : null
  );
  const actions = useSpaceItemActions(reportId, local);
  const data = subtree.isPlaceholderData ? undefined : subtree.data;
  const ready =
    !subtree.isPlaceholderData &&
    !!{
      contents: data,
      largest: largest.data,
      developer: developer.data,
    }[tab];
  const table = useTableDestination(
    nav.destination,
    ready,
    nav.clearDestination
  );
  const open = useCallback(
    (node: SpaceNode) => {
      if (!canOpen(node)) return;
      clear();
      go(node.id);
    },
    [clear, go]
  );
  const path = data?.path ?? [];
  const hint = report && otherHint(report);
  function rescan(sudo: boolean) {
    nav.cancel();
    onRescan(
      local
        ? {
            tab,
            sorting: nav.sort.sorting,
            parts: path.slice(1).map((c) => c.name),
            anchor: table.anchor(),
          }
        : null,
      sudo
    );
  }
  function jump(index: number) {
    const file = largest.data?.find((f) => f.index === index);
    if (file) void nav.jumpTo(file, table.fileAnchor(index));
  }
  const notice = fileNotice(data, nav.file);
  const up = () => {
    const parent = path.at(-2);
    if (parent) go(parent.id === path[0]?.id ? null : parent.id);
  };
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <SectionCard accent="disk" title="Space" hiddenTitle className="gap-4">
        <ReportOverview
          status={status}
          report={report}
          otherHint={hint}
          onCancel={onCancel}
          rescan={rescan}
          busy={busy}
          connecting={connecting}
          subtree={subtree}
          nav={nav}
          onVolumes={onVolumes}
          hovered={hovered}
          setHovered={setHovered}
          open={open}
        />
      </SectionCard>
      <div
        ref={table.card}
        onFocusCapture={(event) => {
          if (scanning || restore) nav.cancel();
          table.remember(event.target);
        }}
      >
        <TableCard
          tab={tab}
          onTab={nav.select}
          scanning={scanning}
          developer={local && !!report}
          folderName={data?.folder.name ?? "this folder"}
        >
          <TableMessages actions={actions} nav={nav} notice={notice} />
          <VolumeTables
            tab={tab}
            actions={actions}
            nav={nav}
            local={local}
            report={report}
            developer={developer}
            largest={largest}
            jump={jump}
          />
          {tab === "contents" && data && (
            <SpaceTable
              sort={nav.sort}
              rows={data.children}
              total={data.total_bytes ?? 0}
              otherHint={hint}
              hovered={hovered}
              onHover={setHovered}
              onOpen={open}
              onUp={up}
              actions={actions}
            />
          )}
        </TableCard>
      </div>
    </div>
  );
}

function Breadcrumb({
  path,
  onVolumes,
  onCrumb,
}: {
  path: readonly SpaceCrumb[];
  onVolumes: () => void;
  onCrumb: (crumb: SpaceCrumb, index: number) => void;
}) {
  const crumb =
    "rounded-chip px-1 py-0.5 outline-none hover:bg-selected hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring";
  return (
    <nav aria-label="Folder path" className="-mx-1 min-w-0 text-small">
      <ol className="flex min-w-0 flex-wrap items-center gap-y-1 text-fg-subtle">
        <li className="flex items-center">
          <button type="button" className={crumb} onClick={onVolumes}>
            Volumes
          </button>
        </li>
        {path.map((c, i) => {
          const last = i === path.length - 1;
          return (
            <li key={c.id} className="flex min-w-0 items-center">
              <ChevronRight
                aria-hidden
                className="size-3 shrink-0 text-fg-faint"
              />
              {last ? (
                <span
                  aria-current="page"
                  className={cn(
                    "truncate px-1 py-0.5 font-medium text-foreground"
                  )}
                >
                  {c.name}
                </span>
              ) : (
                <button
                  type="button"
                  className={cn(crumb, "truncate")}
                  onClick={() => onCrumb(c, i)}
                >
                  {c.name}
                </button>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

function ReportOverview({
  status,
  report,
  otherHint,
  onCancel,
  rescan,
  busy,
  connecting,
  subtree,
  nav,
  onVolumes,
  hovered,
  setHovered,
  open,
}: {
  status: SpaceScanStatus | null;
  report: SpaceReport | null;
  otherHint: string | null;
  onCancel: () => void;
  rescan: (sudo: boolean) => void;
  busy: boolean;
  connecting: boolean;
  subtree: ReturnType<typeof useSpaceSubtree>;
  nav: ReturnType<typeof useSpaceNavigation>;
  onVolumes: () => void;
  hovered: string | null;
  setHovered: (key: string | null) => void;
  open: (node: SpaceNode) => void;
}) {
  const data = subtree.isPlaceholderData ? undefined : subtree.data;
  const path = data?.path ?? [];
  return (
    <>
      {status ? (
        <SpaceProgress status={status} onCancel={onCancel} />
      ) : (
        report && (
          <SpaceSummary
            report={report}
            // A sudo report is replaced by another: an ordinary scan would
            // hide the folders again.
            onRescan={() => rescan(scannedWithSudo(report))}
            onSudo={() => rescan(true)}
            busy={busy || subtree.isPlaceholderData}
            connecting={connecting}
          />
        )
      )}
      <Breadcrumb
        path={path}
        onVolumes={onVolumes}
        onCrumb={(c, i) => nav.open(i === 0 ? null : c.id)}
      />
      {data && nav.missing && (
        <InlineMessage tone="status">
          Folder no longer shown. Returned to {data.folder.name}.
        </InlineMessage>
      )}
      {data && report && !status && (
        <ActiveFolderChange
          report={report.id}
          node={nav.folder}
          parts={path.slice(1).map((c) => c.name)}
          restored={nav.location}
        />
      )}
      {subtree.isError ? (
        <InlineMessage tone="status">
          Couldn't load this folder. Scan again to refresh the report.
        </InlineMessage>
      ) : subtree.data ? (
        <div
          inert={subtree.isPlaceholderData}
          aria-busy={subtree.isPlaceholderData}
        >
          <SpaceMap
            subtree={subtree.data}
            otherHint={otherHint}
            hovered={hovered}
            onHover={setHovered}
            onOpen={open}
          />
        </div>
      ) : (
        <div className="h-[220px]" aria-hidden />
      )}
    </>
  );
}
