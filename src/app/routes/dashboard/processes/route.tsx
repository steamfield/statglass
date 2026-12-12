import type { LiveProcess } from "@core/generated/types";
import { groupLiveProcesses } from "@core/process-groups";
import { FULL_TABLE, type ProcessView } from "@core/process-interest";
import { useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useSearchParams } from "react-router";
import { PageHeader } from "~/components/page-header";
import {
  liveGroupRows,
  ProcessGroupTable,
} from "~/components/process-group-table";
import {
  liveColumns,
  type ProcessSort,
} from "~/components/process-group-table/live-columns";
import { SELECTION_BAR_PX } from "~/components/process-selection";
import { SearchField } from "~/components/search-field";
import { SectionCard } from "~/components/section-card";
import { SegmentedControl } from "~/components/segmented-control";
import { Button } from "~/components/ui/button";
import { useCanSignalSettled, useEdition } from "~/hooks/use-edition";
import { useElementSize } from "~/hooks/use-element-size";
import { useHostNoun } from "~/hooks/use-host-record";
import { useIsLocalHost } from "~/hooks/use-is-local-host";
import {
  useProcessColumnCaps,
  useProcessGpu,
  useProcessInterest,
  useProcessNetwork,
  useProcessRows,
} from "~/hooks/use-process-interest";
import { useLayout } from "~/hooks/use-ring";
import { useUnits } from "~/hooks/use-units";
import { DashboardBanners, DashboardBody } from "~/lib/dashboard-shell";
import { useHostId, useHostStore } from "~/stores/host-store";
import type { Owner } from "./_components/port-details";
import { Ports, portNumber } from "./_components/ports";
import {
  COLUMN_SETS,
  type ColumnSet,
  columnSetOptions,
  countLine,
  GPU_COVERAGE,
  hiddenNote,
  NETWORK_COVERAGE,
  shownProcesses,
} from "./_lib/processes";

/** Header row plus the 4 px slack the table adds below its body. */
const TABLE_CHROME_PX = 33;

const EMPTY: readonly LiveProcess[] = [];

/** Every process with its listening ports: every column set shows them. */
const FULL_TABLE_PORTS: ProcessView = { ...FULL_TABLE, ports: true };

/** With network rates (D-081): the Network column set. */
const FULL_TABLE_NETWORK: ProcessView = { ...FULL_TABLE_PORTS, network: true };

/** With GPU time (D-085): the GPU column set. */
const FULL_TABLE_GPU: ProcessView = { ...FULL_TABLE_PORTS, gpu: true };

const isColumnSet = (value: string): value is ColumnSet =>
  Object.hasOwn(COLUMN_SETS, value);

/**
 * Processes (plan 4.14): the CPU page's "Top processes" table at full
 * height, every process, with search and a column-set control. Row order
 * holds while the pointer is over the table. Quit and Force Quit (D-029) are
 * a hover action and the row's context menu, each behind a confirm dialog.
 */
export default function ProcessesRoute() {
  const id = useHostId();
  return <ProcessViews key={id} />;
}

function useTableState() {
  const [params] = useSearchParams();
  // Browser previews can open on a set (`?columns=gpu`); the app's routes carry no query.
  const [chosen, setChosen] = useState<ColumnSet>(() => {
    const value = params.get("columns");
    return value !== null && isColumnSet(value) ? value : "cpu";
  });
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<ProcessSort>(() => COLUMN_SETS[chosen].sort);
  return { query, setQuery, chosen, setChosen, sort, setSort };
}

function ProcessViews() {
  const local = useIsLocalHost();
  const enabled = useEdition()?.listeners === true && local;
  const state = useTableState();
  const [ports, setPorts] = useState(false);
  const [owner, setOwner] = useState<Owner | null>(null);
  const memory = useRef<{
    query: string;
    scroll: number;
    exact: number | null;
  }>({ query: "", scroll: 0, exact: null });
  function switchTo(view: "all" | "ports") {
    setOwner(null);
    setPorts(view === "ports");
  }
  const switcher = enabled ? (
    <SegmentedControl
      ariaLabel="Process view"
      className="self-center"
      options={[
        { value: "all", label: "All processes" },
        { value: "ports", label: "Ports" },
      ]}
      value={ports ? "ports" : "all"}
      onChange={switchTo}
    />
  ) : null;
  if (ports && enabled)
    return (
      <Ports
        memory={memory}
        switcher={switcher}
        onShow={(next) => {
          setOwner(next);
          setPorts(false);
        }}
      />
    );
  const port = portNumber(state.query);
  const controls = (
    <>
      {enabled && owner && (
        <Button size="sm" variant="link" onClick={() => switchTo("ports")}>
          Back to Ports
        </Button>
      )}
      {enabled && !owner && port !== null && (
        <Button
          size="sm"
          variant="link"
          onClick={() => {
            memory.current = { query: String(port), scroll: 0, exact: null };
            switchTo("ports");
          }}
        >
          Show port {port}
        </Button>
      )}
    </>
  );
  return (
    <AllProcesses
      state={state}
      owner={owner}
      clearOwner={() => setOwner(null)}
      controls={controls}
      switcher={switcher}
    />
  );
}

function AllProcesses({
  state,
  owner,
  clearOwner,
  controls,
  switcher,
}: {
  state: ReturnType<typeof useTableState>;
  owner: Owner | null;
  clearOwner: () => void;
  controls: React.ReactNode;
  switcher: React.ReactNode;
}) {
  const { chosen, setChosen, sort, setSort } = state;
  const query = owner ? String(owner.pid) : state.query;
  const store = useHostStore();
  const [initial] = useState(() =>
    owner ? store.getState().processes?.rows : null
  );
  const location = useLocation();
  const { options, set, columns, note } = useProcessColumns(chosen);
  const live = useProcessRows();
  const rows = live ?? EMPTY;
  const units = useUnits();
  // The App Store edition has no Quit or Force Quit (D-065).
  const canSignal = useCanSignalSettled();
  // The table's sort, unless it names a column the shown set does not have.
  const tableSort = columns.includes(sort.by) ? sort : COLUMN_SETS[set].sort;
  const [bodyRef, measured] = useElementSize("height", 480);
  const bodyHeight = Math.floor(measured);

  const waiting = owner !== null && (live === initial || live === null);
  const groups = useMemo(() => {
    if (!owner) return groupLiveProcesses(rows, query);
    if (waiting) return [];
    return groupLiveProcesses(
      rows.filter(
        (p) => p.pid === owner.pid && p.start_time_us === owner.start_time_us
      ),
      ""
    ).map((g) => ({ ...g, quit: [], matchedInside: true }));
  }, [owner, waiting, rows, query]);
  const ready = groups.length > 0;
  useEffect(() => {
    if (!owner || !ready) return;
    bodyRef.current
      ?.querySelector<HTMLAnchorElement>(
        `a[href*="/processes/${owner.pid}/${owner.start_time_us}"]`
      )
      ?.focus();
  }, [owner, ready, bodyRef]);
  const shown = useMemo(() => shownProcesses(groups), [groups]);
  const tableColumns = useMemo(
    () =>
      liveColumns(columns, {
        cpuBarMaxPct: 100,
        memUnits: units.bytes,
        rateUnits: units.rate,
      }),
    [columns, units.bytes, units.rate]
  );
  const loading = live === null;
  return (
    <div className="flex h-full min-h-[420px] flex-col gap-4">
      <PageHeader
        title="Processes"
        viewSwitch={switcher}
        actions={
          <>
            {controls}
            <div className="flex flex-wrap items-center gap-3">
              <SearchField
                value={query}
                onChange={(value) => {
                  clearOwner();
                  state.setQuery(value);
                }}
                placeholder="Name, PID or port"
              />
              <SegmentedControl
                options={options}
                value={set}
                onChange={(next) => {
                  setChosen(next);
                  setSort(COLUMN_SETS[next].sort);
                }}
                ariaLabel="Columns"
              />
            </div>
          </>
        }
      />
      <DashboardBanners />
      <DashboardBody className="min-h-0 flex-1">
        <SectionCard
          accent="cpu"
          title="All processes"
          hiddenTitle
          flush
          className="min-h-0 flex-1"
        >
          <div ref={bodyRef} className="min-h-0 flex-1 px-1 pt-1">
            <ProcessGroupTable
              rows={liveGroupRows(
                groups,
                `${location.pathname}${location.search}`
              )}
              columns={tableColumns}
              nameHeader="Process"
              sort={{
                value: tableSort,
                onChange: (next) => {
                  const by = columns.find((c) => c === next.by);
                  if (by !== undefined) setSort({ by, dir: next.dir });
                },
                client: true,
              }}
              height={Math.max(
                120,
                bodyHeight -
                  TABLE_CHROME_PX -
                  (canSignal ? SELECTION_BAR_PX : 0)
              )}
              freezeOrderOnHover
              selectable={canSignal}
              searching={query.trim() !== ""}
              empty={
                loading || waiting
                  ? "Waiting for the first process sample…"
                  : owner
                    ? "Process ended"
                    : `No process matches “${query.trim()}”.`
              }
              ariaLabel="Processes"
            />
          </div>
          <footer className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 border-border-subtle border-t px-4 py-2.5 font-normal text-label text-muted-foreground">
            <span className="figures">{countLine(rows, shown)}</span>
            {note && <span>{note}</span>}
          </footer>
        </SectionCard>
      </DashboardBody>
    </div>
  );
}

function useProcessColumns(chosen: ColumnSet) {
  const processNetwork = useProcessNetwork();
  const processGpu = useProcessGpu();
  const caps = useProcessColumnCaps();
  const options = columnSetOptions({
    network: processNetwork,
    gpu: processGpu,
    energy: caps.energy,
    disk: caps.diskIo,
  });
  // A host without compressed memory (Linux, D-116) has no such column.
  const compressed = useLayout()?.byMetric.has("mem.compressed") ?? true;
  // Without root, macOS hides other users' processes; Linux does not (D-045).
  const mac = useHostNoun() === "Mac";
  // A set goes away with its capability; fall back to CPU.
  const set = options.some((o) => o.value === chosen) ? chosen : "cpu";
  const columns = compressed
    ? COLUMN_SETS[set].columns
    : COLUMN_SETS[set].columns.filter((c) => c !== "compressed");
  useProcessInterest(
    set === "network"
      ? FULL_TABLE_NETWORK
      : set === "gpu"
        ? FULL_TABLE_GPU
        : FULL_TABLE_PORTS
  );
  const coverage =
    set === "network" ? NETWORK_COVERAGE : set === "gpu" ? GPU_COVERAGE : null;
  const hidden = mac ? hiddenNote(null) : "";
  const note = [hidden, coverage].filter(Boolean).join(" ");

  return { options, set, columns, note };
}
