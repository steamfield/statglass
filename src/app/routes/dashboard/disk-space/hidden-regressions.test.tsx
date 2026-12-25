import type {
  SpaceNode,
  SpaceReport,
  SpaceVisibility,
} from "@core/generated/types";
import { screen, within } from "@testing-library/react";
import { renderWithProviders } from "@tests/test-utils";
import { describe, expect, it } from "vitest";
import { SpaceSummary } from "./_components/space-summary";
import { SpaceTable } from "./_components/space-table";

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
const note = () => screen.getByText(/^Other is used space/).textContent;

describe("the note on unreadable folders", () => {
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
