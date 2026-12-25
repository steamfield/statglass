import type {
  SpaceNode,
  SpaceReport,
  SpaceVisibility,
} from "@core/generated/types";
import { MOCK_SCAN_MS } from "@core/mock/disk-space";
import type { ScenarioName } from "@core/mock/fixtures";
import { createMockTransport } from "@core/mock-transport";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { installPollClock } from "@tests/poll-clock";
import { renderWithProviders } from "@tests/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HostStoreProvider } from "~/stores/host-store";
import { SpaceSummary } from "./_components/space-summary";
import { SpaceTable } from "./_components/space-table";
import { finish, row, scanBoot, setup } from "./disk-space-test-fixtures";
import DiskSpaceRoute from "./route";

afterEach(() => vi.restoreAllMocks());

/** A finished report of "/" on linux-tailscale, as `edit` leaves what it couldn't read. */
async function scanned(
  scenarios: ScenarioName[] = ["linux-host", "disk-space-hidden"],
  edit?: (v: SpaceVisibility) => Partial<SpaceVisibility> | null
) {
  // jsdom has no layout: give the treemap a size, so it draws tiles.
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 900, 432)
  );
  const poll = installPollClock();
  let t = 1_700_000_000_000;
  const transport = createMockTransport({
    now: () => t,
    autoTick: false,
    scenarios,
  });
  const read = transport.diskSpaceReport;
  transport.diskSpaceReport = async (host) => {
    const result = await read(host);
    if (!edit || result.status !== "ok" || !result.data?.visibility)
      return result;
    const change = edit(result.data.visibility);
    const visibility = change && { ...result.data.visibility, ...change };
    return { ...result, data: { ...result.data, visibility } };
  };
  const r = renderWithProviders(
    <HostStoreProvider hostId="remote-linux">
      <DiskSpaceRoute />
    </HostStoreProvider>,
    { transport, route: "/" }
  );
  await r.user.click(await screen.findByRole("button", { name: "Scan /" }));
  await screen.findByText(/Scanning · about/);
  t += MOCK_SCAN_MS;
  await poll();
  await screen.findByRole("button", { name: "Scan again" });
  await waitFor(() => expect(row(/^usr, /)).toBeVisible());
  return r;
}

const note = () => screen.getByText(/^Other is used space/).textContent;
const tip = (kind: string, name: string) => {
  const tiles = document.querySelectorAll(`[data-kind="${kind}"]`);
  const tile = [...tiles].find((t) => t.textContent?.startsWith(name));
  if (!tile) throw new Error(`no ${kind} tile named ${name}`);
  fireEvent.pointerEnter(screen.getByRole("img", { name: /^Treemap/ }));
  fireEvent.pointerEnter(tile);
};
const ci = { path: "/home/ci", owner: "ci" };

describe("folders the scan's account can't read (D-170)", () => {
  it("names the likeliest ones in the note, with owners behind the disclosure", async () => {
    const r = await scanned();
    expect(note()).toBe(
      "Other is used space no file accounts for: snapshots, filesystem metadata and 35 folders riley can't read, including /home/ci."
    );
    await r.user.click(screen.getByText("Skipped folders"));
    expect(screen.getByText("/home/ci, owned by ci")).toBeVisible();
    expect(screen.getByText("/root, owned by root")).toBeVisible();
    expect(
      screen.getByText(/^and \d+ more that could not be read$/)
    ).toBeVisible();
    expect(screen.queryByText(/^Could not read/)).toBeNull();
  });

  it("says in the Other row and its tile what Other includes", async () => {
    await scanned();
    const hint =
      "Includes /home/ci, /root and 33 more folders riley can't read";
    expect(within(row(/^Other/)).getByText(hint)).toBeVisible();
    tip("other", "Other");
    expect(screen.getAllByText(hint)).toHaveLength(2);
  });

  it.each([
    [
      [ci],
      "/home/ci, which riley can't read",
      "Includes /home/ci, which riley can't read",
    ],
    [
      [ci, { path: "/root", owner: "root" }],
      "2 folders riley can't read, including /home/ci",
      "Includes /home/ci and /root, which riley can't read",
    ],
  ])("words a short list as one", async (hidden, inNote, hint) => {
    await scanned(undefined, () => ({ hidden, denied: hidden.length }));
    // The folders beyond the denied ones vanished or failed to read.
    expect(note()).toContain(inNote);
    expect(note()).toMatch(/ and \d+ folders that could not be read\.$/);
    expect(within(row(/^Other/)).getByText(hint)).toBeVisible();
  });

  it("leaves out the owner of a folder that is gone since", async () => {
    const r = await scanned(undefined, () => ({
      hidden: [{ path: "/home/ci", owner: null }],
    }));
    await r.user.click(screen.getByText("Skipped folders"));
    expect(screen.getByText("/home/ci")).toBeVisible();
  });

  it("reads as before when an older host doesn't say who scanned", async () => {
    const r = await scanned(undefined, () => null);
    expect(note()).toBe(
      "Other is used space no file accounts for: snapshots, filesystem metadata and 35 folders that could not be read."
    );
    expect(
      within(row(/^Other/)).getByText(/^Snapshots, filesystem metadata/)
    ).toBeVisible();
    await r.user.click(screen.getByText("Skipped folders"));
    expect(screen.getByText("Could not read /home/ci")).toBeVisible();
  });

  it("claims nothing when the account could read every folder", async () => {
    await scanned(["linux-host"]);
    expect(note()).toBe(
      "Other is used space no file accounts for: snapshots and filesystem metadata."
    );
    expect(
      within(row(/^Other/)).getByText(/^Snapshots, filesystem metadata/)
    ).toBeVisible();
  });
});

describe("cache folders (D-170)", () => {
  it("are marked in the table and the map, and the folder around them isn't", async () => {
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 900, 432)
    );
    const r = setup();
    await scanBoot(r);
    await finish(r);
    const cacheNote = "Cache: its app can rebuild it";
    for (const name of ["Users", "riley", "Projects", "statglass"]) {
      const folder = await waitFor(() => row(new RegExp(`^${name}, `)));
      expect(within(folder).queryByText(cacheNote)).toBeNull();
      await r.user.click(folder);
    }
    const target = await waitFor(() => row(/^target, /));
    expect(within(target).getByText(cacheNote)).toBeVisible();
    expect(within(row(/^node_modules, /)).queryByText(cacheNote)).toBeNull();
    tip("folder", "target");
    expect(screen.getByText(/^Cache folder/)).toBeInTheDocument();
  });
});

function summarize(
  visibility: Partial<SpaceVisibility>,
  patch: Partial<SpaceReport>
) {
  const report: SpaceReport = {
    id: 1,
    volume: {
      mount: "/",
      name: "/",
      is_boot: true,
      used_bytes: 100e9,
      total_bytes: 200e9,
      protected: [],
    },
    finished_ms: 0,
    duration_ms: 8000,
    items: 10,
    used_bytes: 100e9,
    files_bytes: 60e9,
    volumes_bytes: 0,
    other_bytes: 40e9,
    unreadable: 0,
    unreadable_paths: [],
    skipped: [],
    truncated: false,
    visibility: {
      account: "riley",
      denied: 0,
      hidden: [],
      sudo: "available",
      ...visibility,
    },
    ...patch,
  };
  return renderWithProviders(
    <SpaceSummary report={report} onRescan={() => {}} busy={false} />
  );
}

describe("the summary note on unreadable folders", () => {
  it("keeps its wording when folders failed to read but none was denied", async () => {
    const r = summarize(
      { denied: 0 },
      { unreadable: 3, unreadable_paths: ["proc/1", "run/gone"] }
    );
    expect(note()).toBe(
      "Other is used space no file accounts for: snapshots, APFS metadata and 3 folders that could not be read."
    );
    await r.user.click(screen.getByText("Skipped folders"));
    expect(screen.getByText("Could not read /proc/1")).toBeVisible();
    expect(screen.getByText("and 1 more that could not be read")).toBeVisible();
  });

  it("counts a single folder that failed apart from the denied ones", () => {
    summarize(
      { denied: 2, hidden: [{ path: "/home/ci", owner: "ci" }] },
      { unreadable: 3 }
    );
    expect(note()).toBe(
      "Other is used space no file accounts for: snapshots, APFS metadata, 2 folders riley can't read, including /home/ci and 1 folder that could not be read."
    );
  });

  it("keeps a very long path whole in its title", async () => {
    const path = `/home/ci/${"nested-build-output/".repeat(40)}target`;
    const r = summarize(
      { denied: 1, hidden: [{ path, owner: "ci" }] },
      { unreadable: 1 }
    );
    await r.user.click(screen.getByText("Skipped folders"));
    expect(screen.getByTitle(`${path}, owned by ci`)).toBeVisible();
    expect(screen.queryByText(/more that could not be read/)).toBeNull();
  });
});

describe("the note on a cache folder's row", () => {
  const folder = (patch: Partial<SpaceNode>): SpaceNode => ({
    id: 1,
    name: "target",
    kind: "folder",
    bytes: 10,
    items: 1,
    done: true,
    openable: true,
    children: [],
    cache: true,
    ...patch,
  });

  it("waits for the folder to finish, and skips a host too old to say", () => {
    const rows = [
      folder({ id: 1, name: "finished" }),
      folder({ id: 2, name: "running", done: false }),
      folder({ id: 3, name: "ordinary", cache: false }),
      folder({ id: 4, name: "unknown", cache: null }),
    ];
    renderWithProviders(
      <SpaceTable
        rows={rows}
        total={40}
        hovered={null}
        onHover={() => {}}
        onOpen={() => {}}
        onUp={() => {}}
        actions={{ reveal: null, copyPath: () => {} }}
      />
    );
    const marked = rows
      .map((r) => r.name)
      .filter((name) =>
        within(
          screen.getByRole("row", { name: new RegExp(`^${name}, `) })
        ).queryByText("Cache: its app can rebuild it")
      );
    expect(marked).toEqual(["finished"]);
  });
});
