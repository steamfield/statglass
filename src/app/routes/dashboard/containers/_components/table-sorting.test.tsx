import type {
  DockerContainer,
  DockerStorageResource,
} from "@core/generated/types";
import { mockContainer, mockDockerSnapshot } from "@core/mock/docker";
import { mockStorageSnapshot } from "@core/mock/docker-storage";
import { createMockTransport } from "@core/mock-transport";
import { seriesKey } from "@core/series-key";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { pushLayout } from "@tests/live-frames";
import { renderWithProviders } from "@tests/test-utils";
import { useState } from "react";
import { useDocker } from "../_hooks/use-docker";
import type { CgroupColumn, CgroupRow, CgroupSort } from "../_lib/cgroups";
import type { ContainerSort } from "../_lib/presentation";
import ContainersRoute from "../route";
import { CgroupContainers } from "./cgroup-containers";
import { CgroupTable } from "./cgroup-table";
import { ContainerTable } from "./container-table";

function clickHeader(label: string, direction: "ascending" | "descending") {
  const head = screen.getByRole("columnheader", { name: label });
  fireEvent.click(within(head).getByRole("button"));
  expect(screen.getByRole("columnheader", { name: label })).toHaveAttribute(
    "aria-sort",
    direction
  );
}

const container = (id: string, value: number): DockerContainer => ({
  ...mockContainer(value, 1000),
  id,
  name: id,
  project: null,
  lifecycle: "running",
  image: id,
  ports: [String(value)],
  restart_count: value,
  metrics: {
    cpu_pct: value,
    working_set_bytes: value,
    raw_memory_bytes: value,
    effective_limit_bytes: null,
    network_rx_bps: value,
    network_tx_bps: value,
    block_read_bps: value,
    block_write_bps: value,
  },
});
const low = container("alpha", 1);
const high = { ...container("zulu", 2), lifecycle: "paused" as const };
const missing = {
  ...container("missing", 3),
  lifecycle: "exited" as const,
  restart_count: null,
  ports: [],
};
const extras = ["io", "image", "ports", "restarts", "pids"];
function ContainerHarness({
  historical = false,
  initial = { by: "cpu", dir: "desc" },
}: {
  historical?: boolean;
  initial?: ContainerSort;
}) {
  const { snapshot } = useDocker();
  const [sort, setSort] = useState<ContainerSort>(initial);
  return (
    <ContainerTable
      rows={snapshot?.containers ?? []}
      sort={sort}
      onSort={setSort}
      grouped={false}
      onCollapse={() => {}}
      columns={extras}
      historical={historical}
    />
  );
}
function containerSetup(rows: DockerContainer[]) {
  const transport = createMockTransport({
    scenarios: ["docker-11"],
    historyRows: 1,
  });
  let current = rows;
  const subscribe = transport.dockerSubscribe;
  transport.dockerSubscribe = (callback) =>
    subscribe((snapshot) => callback({ ...snapshot, containers: current }));
  return {
    transport,
    push: async (rows: DockerContainer[]) => {
      current = rows;
      await act(async () => transport.tick());
    },
  };
}
const containerNames = () =>
  within(screen.getByRole("table"))
    .getAllByRole("link")
    .map((node) => node.textContent);

// Different column orders expose one accessor accidentally reading another.
const sortableContainers = [
  { ...missing, id: "b" },
  {
    ...high,
    id: "e",
    image: "bravo",
    ports: ["1"],
    restart_count: 1,
    metrics: {
      ...high.metrics,
      working_set_bytes: 3,
      network_rx_bps: 5,
      network_tx_bps: 7,
      block_read_bps: 1,
      block_write_bps: 6,
    },
  },
  {
    ...low,
    id: "d",
    image: "zulu",
    ports: ["2"],
    restart_count: 2,
    metrics: {
      ...low.metrics,
      working_set_bytes: 4,
      network_rx_bps: 6,
      network_tx_bps: 1,
      block_read_bps: 5,
      block_write_bps: 4,
    },
  },
  {
    ...container("bravo", 4),
    id: "a",
    image: "alpha",
    ports: ["3"],
    restart_count: 3,
    metrics: {
      ...low.metrics,
      cpu_pct: 4,
      working_set_bytes: 2,
      network_rx_bps: 2,
      network_tx_bps: 8,
      block_read_bps: 7,
      block_write_bps: 1,
    },
  },
];

it.each([
  ["Name / project", "ascending", ["alpha", "bravo", "missing", "zulu"]],
  ["State", "ascending", ["missing", "zulu", "bravo", "alpha"]],
  ["CPU", "descending", ["bravo", "zulu", "alpha", "missing"]],
  ["Memory", "descending", ["alpha", "zulu", "bravo", "missing"]],
  ["Net", "descending", ["zulu", "bravo", "alpha", "missing"]],
  ["Block I/O", "descending", ["alpha", "bravo", "zulu", "missing"]],
  ["Image", "ascending", ["bravo", "zulu", "missing", "alpha"]],
  ["Ports", "ascending", ["zulu", "alpha", "bravo", "missing"]],
  ["Restarts", "descending", ["bravo", "alpha", "zulu", "missing"]],
] as const)(
  "container %s sorts through the header",
  async (label, direction, expected) => {
    const setup = containerSetup(sortableContainers);
    const result = renderWithProviders(
      <ContainerHarness initial={{ by: "state", dir: "desc" }} />,
      { transport: setup.transport }
    );
    await screen.findByRole("link", { name: "alpha" });
    clickHeader(label, direction);
    expect(containerNames()).toEqual(expected);
    if (label === "CPU") {
      expect(
        screen.getByRole("link", { name: "missing" }).closest("tr")
      ).not.toHaveTextContent(/\b0(?:\.0)?%/);
      for (const name of ["Chart color", "Action", "PIDs"])
        expect(
          within(screen.getByRole("columnheader", { name })).queryByRole(
            "button"
          )
        ).toBeNull();
    }
    result.unmount();
    setup.transport.dispose();
  }
);

it("container focus holds across a pushed snapshot, and a header click applies immediately", async () => {
  const setup = containerSetup([high, low]);
  const result = renderWithProviders(<ContainerHarness />, {
    transport: setup.transport,
  });
  await screen.findByRole("link", { name: "zulu" });
  act(() => screen.getByRole("link", { name: "alpha" }).focus());
  await setup.push([
    { ...low, metrics: { ...low.metrics, cpu_pct: 99 } },
    high,
  ]);
  expect(containerNames()).toEqual(["zulu", "alpha"]);
  expect(screen.getByText("99%")).toBeVisible();
  clickHeader("Name / project", "ascending");
  expect(containerNames()).toEqual(["alpha", "zulu"]);
  fireEvent.blur(screen.getByRole("link", { name: "alpha" }), {
    relatedTarget: document.body,
  });
  result.unmount();
  setup.transport.dispose();
});

it("historical Net falls back to CPU with matching head and body cells", async () => {
  const setup = containerSetup([high, low]);
  const result = renderWithProviders(
    <ContainerHarness historical initial={{ by: "network", dir: "asc" }} />,
    { transport: setup.transport }
  );
  await screen.findByRole("link", { name: "alpha" });
  expect(screen.queryByRole("columnheader", { name: "Net" })).toBeNull();
  expect(
    screen.getByRole("columnheader", { name: "Peak CPU" })
  ).toHaveAttribute("aria-sort", "descending");
  expect(containerNames()).toEqual(["zulu", "alpha"]);
  expect(screen.getAllByRole("columnheader")).toHaveLength(
    within(
      screen.getByRole("link", { name: "alpha" }).closest("tr") ?? document.body
    ).getAllByRole("cell").length
  );
  result.unmount();
  setup.transport.dispose();
});

it("removing the sorted optional column falls back to CPU", async () => {
  const setup = containerSetup([high, low]);
  const result = renderWithProviders(<ContainersRoute />, {
    transport: setup.transport,
    route: "/dashboard/containers?columns=io&sort=io&dir=asc",
  });
  await screen.findByRole("link", { name: "alpha" });
  expect(containerNames()).toEqual(["alpha", "zulu"]);
  await act(async () => {
    await result.router.navigate("/dashboard/containers?sort=io&dir=asc");
  });
  expect(screen.queryByRole("columnheader", { name: "Block I/O" })).toBeNull();
  expect(screen.getByRole("columnheader", { name: "CPU" })).toHaveAttribute(
    "aria-sort",
    "descending"
  );
  expect(containerNames()).toEqual(["zulu", "alpha"]);
  result.unmount();
  setup.transport.dispose();
});

const cgroup = (name: string, value: number | null): CgroupRow => ({
  id: name,
  name,
  kind: name === "alpha" ? "docker" : "service",
  cpu: value,
  mem: value,
  memMax: null,
  ioRead: value,
  ioWrite: value,
  memPsi: value,
});
const cgroupColumns: CgroupColumn[] = [
  "name",
  "kind",
  "cpu",
  "mem",
  "ioRead",
  "ioWrite",
  "memPsi",
];
const cgroupRows: CgroupRow[] = [
  { ...cgroup("missing", null), id: "b" },
  { ...cgroup("alpha", 1), id: "d", mem: 3, ioRead: 2, ioWrite: 2, memPsi: 3 },
  { ...cgroup("bravo", 2), id: "a", mem: 1, ioRead: 3, ioWrite: 1, memPsi: 2 },
  {
    ...cgroup("zulu", 3),
    id: "c",
    kind: "docker",
    mem: 2,
    ioRead: 1,
    ioWrite: 3,
    memPsi: 1,
  },
];
function CgroupHarness({ rows = cgroupRows }: { rows?: CgroupRow[] }) {
  const [sort, setSort] = useState<CgroupSort>({ by: "name", dir: "asc" });
  return (
    <CgroupTable
      rows={rows}
      other={{ label: "25 others", row: cgroup("_other", 999) }}
      columns={cgroupColumns}
      sort={sort}
      onSort={setSort}
      bytes="GB"
      rate="MBps"
      empty="No groups"
    />
  );
}

it.each([
  ["Name", "descending", ["zulu", "missing", "bravo", "alpha"]],
  ["Kind", "ascending", ["alpha", "zulu", "bravo", "missing"]],
  ["% CPU", "descending", ["zulu", "bravo", "alpha", "missing"]],
  ["Memory", "descending", ["alpha", "zulu", "bravo", "missing"]],
  ["Disk read", "descending", ["bravo", "alpha", "zulu", "missing"]],
  ["Disk write", "descending", ["zulu", "alpha", "bravo", "missing"]],
  ["Memory pressure", "descending", ["alpha", "bravo", "zulu", "missing"]],
] as const)(
  "cgroup %s sorts and pins others last",
  (label, direction, expected) => {
    const result = renderWithProviders(<CgroupHarness />);
    clickHeader(label, direction);
    const rows = within(screen.getByRole("table")).getAllByRole("row").slice(1);
    expect(rows.at(-1)).toHaveTextContent("25 others");
    expect(rows).toHaveLength(expected.length + 1);
    for (const [index, name] of expected.entries()) {
      const row = rows[index];
      if (!row) throw new Error(`Missing row for ${name}`);
      expect(within(row).getByText(name, { exact: true })).toBeVisible();
    }
    result.unmount();
    result.transport.dispose();
  }
);

it("cgroup hover holds a pushed frame, applies header changes immediately and breaks ties by name", async () => {
  const result = renderWithProviders(<CgroupContainers />);
  await waitFor(() => expect(result.transport.subscriberCount()).toBe(1));
  const push = pushLayout(
    result.transport,
    90,
    [
      seriesKey("cgroup.cpu", { kind: "docker", name: "zulu" }),
      seriesKey("cgroup.cpu", { kind: "docker", name: "alpha" }),
    ],
    { kinds: ["mean", "mean"], timeline: 1 }
  );
  push(1800000000000, [2, 1]);
  const firstName = () =>
    within(screen.getByRole("table")).getAllByRole("row")[1];
  expect(firstName()).toHaveTextContent("zulu");
  fireEvent.pointerEnter(
    screen.getByRole("table").parentElement ?? document.body
  );
  push(1800000001000, [0.5, 9]);
  expect(firstName()).toHaveTextContent("zulu");
  clickHeader("Name", "ascending");
  expect(firstName()).toHaveTextContent("alpha");
  clickHeader("Name", "descending");
  expect(firstName()).toHaveTextContent("zulu");
  fireEvent.pointerLeave(
    screen.getByRole("table").parentElement ?? document.body
  );
  clickHeader("% CPU", "descending");
  expect(firstName()).toHaveTextContent("alpha");
  push(1800000002000, [1, 1]);
  expect(firstName()).toHaveTextContent("alpha");
  clickHeader("% CPU", "ascending");
  expect(firstName()).toHaveTextContent("alpha");
  result.unmount();
  result.transport.dispose();
});

async function storageSetup(resources: DockerStorageResource[]) {
  const transport = createMockTransport({
    scenarios: ["docker-32"],
    historyRows: 1,
  });
  const snapshot = mockStorageSnapshot(mockDockerSnapshot(32, 1000), 1000);
  transport.dockerStorageScan = async () => ({
    status: "ok",
    data: {
      snapshot: { ...snapshot, resources },
      error: null,
      latest_operation_id: null,
    },
  });
  const result = renderWithProviders(<ContainersRoute />, {
    transport,
    route: "/dashboard/containers?view=storage",
  });
  await screen.findByRole("table", { name: "Storage resources" });
  return result;
}
function storageFixture(id: string, value: number): DockerStorageResource {
  const base = mockStorageSnapshot(mockDockerSnapshot(1, 1000), 1000)
    .resources[0];
  if (!base) throw new Error("Missing storage fixture");
  return {
    ...base,
    id,
    name: id,
    kind: "volume",
    size_bytes: value,
    age_ms: value,
    references: Array.from({ length: value }, (_, index) => String(index)),
    can_delete: true,
    reason: null,
  };
}
const storageNames = () =>
  within(screen.getByRole("table", { name: "Storage resources" }))
    .getAllByRole("checkbox")
    .map((node) => node.getAttribute("aria-label")?.replace("Select ", ""));

it.each([
  ["Resource / type", "ascending", ["alpha", "missing", "zulu"]],
  ["Size", "ascending", ["alpha", "zulu", "missing"]],
  ["References", "descending", ["zulu", "missing", "alpha"]],
  ["Age evidence", "descending", ["alpha", "zulu", "missing"]],
  ["Eligibility", "ascending", ["zulu", "alpha", "missing"]],
] as const)(
  "storage %s sorts with gaps last",
  async (label, direction, expected) => {
    const result = await storageSetup([
      {
        ...storageFixture("missing", 3),
        id: "a",
        size_bytes: null,
        age_ms: null,
        can_delete: false,
        reason: "Z reason",
      },
      {
        ...storageFixture("zulu", 2),
        id: "b",
        age_ms: 1,
        references: ["one", "two", "three", "four"],
      },
      { ...storageFixture("alpha", 1), id: "c", age_ms: 2 },
    ]);
    clickHeader(label, direction);
    expect(storageNames()).toEqual(expected);
    result.unmount();
    result.transport.dispose();
  }
);

it("storage sorts the full inventory before paging and breaks ties by kind:id", async () => {
  const resources = Array.from({ length: 35 }, (_, index) =>
    storageFixture(`resource-${String(index).padStart(2, "0")}`, index)
  );
  const result = await storageSetup(resources);
  expect(storageNames()[0]).toBe("resource-34");
  fireEvent.click(screen.getByRole("button", { name: "Next resources" }));
  expect(storageNames()).toEqual(["resource-02", "resource-01", "resource-00"]);
  clickHeader("Size", "ascending");
  expect(storageNames()).toEqual(["resource-32", "resource-33", "resource-34"]);
  result.unmount();
  result.transport.dispose();
  const tied = await storageSetup([
    { ...storageFixture("zulu", 1), kind: "image" },
    storageFixture("alpha", 1),
  ]);
  expect(storageNames()).toEqual(["zulu", "alpha"]);
  clickHeader("Size", "ascending");
  expect(storageNames()).toEqual(["zulu", "alpha"]);
  tied.unmount();
  tied.transport.dispose();
});
