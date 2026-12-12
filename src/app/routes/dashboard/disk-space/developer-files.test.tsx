/** Completed-report behavior at the mock transport boundary. */
import { createMockTransport } from "@core/mock-transport";
import { act, screen, within } from "@testing-library/react";
import { renderWithProviders } from "@tests/test-utils";
import { expect, it, vi } from "vitest";
import DiskSpaceRoute from "./route";

it("expands measured developer folders and reports a stale reveal", async () => {
  const transport = createMockTransport({ spaceScan: "/", autoTick: false });
  const { user } = renderWithProviders(<DiskSpaceRoute />, {
    transport,
    route: "/?vol=/",
  });
  await user.click(
    await screen.findByRole("radio", { name: "Developer files" })
  );
  const table = await screen.findByRole("table", { name: "Developer files" });
  expect(within(table).getAllByRole("row")[1]).toHaveTextContent(
    /statglass.*17.2 GB.*1.4 GB.*18.6 GB/
  );
  expect(screen.getByText(/No earlier scan/)).toBeVisible();
  await user.click(within(table).getByRole("button", { name: "Dependencies" }));
  expect(within(table).getAllByRole("row")[1]).toHaveTextContent(
    /opendata.*9.1 GB/
  );
  act(() =>
    within(table)
      .getByRole("button", { name: /statglass/ })
      .focus()
  );
  await user.keyboard("{Enter}");
  expect(
    screen.getByText("/Users/riley/Projects/statglass/target")
  ).toBeVisible();
  vi.spyOn(transport, "diskSpaceRevealDeveloperFolder").mockRejectedValue(
    new Error("Folder changed. Scan again.")
  );
  await user.click(
    screen.getByRole("button", { name: /Reveal .*target in Finder/ })
  );
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Folder changed. Scan again."
  );
});

it("sorts signed changes with unmatched worktrees last and hides incomplete comparisons", async () => {
  const transport = createMockTransport({ spaceScan: "/", autoTick: false });
  const summary = {
    previous_ms: 1700000000000,
    shared_excluded: true,
    partial: true,
    truncated: false,
    rows: [
      {
        path: "/a/site",
        checkout: true,
        builds: 5000000000,
        dependencies: 0,
        previous_bytes: 6000000000,
        complete: true,
        folders: [],
      },
      {
        path: "/b/site",
        checkout: true,
        builds: 3000000000,
        dependencies: 0,
        previous_bytes: 1000000000,
        complete: true,
        folders: [],
      },
      {
        path: "/c/site",
        checkout: true,
        builds: 0,
        dependencies: 1000000000,
        previous_bytes: null,
        complete: false,
        folders: [],
      },
    ],
  };
  vi.spyOn(transport, "diskSpaceDeveloperFiles").mockResolvedValue({
    status: "ok",
    data: summary,
  });
  const { user } = renderWithProviders(<DiskSpaceRoute />, {
    transport,
    route: "/?vol=/",
  });
  await user.click(
    await screen.findByRole("radio", { name: "Developer files" })
  );
  await user.click(await screen.findByRole("button", { name: "Change" }));
  const values = () =>
    within(screen.getByRole("table", { name: "Developer files" }))
      .getAllByRole("row")
      .slice(1)
      .map((row) =>
        within(row)
          .getAllByRole("cell")
          .map((cell) => cell.textContent)
      );
  expect(values()).toEqual([
    ["site/b/site", "3.0 GB", "0 B", "3.0 GB", "+2.0 GB"],
    ["site/a/site", "5.0 GB", "0 B", "5.0 GB", "−1.0 GB"],
    [
      "site/c/sitePartial measurement",
      "—",
      "≥ 1.0 GB",
      "≥ 1.0 GB",
      "Can’t compare",
    ],
  ]);
  expect(screen.getByText(/Shared hard links excluded/)).toBeVisible();
  await user.click(screen.getByRole("radio", { name: "Contents" }));
  vi.spyOn(transport, "diskSpaceDeveloperFiles").mockResolvedValue({
    status: "ok",
    data: { ...summary, truncated: true },
  });
  await user.click(screen.getByRole("radio", { name: "Developer files" }));
  expect(
    await screen.findByText(/reached the developer folder limit/)
  ).toBeVisible();
  expect(values()).toEqual([
    ["site/a/site", "5.0 GB", "0 B", "5.0 GB", "Can’t compare"],
    ["site/b/site", "3.0 GB", "0 B", "3.0 GB", "Can’t compare"],
    [
      "site/c/sitePartial measurement",
      "—",
      "≥ 1.0 GB",
      "≥ 1.0 GB",
      "Can’t compare",
    ],
  ]);
});
