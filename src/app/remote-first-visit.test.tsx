import type { ScenarioName } from "@core/mock/fixtures";
import { createMockTransport } from "@core/mock-transport";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { onTestFinished } from "vitest";
import { App } from "./app";

/** Moves the app's and the mock's clock together: frames, chunks and queries run. */
const pass = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

const main = () => screen.getByRole("main");
const loadingCharts = () =>
  main().querySelectorAll("[data-chart-loading]").length;
/** Lines that cross the whole plot, not the stub of a few live frames. */
const fullLines = () =>
  [...main().querySelectorAll("path[data-line]")].filter((path) =>
    /^M0,.*L1000,/.test(path.getAttribute("d") ?? "")
  ).length;

async function openApp(scenarios: ScenarioName[], initialEntry: string) {
  vi.useFakeTimers();
  const transport = createMockTransport({
    scenarios,
    autoTick: true,
    historyRows: 3600,
  });
  const view = render(<App transport={transport} router={{ initialEntry }} />);
  onTestFinished(() => {
    view.unmount();
    transport.dispose();
    vi.useRealTimers();
  });
  await pass(500);
  return transport;
}

/** Opens a page from the sidebar, whose links also read out the module's value. */
function openPage(name: string) {
  const link = within(screen.getByRole("navigation"))
    .getAllByRole("link")
    .find((a) => a.textContent?.startsWith(name));
  if (!link) throw new Error(`Missing ${name}`);
  fireEvent.click(link);
}

/** Opens a host's Overview from its row on the Hosts page. */
async function viewMetrics(host: string) {
  const row = screen.getByRole("heading", { name: host }).closest("section");
  if (!row) throw new Error(`Missing ${host}`);
  fireEvent.click(within(row).getByRole("button", { name: "View metrics" }));
  await pass(1);
}

describe("the first visit to a remote host", () => {
  // The host's ring holds only summary rows until its history lands, 4 s after the
  // window opens.
  it.each([
    { page: "Overview", charts: 4, lines: 5 },
    { page: "CPU", charts: 2, lines: 2 },
    { page: "Memory", charts: 2, lines: 3 },
    { page: "Power & Sensors", charts: 2, lines: 1 },
    { page: "Network", charts: 1, lines: 0 },
  ])(
    "shows $page loading until its history arrives",
    async ({ page, charts, lines }) => {
      await openApp(["remote-first-visit"], "/dashboard/hosts");
      await viewMetrics("first-visit");
      if (page !== "Overview") openPage(page);
      for (const ms of [1, 999, 1000, 1500]) {
        await pass(ms);
        expect(loadingCharts()).toBe(charts);
        expect(main().querySelector("path[data-line]")).toBeNull();
      }
      await pass(2000);
      expect(loadingCharts()).toBe(0);
      expect(fullLines()).toBe(lines);
    }
  );

  it("shows the charts loading again on the next visit", async () => {
    await openApp(["remote-first-visit"], "/dashboard/hosts");
    await viewMetrics("first-visit");
    await pass(6000);
    openPage("Hosts");
    await pass(500);
    await viewMetrics("This Mac");
    await pass(500);
    openPage("Hosts");
    await pass(500);
    await viewMetrics("first-visit");
    expect(loadingCharts()).toBe(4);
    await pass(1500);
    expect(loadingCharts()).toBe(0);
    expect(fullLines()).toBe(5);
  });

  it("stops loading when the host says no history is coming", async () => {
    // As the host's own peer, so the message goes to the window that waits.
    const transport = await openApp(
      ["linux", "remote-first-visit"],
      "/dashboard/cpu"
    );
    expect(loadingCharts()).toBe(2);
    act(() =>
      transport.push({
        kind: "backfill_plan",
        recent_rows: 0,
        earlier_start_ms: null,
      })
    );
    expect(loadingCharts()).toBe(0);
  });
});

it.each([{ page: "Overview" }, { page: "Disk" }, { page: "CPU" }])(
  "doesn't show $page loading for a host that can't be reached",
  async ({ page }) => {
    await openApp(["host-offline-history"], "/dashboard/hosts");
    await viewMetrics("M4 Mini");
    if (page !== "Overview") openPage(page);
    for (const ms of [500, 5000, 15_000]) {
      await pass(ms);
      expect(
        within(main()).getAllByRole("img", { name: /last 15 minutes/ })
      ).not.toHaveLength(0);
      expect(loadingCharts()).toBe(0);
    }
  }
);
