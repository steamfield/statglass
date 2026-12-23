import { MOCK_SCAN_MS } from "@core/mock/disk-space";
import { createMockTransport } from "@core/mock-transport";
import { act, screen, waitFor, within } from "@testing-library/react";
import { installPollClock } from "@tests/poll-clock";
import { renderWithProviders } from "@tests/test-utils";
import { Profiler } from "react";
import { describe, expect, it } from "vitest";
import {
  contents,
  finish,
  row,
  scanBoot,
  setup,
} from "./disk-space-test-fixtures";
import DiskSpaceRoute from "./route";

const search = (r: ReturnType<typeof setup>) =>
  new URLSearchParams(r.router.state.location.search);

describe("Disk space", () => {
  it("restores the named folder and sort when its old ID names another folder", async () => {
    const r = setup();
    await scanBoot(r);
    await finish(r);
    await r.user.click(row(/^Users, /));
    await screen.findByRole("heading", { name: "In Users" });
    await r.user.click(
      within(contents()).getByRole("button", { name: "Name" })
    );
    act(() => row(/^riley, /).focus());
    const read = r.transport.diskSpaceSubtree;
    const locate = r.transport.diskSpaceLocate;
    r.transport.diskSpaceLocate = async (host, report, parts, largest) => {
      const result = await locate(host, report, parts, largest);
      if (result.status === "ok" && parts.join("/") === "Users")
        return {
          status: "ok",
          data: { ...result.data, node: 99999, previous_bytes: 240000000000 },
        };
      return result;
    };
    r.transport.diskSpaceSubtree = async (host, report, node) => {
      const users = await locate(host, report, ["Users"], null);
      if (users.status === "ok") {
        if (node === 99999) return read(host, report, users.data.node);
        if (node === users.data.node) return read(host, report, null);
      }
      return read(host, report, node);
    };
    await r.user.click(screen.getByRole("button", { name: "Scan again" }));
    await screen.findByText(/Scanning · about/);
    await finish(r);
    await waitFor(() => expect(row(/^riley, /)).toHaveFocus());
    expect(
      within(contents()).getByRole("columnheader", { name: "Name" })
    ).toHaveAttribute("aria-sort", "ascending");
    expect(screen.getByText(/This folder.*down/)).toBeVisible();
    await r.user.click(row(/^riley, /));
    await screen.findByRole("heading", { name: "In riley" });
    expect(await screen.findByText(/This folder.*unchanged/)).toBeVisible();
  });

  it("returns to the nearest retained folder without claiming deletion", async () => {
    const r = setup();
    await scanBoot(r);
    await finish(r);
    await r.user.click(row(/^Users, /));
    await r.user.click(await screen.findByRole("row", { name: /^riley, / }));
    await screen.findByRole("heading", { name: "In riley" });
    const locate = r.transport.diskSpaceLocate;
    r.transport.diskSpaceLocate = async (host, id, parts, index) =>
      locate(host, id, [...parts.slice(0, 1), "gone"], index);
    await r.user.click(screen.getByRole("button", { name: "Scan again" }));
    await screen.findByText(/Scanning · about/);
    await finish(r);
    expect(
      await screen.findByText("Folder no longer shown. Returned to Users.")
    ).toBeVisible();
    expect(screen.getByRole("heading", { name: "In Users" })).toHaveFocus();
    expect(screen.queryByText(/This folder ·/)).toBeNull();
  });

  it("keeps independent navigation during a rescan", async () => {
    const r = setup();
    await scanBoot(r);
    await finish(r);
    await r.user.click(screen.getByRole("radio", { name: "Largest files" }));
    await r.user.click(screen.getByRole("button", { name: "Scan again" }));
    await screen.findByText(/Scanning · about/);
    await r.advance(MOCK_SCAN_MS - 100);
    await r.user.click(
      await screen.findByRole("row", { name: /^Users, .*folder$/ })
    );
    await screen.findByRole("heading", { name: "In Users" });
    await finish(r);
    expect(screen.getByRole("radio", { name: "Contents" })).toBeChecked();
    expect(
      await screen.findByRole("heading", { name: "In Users" })
    ).toBeVisible();
  });
});
describe("Disk space report", () => {
  it("fills the report in while scanning, then shows the finished breakdown", async () => {
    const r = setup();
    await scanBoot(r);
    expect(search(r).get("vol")).toBe("/");
    // Top-level folders are listed at once: a running one with what it has
    // so far, one the scan has not reached yet as waiting.
    expect(row(/^Users, scanning/)).toHaveTextContent(/MB so far/);
    expect(row(/^Applications, scanning, Waiting/)).toHaveTextContent(
      "Waiting"
    );
    expect(screen.getByRole("radio", { name: "Largest files" })).toBeDisabled();
    await finish(r);
    // The finished tree replaces the last in-progress poll.
    await waitFor(() =>
      expect(within(contents()).queryByText(/so far|Waiting/)).toBeNull()
    );
    expect(row(/^Other/)).toBeVisible();
    expect(row(/^Users, 234 GB, folder/)).toHaveTextContent("1,434");
    expect(
      screen.getByRole("img", { name: /^Treemap of Macintosh HD/ })
    ).toBeVisible();
    expect(screen.queryByText(/Scanning · about/)).toBeNull();
    expect(
      screen.getByText(/7 locations protected by macOS and 312 folders/)
    ).toBeVisible();
    await r.user.click(screen.getByText("Skipped folders"));
    expect(screen.getByText(/Protected by macOS: Desktop/)).toBeVisible();
  });

  it("does not open a folder that is still scanning", async () => {
    const r = setup();
    await scanBoot(r);
    act(() => row(/^Users, scanning/).focus());
    await r.user.keyboard("{Enter}");
    expect(
      screen.getByRole("navigation", { name: "Folder path" })
    ).not.toHaveTextContent("Users");
  });

  it("drills down and back up with Finder's keys and the breadcrumb", async () => {
    const r = setup();
    await scanBoot(r);
    await finish(r);
    const path = () => screen.getByRole("navigation", { name: "Folder path" });
    act(() => row(/^Users, /).focus());
    await r.user.keyboard("{Enter}");
    await waitFor(() => expect(path()).toHaveTextContent(/Macintosh HDUsers$/));
    act(() => row(/^riley, /).focus());
    await r.user.keyboard("{Meta>}{ArrowDown}{/Meta}");
    await waitFor(() => expect(path()).toHaveTextContent(/Usersriley$/));
    expect(row(/^Projects, /)).toBeVisible();
    act(() => row(/^Projects, /).focus());
    await r.user.keyboard("{Meta>}{ArrowUp}{/Meta}");
    await waitFor(() => expect(path()).not.toHaveTextContent("riley"));
    act(() => row(/^riley, /).focus());
    await r.user.keyboard("{Escape}");
    await waitFor(() =>
      expect(
        screen.getByRole("heading", { name: "In Macintosh HD" })
      ).toBeVisible()
    );
    await r.user.click(within(path()).getByRole("button", { name: "Volumes" }));
    expect(
      await screen.findByRole("button", { name: "Open report" })
    ).toBeVisible();
    expect(search(r).get("vol")).toBeNull();
    await r.user.click(screen.getByRole("button", { name: "Open report" }));
    expect(await screen.findByText("Used")).toBeVisible();
  });

  it("enters protected locations only when included", async () => {
    const r = setup();
    await r.user.click(
      await screen.findByText("Protected locations · 7 of 7 skipped")
    );
    await r.user.click(screen.getByRole("checkbox", { name: "Downloads" }));
    expect(
      screen.getByText("Protected locations · 6 of 7 skipped")
    ).toBeVisible();
    await scanBoot(r);
    await finish(r);
    expect(screen.getByText(/6 locations protected by macOS/)).toBeVisible();
    await r.user.click(screen.getByText("Skipped folders"));
    const note = screen.getByText(/Protected by macOS:/);
    expect(note).not.toHaveTextContent("Downloads");
    expect(note).toHaveTextContent("Documents");
  });

  it("lists the largest files and copies a path as Finder shows it", async () => {
    const r = setup();
    await scanBoot(r);
    await finish(r);
    await r.user.click(screen.getByRole("radio", { name: "Largest files" }));
    const table = await screen.findByRole("table", { name: "Largest files" });
    const first = within(table).getAllByRole("row")[1] as HTMLElement;
    expect(first).toHaveTextContent("census.parquet");
    expect(first).toHaveTextContent("Users/riley/Projects/opendata/data");
    await r.user.click(
      within(first).getByRole("button", {
        name: "Copy the path of census.parquet",
      })
    );
    await waitFor(async () =>
      expect(await navigator.clipboard.readText()).toBe(
        "/Users/riley/Projects/opendata/data/census.parquet"
      )
    );
    expect(screen.getByText("Path copied")).toBeVisible();
  });

  it("marks the volume being scanned and leads back to its scan", async () => {
    const r = setup();
    await scanBoot(r);
    const path = screen.getByRole("navigation", { name: "Folder path" });
    await r.user.click(within(path).getByRole("button", { name: "Volumes" }));
    // Another volume can't start while this one runs.
    expect(
      await screen.findByRole("button", { name: "Scan SanDisk Extreme" })
    ).toBeDisabled();
    expect(
      screen.queryByRole("button", { name: "Scan Macintosh HD" })
    ).toBeNull();
    await r.user.click(
      screen.getByRole("button", { name: "Show the scan of Macintosh HD" })
    );
    expect(await screen.findByText(/Scanning · about/)).toBeVisible();
    expect(search(r).get("vol")).toBe("/");
  });

  it("keeps the previous report when a rescan is cancelled", async () => {
    const r = setup();
    await scanBoot(r);
    await finish(r);
    await r.user.click(screen.getByRole("radio", { name: "Developer files" }));
    await screen.findByRole("table", { name: "Developer files" });
    await r.user.click(screen.getByRole("button", { name: "Scan again" }));
    await screen.findByText(/Scanning · about/);
    await r.user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(
      await screen.findByText(
        "The last scan was cancelled before it finished. The previous report is shown."
      )
    ).toBeVisible();
    expect(screen.getByText("Used")).toBeVisible();
    expect(
      await screen.findByRole("table", { name: "Developer files" })
    ).toBeVisible();
  });

  it("says why a scan failed when its volume disconnects", async () => {
    const r = setup("/", ["disk-space-eject"]);
    await r.user.click(
      await screen.findByRole("button", { name: "Scan SanDisk Extreme" })
    );
    await screen.findByText(/Scanning · about/);
    await r.advance(MOCK_SCAN_MS);
    expect(
      await screen.findByText(
        "Couldn't finish scanning SanDisk Extreme: the volume was disconnected."
      )
    ).toBeVisible();
    expect(
      screen.getByRole("region", { name: "Volumes to scan" })
    ).toBeVisible();
  });
});

describe("Disk space outside a local scan", () => {
  it("does not re-render a finished report on the 1 Hz tick", async () => {
    let commits = 0;
    const poll = installPollClock();
    let t = 1_700_000_000_000;
    const transport = createMockTransport({ now: () => t, autoTick: false });
    const r = renderWithProviders(
      <Profiler id="space" onRender={() => commits++}>
        <DiskSpaceRoute />
      </Profiler>,
      { transport, route: "/" }
    );
    await r.user.click(
      await screen.findByRole("button", { name: "Scan Macintosh HD" })
    );
    await screen.findByText(/Scanning · about/);
    t += MOCK_SCAN_MS;
    await poll();
    await screen.findByRole("button", { name: "Scan again" });
    await waitFor(() =>
      expect(within(contents()).queryByText("Scanning…")).toBeNull()
    );
    const before = commits;
    act(() => {
      for (let i = 0; i < 3; i++) transport.tick();
    });
    expect(commits).toBe(before);
  });
});
