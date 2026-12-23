import { createMockTransport } from "@core/mock-transport";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { renderWithProviders } from "@tests/test-utils";
import { Profiler, useState } from "react";
import { describe, expect, it } from "vitest";
import type { ColumnSort } from "~/components/data-table";
import { useProcessRows } from "~/hooks/use-process-interest";

import {
  apps,
  groupRows,
  ROWS,
  row,
  table,
} from "./process-group-table-test-fixtures";

describe("ProcessGroupTable selection", () => {
  it("selects a group's targets from its checkbox", () => {
    renderWithProviders(table(apps(ROWS), { selectable: true }));
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Select Google Chrome" })
    );
    expect(screen.getByText(/1 selected/i)).toBeVisible();
  });

  it("selects one member from its checkbox", () => {
    renderWithProviders(
      table(apps(ROWS), {
        selectable: true,
        rows: groupRows(apps(ROWS), { forcedOpen: () => true }),
      })
    );
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Select Chrome Helper (11)" })
    );
    expect(screen.getByText(/1 selected/i)).toBeVisible();
  });

  it("selects each group's quit targets and the listed members with the header checkbox", async () => {
    const { user } = renderWithProviders(
      table(apps(ROWS), { selectable: true })
    );
    const all = () =>
      screen.getByRole("checkbox", { name: "Select all matching processes" });
    // Collapsed, Chrome's helpers stay out, as Quit on Chrome leaves them.
    fireEvent.click(all());
    expect(screen.getByText(/3 selected/i)).toBeVisible();
    fireEvent.click(all());
    await user.click(
      screen.getByRole("button", { name: "Show Google Chrome processes" })
    );
    fireEvent.click(all());
    expect(screen.getByText(/5 selected/i)).toBeVisible();
  });

  it("disables a group row with no targets", () => {
    renderWithProviders(
      table(apps(ROWS), {
        selectable: true,
        rows: groupRows(apps(ROWS), {
          targets: (g) => (g.name === "Xcode" ? [] : g.quit),
        }),
      })
    );
    expect(
      screen.getByRole("checkbox", { name: "Select Xcode" })
    ).toBeDisabled();
  });

  it("explains a group or member that offers nothing where its actions would be", () => {
    renderWithProviders(
      table(apps(ROWS), {
        selectable: true,
        rows: groupRows(apps(ROWS), {
          forcedOpen: () => true,
          targets: (g) => (g.name === "Xcode" ? [] : g.quit),
          unavailable: () => "Not running",
          memberTargets: (p) => (p.pid === 12 ? [] : [p]),
          memberUnavailable: (p) => `Exited ${p.pid}`,
        }),
      })
    );
    const xcode = row("Xcode");
    const xcodeBox = within(xcode).getByRole("checkbox", {
      name: "Select Xcode",
    });
    expect(xcodeBox).toBeDisabled();
    expect(xcodeBox).toHaveAccessibleDescription("Not running");
    expect(within(xcode).getAllByText("Not running")).toHaveLength(2);
    const helper = row("Chrome Helper (GPU)");
    const helperBox = within(helper).getByRole("checkbox", {
      name: "Select Chrome Helper (GPU) (12)",
    });
    expect(helperBox).toBeDisabled();
    expect(helperBox).toHaveAccessibleDescription("Exited 12");
    // Rows with targets keep their actions, not the reason.
    expect(screen.getAllByText("Not running")).toHaveLength(2);
    expect(screen.queryByText("Exited 11")).toBeNull();
  });

  it("moves by arrow key onto a group with nothing to select that can open", () => {
    // A recorded app that is not running: no targets, but it lists processes.
    renderWithProviders(
      table(apps(ROWS), {
        selectable: true,
        rows: groupRows(apps(ROWS), {
          count: () => null,
          expandable: () => true,
          targets: (g) => (g.name === "Xcode" ? [] : g.quit),
          memberTargets: () => [],
        }),
      })
    );
    row("Google Chrome").focus();
    fireEvent.keyDown(row("Google Chrome"), { key: "ArrowDown" });
    expect(row("Xcode")).toHaveFocus();
    fireEvent.keyDown(row("Xcode"), { key: "ArrowRight" });
    expect(
      screen.getByRole("button", { name: "Hide Xcode processes" })
    ).toHaveAttribute("aria-expanded", "true");
    fireEvent.keyDown(row("Xcode"), { key: "ArrowDown" });
    expect(row("node")).toHaveFocus();
  });

  it("has no checkbox column when not selectable", () => {
    render(table(apps(ROWS)));
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("commits once per process frame while streaming", async () => {
    const transport = createMockTransport({ autoTick: false });
    let commits = 0;
    function Streaming() {
      const rows = useProcessRows() ?? ROWS;
      const [sort, setSort] = useState<ColumnSort<string>>({
        by: "cpu",
        dir: "desc",
      });
      return (
        <Profiler id="group-table" onRender={() => commits++}>
          {table(apps(rows), {
            selectable: true,
            height: 400,
            sort: { value: sort, onChange: setSort, client: true },
          })}
        </Profiler>
      );
    }
    const result = renderWithProviders(<Streaming />, { transport });
    await waitFor(() => expect(transport.subscriberCount()).toBe(1));
    act(() => transport.push({ kind: "processes", ts_ms: 1000, rows: ROWS }));
    for (let tick = 1; tick <= 3; tick++) {
      const before = commits;
      act(() =>
        transport.push({
          kind: "processes",
          ts_ms: 1000 + tick * 1000,
          rows: ROWS.map((p) => ({ ...p, cpu_pct: tick * 100 + p.pid })),
        })
      );
      expect(
        screen.getByRole("cell", { name: `${(tick * 100 + 20).toFixed(1)}` })
      ).toBeVisible();
      expect(commits - before).toBe(1);
    }
    result.unmount();
    transport.dispose();
  });
});

describe("ProcessGroupTable before selection is known", () => {
  it("renders nothing while selectable is null", () => {
    renderWithProviders(table(apps(ROWS), { selectable: null }));
    expect(screen.queryByRole("table")).toBeNull();
  });
});
