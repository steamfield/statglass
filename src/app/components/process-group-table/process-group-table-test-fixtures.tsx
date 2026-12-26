import type { LiveProcess } from "@core/generated/types";
import { screen, within } from "@testing-library/react";
import { liveProcess } from "@tests/fixtures/processes";
import { useState } from "react";
import type { ColumnSort } from "~/components/data-table";
import { ProcessGroupTable } from "./process-group-table";
import type { GroupColumn, GroupRows, ProcessGroupTableProps } from "./types";

export interface App {
  name: string;
  members: LiveProcess[];
  quit: LiveProcess[];
}

export const proc = (
  pid: number,
  name: string,
  cpu: number | null,
  app = name
) => liveProcess({ pid, name, cpu_pct: cpu, app });

const sum = (app: App) => app.members.reduce((n, p) => n + (p.cpu_pct ?? 0), 0);

export function apps(rows: LiveProcess[]): App[] {
  const byApp = new Map<string, LiveProcess[]>();
  for (const p of rows) byApp.set(p.app, [...(byApp.get(p.app) ?? []), p]);
  return [...byApp].map(([name, members]) => ({
    name,
    members,
    quit: members.slice(0, 1),
  }));
}

export const groupRows = (
  groups: App[],
  over: Partial<GroupRows<App, LiveProcess>> = {}
): GroupRows<App, LiveProcess> => ({
  groups,
  key: (g) => `app:${g.name}`,
  name: (g) => g.name,
  count: (g) => g.members.length,
  members: (g) => g.members,
  targets: (g) => g.quit,
  memberKey: (p) => `${p.pid}:${p.start_time_us}`,
  memberName: (p) => p.name,
  memberPid: (p) => p.pid,
  memberTargets: (p) => [p],
  ...over,
});

export const CPU: GroupColumn<App, LiveProcess> = {
  id: "cpu",
  header: "% CPU",
  align: "right",
  groupValue: sum,
  memberValue: (p) => p.cpu_pct,
  group: (g) => sum(g).toFixed(1),
  member: (p) => (p.cpu_pct === null ? "—" : p.cpu_pct.toFixed(1)),
};

const chrome = [
  proc(10, "Google Chrome", 5, "Google Chrome"),
  proc(11, "Chrome Helper", 30, "Google Chrome"),
  proc(12, "Chrome Helper (GPU)", 2, "Google Chrome"),
];
export const ROWS = [...chrome, proc(20, "Xcode", 20), proc(30, "node", 1)];

type Props = ProcessGroupTableProps<App, LiveProcess>;
type Layout<P extends Props> = P extends unknown
  ? Pick<P, "height" | "afterMembers">
  : never;
/**
 * Any props of the table. `Partial<Props>` alone would also allow a `height` that may be
 * missing, which neither of the table's two layouts accepts.
 */
type Overrides = Partial<Omit<Props, "height" | "afterMembers">> &
  Layout<Props>;

export function table(groups: App[], over: Overrides = {}) {
  return (
    <ProcessGroupTable
      rows={groupRows(groups)}
      columns={[CPU]}
      nameHeader="Process"
      ariaLabel="Processes"
      selectable={false}
      empty="Nothing running"
      {...over}
    />
  );
}

/** Text of each body row's name cell, without the initial chip's letter. */
export function names(label = "Processes"): string[] {
  const t = screen.getByRole("table", { name: label });
  return within(t)
    .getAllByRole("row")
    .slice(1)
    .map((r) => r.getAttribute("data-name") ?? "")
    .filter(Boolean);
}

/** The body row whose name is `name`. */
export function row(name: string): HTMLElement {
  const found = screen
    .getAllByRole("row")
    .find((r) => r.getAttribute("data-name") === name);
  if (!found) throw new Error(`no row ${name}`);
  return found;
}

export function Sorted(props: Overrides & { groups: App[] }) {
  const [sort, setSort] = useState<ColumnSort<string>>({
    by: "cpu",
    dir: "desc",
  });
  return table(props.groups, {
    sort: { value: sort, onChange: setSort, client: true },
    ...props,
  });
}
