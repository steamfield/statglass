import type { ListenerRow, ListenerSnapshot } from "@core/generated/types";
import { ChevronDownIcon, ChevronRightIcon, RefreshCwIcon } from "lucide-react";
import {
  Fragment,
  type ReactNode,
  type RefObject,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { PageHeader } from "~/components/page-header";
import { SearchField } from "~/components/search-field";
import { SectionCard } from "~/components/section-card";
import { Button } from "~/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "~/components/ui/table";
import { DashboardBanners, DashboardBody } from "~/lib/dashboard-shell";
import { useListeners } from "../_lib/use-listeners";
import { type Owner, PortDetails } from "./port-details";

export function portNumber(text: string) {
  const q = text.trim();
  return /^\d{1,5}$/.test(q) && Number(q) > 0 && Number(q) <= 65535
    ? Number(q)
    : null;
}

function matches(row: ListenerRow, query: string) {
  const q = query.trim().toLowerCase();
  if (/^\d+$/.test(q)) return row.port === Number(q);
  return [
    row.process,
    row.directory,
    row.checkout,
    row.binding,
    row.branch,
    row.publication?.name,
  ].some((value) => value?.toLowerCase().includes(q));
}

function context(row: ListenerRow) {
  if (row.publication)
    return `${row.publication.name} · ${row.port} → ${row.publication.private_port}`;
  const folder = (row.checkout ?? row.directory)?.split("/").at(-1);
  return [folder, row.branch].filter(Boolean).join(" · ") || "—";
}

function binding(row: ListenerRow) {
  if (row.binding === "0.0.0.0" || row.binding === "::")
    return `All interfaces · ${row.binding}`;
  return row.binding ?? "Unknown";
}

type State = { query: string; scroll: number; exact: number | null };
type Props = {
  memory: RefObject<State>;
  onShow: (owner: Owner) => void;
  switcher: ReactNode;
};

export function Ports({ memory, onShow, switcher }: Props) {
  const [query, setQuery] = useState(memory.current.query);
  const [exact, setExact] = useState(memory.current.exact);
  const { result, refresh } = useListeners(exact);
  const snap = result === "failed" ? null : result;
  const number = portNumber(query);
  function search(q: string) {
    memory.current = { query: q, scroll: 0, exact: null };
    setQuery(q);
    setExact(null);
  }
  return (
    <div className="flex h-full min-h-[420px] flex-col gap-4">
      <PageHeader
        title="Processes"
        viewSwitch={switcher}
        actions={
          <div className="flex flex-wrap items-center gap-3">
            <SearchField
              value={query}
              onChange={search}
              placeholder="Port, process or folder"
              label="Search ports"
            />
            <Button
              variant="outline"
              size="sm"
              disabled={!result}
              onClick={refresh}
            >
              <RefreshCwIcon />
              {result === "failed" ? "Retry" : "Refresh"}
            </Button>
          </div>
        }
      />
      <DashboardBanners />
      <DashboardBody className="min-h-0 flex-1">
        <SectionCard
          accent="cpu"
          title="Ports"
          hiddenTitle
          flush
          className="min-h-0 flex-1"
        >
          {snap ? (
            <ListenerTable
              key={snap.snapshot}
              snap={snap}
              query={query}
              memory={memory}
              onShow={onShow}
              clear={() => search("")}
            />
          ) : (
            <p role="status" className="p-4 text-muted-foreground text-small">
              {result === "failed"
                ? "Couldn’t read listeners"
                : "Reading TCP listeners…"}
            </p>
          )}
          {snap && (
            <footer className="flex flex-wrap items-center gap-x-4 gap-y-1 border-border-subtle border-t px-4 py-2.5 text-label text-muted-foreground">
              <span className="figures">
                TCP · Your account
                {snap.observed_ms !== null &&
                  ` · ${new Date(snap.observed_ms).toLocaleTimeString()}`}
              </span>
              {snap.unreadable > 0 && (
                <span>
                  Some processes could not be read ({snap.unreadable})
                </span>
              )}
              {snap.truncated && (
                <span>List incomplete. Search by exact port.</span>
              )}
              {snap.truncated && number !== null && exact === null && (
                <Button
                  size="sm"
                  variant="link"
                  onClick={() => {
                    memory.current.exact = number;
                    setExact(number);
                  }}
                >
                  Show port {number}
                </Button>
              )}
            </footer>
          )}
        </SectionCard>
      </DashboardBody>
    </div>
  );
}

function ListenerTable({
  snap,
  query,
  memory,
  onShow,
  clear,
}: Omit<Props, "switcher"> & {
  snap: ListenerSnapshot;
  query: string;
  clear: () => void;
}) {
  const [open, setOpen] = useState<number | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (scroller.current) scroller.current.scrollTop = memory.current.scroll;
  }, [memory]);
  const rows = snap.rows
    .map((row, index) => ({ row, index }))
    .filter(({ row }) => matches(row, query));
  return (
    <div
      className="min-h-0 flex-1 overflow-auto px-1 pt-1"
      ref={scroller}
      onScroll={(e) => {
        memory.current.scroll = e.currentTarget.scrollTop;
      }}
    >
      <Table aria-label="TCP listeners" className="table-fixed font-normal">
        <TableHeader className="sticky top-0 z-10 bg-card">
          <TableRow>
            <TableHead className="w-24">Port</TableHead>
            <TableHead>Binding</TableHead>
            <TableHead>Process</TableHead>
            <TableHead className="w-20 text-right">PID</TableHead>
            <TableHead>Location or container</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map(({ row, index }) => {
            const expanded = open === index;
            const Icon = expanded ? ChevronDownIcon : ChevronRightIcon;
            return (
              <Fragment key={index}>
                <TableRow data-state={expanded ? "selected" : undefined}>
                  <TableCell className="py-0">
                    <button
                      type="button"
                      aria-label={`Port ${row.port}, ${row.process}, PID ${row.pid}, ${binding(row)}`}
                      aria-expanded={expanded}
                      className="figures flex h-8 w-full items-center gap-2 rounded-chip text-left font-medium hover:text-link focus-visible:ring-2 focus-visible:ring-ring"
                      onClick={() => setOpen(expanded ? null : index)}
                    >
                      <Icon className="size-3 text-muted-foreground" />
                      {row.port}
                    </button>
                  </TableCell>
                  <TableCell
                    className="figures truncate text-fg-subtle"
                    title={binding(row)}
                  >
                    {binding(row)}
                  </TableCell>
                  <TableCell className="truncate" title={row.process}>
                    <bdi>{row.process}</bdi>
                  </TableCell>
                  <TableCell className="figures text-right text-fg-subtle">
                    {row.pid}
                  </TableCell>
                  <TableCell
                    className="truncate text-fg-subtle"
                    title={context(row)}
                  >
                    <bdi>{context(row)}</bdi>
                  </TableCell>
                </TableRow>
                {expanded && (
                  <TableRow variant="plain">
                    <TableCell colSpan={5}>
                      <PortDetails
                        snapshot={snap.snapshot}
                        row={row}
                        index={index}
                        onShow={onShow}
                      />
                    </TableCell>
                  </TableRow>
                )}
              </Fragment>
            );
          })}
        </TableBody>
      </Table>
      {!rows.length && (
        <p
          role="status"
          className="p-4 text-center text-muted-foreground text-small"
        >
          No matching TCP listener visible to your account
          {query && (
            <Button variant="link" size="sm" onClick={clear}>
              Clear
            </Button>
          )}
        </p>
      )}
    </div>
  );
}
