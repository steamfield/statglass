import type { SpaceVisibility } from "@core/generated/types";
import { MOCK_SCAN_MS } from "@core/mock/disk-space";
import type { ScenarioName } from "@core/mock/fixtures";
import { createMockTransport } from "@core/mock-transport";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { installPollClock } from "@tests/poll-clock";
import { renderWithProviders } from "@tests/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HostStoreProvider } from "~/stores/host-store";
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
