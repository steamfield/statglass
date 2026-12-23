import { recordedProcessStart } from "@core/chart-range";
import type { LiveProcess } from "@core/generated/types";
import { createMockTransport } from "@core/mock-transport";
import { act, screen, waitFor, within } from "@testing-library/react";
import { liveProcess } from "@tests/fixtures/processes";
import { renderWithProviders } from "@tests/test-utils";
import { Profiler } from "react";
import { RUNNING_APPS_VIEW } from "~/hooks/use-running-apps";
import { HistoricalUsageCard } from "./historical-usage-card";

import { NOW, RANGE, setup } from "./historical-usage-card-test-fixtures";

const compilerMain = liveProcess({
  pid: 9001,
  name: "Compiler",
  app: "Compiler",
  app_quit: true,
});
const compilerHelper = liveProcess({
  pid: 9002,
  name: "Compiler Helper",
  app: "Compiler",
  app_quit: false,
});

async function running(
  transport: ReturnType<typeof createMockTransport>,
  rows: LiveProcess[]
) {
  await waitFor(() => expect(transport.subscriberCount()).toBe(1));
  act(() => transport.push({ kind: "processes", ts_ms: NOW, rows }));
}

describe("recorded rows act on what is running now", () => {
  it("asks for every running process while it can quit them", async () => {
    const { transport } = setup();
    await screen.findByText("Compiler");
    await waitFor(() =>
      expect(
        transport.calls
          .filter((c) => c.command === "set_process_interest")
          .map((c) => c.args[2])
      ).toContainEqual(RUNNING_APPS_VIEW)
    );
  });

  it("quits a running app's quit targets after the dialog; an app not running offers nothing", async () => {
    const { transport, user } = setup();
    await screen.findByText("Compiler");
    await running(transport, [compilerMain, compilerHelper]);
    const browser = await screen.findByRole("checkbox", {
      name: "Select Browser",
    });
    expect(browser).toBeDisabled();
    expect(browser).toHaveAccessibleDescription("Not running");
    await user.click(screen.getByRole("checkbox", { name: "Select Compiler" }));
    expect(screen.getByText("1 selected")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Quit 1…" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(
      transport.calls.filter((c) => c.command === "process_signal")
    ).toEqual([]);
    await user.click(within(dialog).getByRole("button", { name: "Quit" }));
    await waitFor(() =>
      expect(
        transport.calls
          .filter((c) => c.command === "process_signal")
          .map((c) => c.args.slice(1))
      ).toEqual([[9001, compilerMain.start_time_us, "quit"]])
    );
  });

  it("keeps the selection across a sort by another metric, and closes open apps", async () => {
    const { transport, user, apps } = setup();
    await screen.findByText("Compiler");
    await running(transport, [compilerMain, compilerHelper]);
    await user.click(
      await screen.findByRole("checkbox", { name: "Select Compiler" })
    );
    await user.click(
      screen.getByRole("button", { name: "Show Compiler processes" })
    );
    await user.click(
      within(screen.getByRole("columnheader", { name: "Peak RAM" })).getByRole(
        "button"
      )
    );
    await waitFor(() =>
      expect(apps).toHaveBeenLastCalledWith(
        expect.objectContaining({ by: "memory" })
      )
    );
    await waitFor(() =>
      expect(
        screen.getByRole("columnheader", { name: /Peak RAM/ })
      ).toHaveAttribute("aria-sort", "descending")
    );
    expect(screen.getByText("1 selected")).toBeVisible();
    expect(
      await screen.findByRole("checkbox", { name: "Select Compiler" })
    ).toBeChecked();
    expect(
      screen.getByRole("button", { name: "Show Compiler processes" })
    ).toHaveAttribute("aria-expanded", "false");
  });

  it("selects a recorded process only while that same process runs", async () => {
    const { transport, user, processes } = setup();
    await screen.findByText("Compiler");
    await user.click(
      screen.getByRole("button", { name: "Show Compiler processes" })
    );
    await screen.findByText(/4000/);
    const page = await processes.mock.results[0]?.value;
    const first = page?.status === "ok" ? page.data.processes[0] : undefined;
    if (!first) throw new Error("no recorded process");
    await running(transport, [
      compilerMain,
      liveProcess({
        pid: first.pid,
        start_time_us: first.start_time_us,
        name: "Compiler",
        app: "Compiler",
        app_quit: false,
      }),
    ]);
    expect(
      await screen.findByRole("checkbox", { name: "Select Compiler (4000)" })
    ).toBeEnabled();
    const exited = screen.getByRole("checkbox", {
      name: "Select Compiler (4001)",
    });
    expect(exited).toBeDisabled();
    expect(exited).toHaveAccessibleDescription("Not running");
  });

  /** A live process standing for a recorded one: same pid and start time. */
  const runningAs = (p: { pid: number; start_time_us: number }) =>
    liveProcess({
      pid: p.pid,
      start_time_us: p.start_time_us,
      name: "Compiler",
      app: "Compiler",
      app_quit: false,
    });

  it("adds processes from Load more to Command-A", async () => {
    const { transport, user, processes } = setup();
    await screen.findByText("Compiler");
    await user.click(
      screen.getByRole("button", { name: "Show Compiler processes" })
    );
    await screen.findByText("4002");
    const request = processes.mock.calls[0]?.[0];
    const first = await processes.mock.results[0]?.value;
    if (!request || first?.status !== "ok") throw new Error("no first page");
    // Read the next page ahead, so a process from it runs before it lists.
    const second = await transport.queryUsageProcesses({
      ...request,
      cursor: first.data.next_cursor,
    });
    const [listed] = first.data.processes;
    const later = second.status === "ok" ? second.data.processes[0] : null;
    if (!listed || !later) throw new Error("no recorded processes");
    await running(transport, [
      compilerMain,
      runningAs(listed),
      runningAs(later),
    ]);
    await user.click(screen.getByRole("checkbox", { name: "Select Compiler" }));
    await user.keyboard("{Meta>}a{/Meta}");
    // Compiler's quit target and the one listed process that runs.
    expect(screen.getByText("2 selected")).toBeVisible();
    await user.click(
      screen.getByRole("button", { name: "Load more recorded processes" })
    );
    await screen.findByText(String(later.pid));
    // Load more took focus; Command-A works from a row.
    act(() =>
      screen.getByRole("checkbox", { name: "Select Compiler" }).focus()
    );
    await user.keyboard("{Meta>}a{/Meta}");
    expect(screen.getByText("3 selected")).toBeVisible();
  });

  it("says nothing is running only once the running processes are known", async () => {
    const { transport } = setup();
    // Hold back the batch the host sends as soon as the interest registers.
    vi.spyOn(transport, "setProcessInterest").mockReturnValue(
      new Promise(() => undefined)
    );
    const browser = await screen.findByRole("checkbox", {
      name: "Select Browser",
    });
    expect(browser).toBeDisabled();
    expect(screen.queryByText("Not running")).toBeNull();
    await running(transport, [compilerMain]);
    expect(
      screen.getByRole("checkbox", { name: "Select Browser" })
    ).toHaveAccessibleDescription("Not running");
  });

  it("names when each recorded process started, beside its pid", async () => {
    const { user, processes } = setup();
    await screen.findByText("Compiler");
    await user.click(
      screen.getByRole("button", { name: "Show Compiler processes" })
    );
    const pid = await screen.findByText("4000");
    const page = await processes.mock.results[0]?.value;
    const first = page?.status === "ok" ? page.data.processes[0] : undefined;
    if (!first) throw new Error("no recorded process");
    const started = `Started ${recordedProcessStart(first.start_time_us)}`;
    expect(pid).toHaveAttribute("title", started);
    expect(pid).toHaveTextContent(`4000, ${started}`);
  });

  it("shows recorded apps without selection when the edition cannot be read", async () => {
    const transport = createMockTransport({ now: () => NOW, autoTick: false });
    transport.getEdition = () => Promise.reject(new Error("edition offline"));
    renderWithProviders(<HistoricalUsageCard range={RANGE} by="cpu" />, {
      transport,
    });
    expect(await screen.findByText("Compiler")).toBeVisible();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByText("Loading recorded apps…")).toBeNull();
  });

  it("offers no selection where this build cannot quit", async () => {
    const transport = createMockTransport({
      now: () => NOW,
      autoTick: false,
      scenarios: ["appstore"],
    });
    renderWithProviders(<HistoricalUsageCard range={RANGE} by="cpu" />, {
      transport,
    });
    await screen.findByText("Compiler");
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(
      transport.calls
        .filter((c) => c.command === "set_process_interest")
        .map((c) => c.args[2])
    ).not.toContainEqual(RUNNING_APPS_VIEW);
  });
});

describe("recorded rows on the live process stream", () => {
  it("does not re-render on a live tick that starts or ends no process", async () => {
    const transport = createMockTransport({ now: () => NOW, autoTick: false });
    let commits = 0;
    const { user } = renderWithProviders(
      <Profiler id="recorded" onRender={() => commits++}>
        <HistoricalUsageCard range={RANGE} by="cpu" />
      </Profiler>,
      { transport }
    );
    await screen.findByText("Compiler");
    await user.click(
      screen.getByRole("button", { name: "Show Compiler processes" })
    );
    await screen.findByText("4002");
    await running(transport, [compilerMain, compilerHelper]);
    await screen.findByRole("checkbox", { name: "Select Compiler" });
    for (let tick = 1; tick <= 3; tick++) {
      const before = commits;
      act(() =>
        transport.push({
          kind: "processes",
          ts_ms: NOW + tick * 1000,
          rows: [
            { ...compilerMain, cpu_pct: tick * 10 },
            { ...compilerHelper, cpu_pct: tick * 5 },
          ],
        })
      );
      expect(commits - before).toBe(0);
    }
  });

  it("does not re-render when a process outside the listed apps and processes starts or exits", async () => {
    const transport = createMockTransport({ now: () => NOW, autoTick: false });
    let commits = 0;
    const { user } = renderWithProviders(
      <Profiler id="recorded" onRender={() => commits++}>
        <HistoricalUsageCard range={RANGE} by="cpu" />
      </Profiler>,
      { transport }
    );
    await screen.findByText("Compiler");
    await user.click(
      screen.getByRole("button", { name: "Show Compiler processes" })
    );
    await screen.findByText("4002");
    await running(transport, [compilerMain, compilerHelper]);
    await screen.findByRole("checkbox", { name: "Select Compiler" });
    const terminal = liveProcess({
      pid: 7001,
      name: "Terminal",
      app: "Terminal",
    });
    const before = commits;
    for (const rows of [
      [compilerMain, compilerHelper, terminal],
      [compilerMain, compilerHelper],
    ]) {
      act(() => transport.push({ kind: "processes", ts_ms: NOW + 1000, rows }));
    }
    expect(commits - before).toBe(0);
    // A listed app's quit target exiting does change what its row offers.
    act(() =>
      transport.push({
        kind: "processes",
        ts_ms: NOW + 2000,
        rows: [compilerHelper, terminal],
      })
    );
    expect(commits).toBeGreaterThan(before);
  });
});
