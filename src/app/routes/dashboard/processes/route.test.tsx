import { displayUnits, formatRate } from "@core/format";
import {
  BACKGROUND_PROCESSES,
  IDLE_PROCESSES,
  PROCESSES,
  withNetRates,
} from "@core/mock/fixtures";
import { withAppQuit } from "@core/mock/usage";
import { createMockTransport } from "@core/mock-transport";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Toaster } from "~/components/ui/sonner";
import { renderWithProviders } from "../../../../../tests/test-utils";
import ProcessesRoute from "./route";

function renderPage() {
  return renderWithProviders(
    <>
      <ProcessesRoute />
      <Toaster />
    </>
  );
}

const fixture = (name: string) => {
  const p = PROCESSES.find((row) => row.name === name);
  if (!p) throw new Error(`no fixture ${name}`);
  return p;
};

const signals = (calls: { command: string; args: unknown[] }[]) =>
  calls.filter((c) => c.command === "process_signal");

describe("Processes page", () => {
  it("lists every process the mock sends and counts them", async () => {
    renderPage();
    expect(
      await screen.findByRole("cell", { name: /Xcode/ })
    ).toBeInTheDocument();
    expect(screen.getByText(/^\d+ processes · [\d,]+ threads$/)).toBeVisible();
    expect(
      screen.getByText(/processes owned by other users are hidden/i)
    ).toBeVisible();
  });

  it("filters by app name, keeping the whole group", async () => {
    const { user } = renderPage();
    await screen.findByRole("cell", { name: /Xcode/ });
    const search = screen.getByRole("searchbox", { name: /search processes/i });

    await user.type(search, "safari");
    expect(screen.queryByRole("cell", { name: /Xcode/ })).toBeNull();
    expect(
      screen.getByRole("cell", { name: /^Safari\s*\d+ processes$/ })
    ).toBeVisible();
    const members = IDLE_PROCESSES.filter((p) => p.app === "Safari").length + 2;
    expect(
      screen.getByText(new RegExp(`^${members} of [\\d,]+ processes`))
    ).toBeVisible();
  });

  it("finds a member by PID and lists it under its open group", async () => {
    const { user } = renderPage();
    await screen.findByRole("cell", { name: /Xcode/ });
    await user.type(
      screen.getByRole("searchbox", { name: /search processes/i }),
      "2240"
    );
    // The search holds the group open, so it offers no toggle to close it.
    expect(
      screen.queryByRole("button", { name: /Xcode processes/ })
    ).toBeNull();
    expect(
      screen.getByRole("cell", { name: /SourceKitService/ })
    ).toBeVisible();
    expect(screen.queryByRole("cell", { name: /^Safari/ })).toBeNull();
    expect(screen.getByText(/^1 of [\d,]+ processes/)).toBeVisible();
  });

  it("groups an app's helpers under one row that expands", async () => {
    const { user } = renderPage();
    await screen.findByRole("cell", { name: /Xcode/ });
    const helpers = IDLE_PROCESSES.filter((p) => p.app === "Google Chrome");
    await user.type(
      screen.getByRole("searchbox", { name: /search processes/i }),
      "google chrome"
    );
    expect(screen.getByText(`${helpers.length} processes`)).toBeVisible();
    await user.click(
      screen.getByRole("button", { name: "Show Google Chrome processes" })
    );
    expect(
      screen.getAllByRole("cell", { name: /Google Chrome Helper \(Renderer\)/ })
        .length
    ).toBeGreaterThan(0);
  });

  it("selects every member of an app with no main executable from its row", async () => {
    const { user } = renderPage();
    await screen.findByRole("cell", { name: /Xcode/ });
    const helpers = IDLE_PROCESSES.filter((p) => p.app === "Google Chrome");
    await user.type(
      screen.getByRole("searchbox", { name: /search processes/i }),
      "google chrome"
    );
    await user.click(
      screen.getByRole("checkbox", { name: "Select Google Chrome" })
    );
    expect(screen.getByText(`${helpers.length} selected`)).toBeVisible();
  });

  it("keeps a ticked app's main in Command-A while a member search hides it", async () => {
    const { user } = renderPage();
    await screen.findByRole("cell", { name: /Xcode/ });
    await user.type(
      screen.getByRole("searchbox", { name: /search processes/i }),
      "2240"
    );
    await user.click(screen.getByRole("checkbox", { name: "Select Xcode" }));
    expect(screen.getByText("1 selected")).toBeVisible();
    await user.keyboard("{Meta>}a{/Meta}");
    // SourceKitService, listed, and Xcode's main, which the search hides.
    expect(screen.getByText("2 selected")).toBeVisible();
  });

  it("selects with Command-A what each app's Quit acts on, not a collapsed app's helpers", async () => {
    const { user } = renderPage();
    await screen.findByRole("cell", { name: /Xcode/ });
    await user.click(screen.getByRole("checkbox", { name: "Select Xcode" }));
    await user.keyboard("{Meta>}a{/Meta}");
    const all = [...PROCESSES, ...BACKGROUND_PROCESSES, ...IDLE_PROCESSES];
    const quit = withAppQuit(all).filter((p) => p.app_quit);
    expect(quit.length).toBeLessThan(all.length);
    expect(screen.getByText(`${quit.length} selected`)).toBeVisible();
  });

  it("selects only the main executable of a bundled app", async () => {
    const { user } = renderPage();
    await screen.findByRole("cell", { name: /Xcode/ });
    await user.click(screen.getByRole("checkbox", { name: "Select Xcode" }));
    expect(screen.getByText("1 selected")).toBeVisible();
  });

  it("shows listening ports, finds a process by port, and has no wake-ups column", async () => {
    const { user, transport } = renderPage();
    await screen.findByRole("cell", { name: /Xcode/ });
    expect(screen.getByRole("columnheader", { name: "Port" })).toBeVisible();
    expect(
      screen.queryByRole("columnheader", { name: /wake-ups/i })
    ).toBeNull();
    expect(
      transport.calls.find((c) => c.command === "set_process_interest")?.args[2]
    ).toMatchObject({ ports: true });
    expect(
      await screen.findByRole("cell", { name: "3000, 5173" })
    ).toBeVisible();

    await user.type(
      screen.getByRole("searchbox", { name: /search processes/i }),
      "5432"
    );
    expect(
      screen.getByRole("cell", { name: /com\.docker\.backend/ })
    ).toBeVisible();
    expect(screen.getByText(/^1 of \d+ processes/)).toBeVisible();
  });

  it("switches columns and default sort with the column set", async () => {
    const { user } = renderPage();
    await screen.findByRole("cell", { name: /Xcode/ });
    await user.click(screen.getByRole("radio", { name: "Disk" }));
    expect(
      screen.getByRole("columnheader", { name: /Disk total/ })
    ).toHaveAttribute("aria-sort", "descending");
    expect(screen.queryByRole("columnheader", { name: /Threads/ })).toBeNull();
  });

  it("sends Quit only after the dialog is confirmed", async () => {
    const { user, transport } = renderPage();
    const xcode = fixture("Xcode");
    await user.click(
      await screen.findByRole("button", { name: "Quit Xcode (2214)" })
    );
    const dialog = await screen.findByRole("alertdialog", {
      name: "Quit Xcode?",
    });
    expect(dialog).toHaveTextContent("PID 2214");
    expect(signals(transport.calls)).toEqual([]);

    await user.click(within(dialog).getByRole("button", { name: "Quit" }));
    await waitFor(() =>
      expect(signals(transport.calls)).toEqual([
        {
          command: "process_signal",
          args: [expect.any(String), 2214, xcode.start_time_us, "quit"],
        },
      ])
    );
    expect(await screen.findByText("Asked Xcode (2214) to quit")).toBeVisible();
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  });

  it("sends nothing when the dialog is cancelled", async () => {
    const { user, transport } = renderPage();
    await user.click(
      await screen.findByRole("button", { name: "Force Quit Xcode (2214)" })
    );
    const dialog = await screen.findByRole("alertdialog", {
      name: "Force quit Xcode?",
    });
    expect(dialog).toHaveTextContent(
      "Unsaved data in this process will be lost."
    );
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(signals(transport.calls)).toEqual([]);
  });

  it("disables both actions for refused processes and explains why", async () => {
    const { user, transport } = renderPage();
    const quit = await screen.findByRole("button", {
      name: "Quit kernel_task (0)",
    });
    expect(quit).toHaveAttribute("aria-disabled", "true");
    expect(
      screen.getByRole("button", { name: "Force Quit WindowServer (391)" })
    ).toHaveAttribute("aria-disabled", "true");

    await user.click(quit);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    act(() => {
      quit.blur();
      quit.focus();
    });
    expect(
      (await screen.findAllByText(/kernel_task is the macOS kernel/))[0]
    ).toBeInTheDocument();
    expect(signals(transport.calls)).toEqual([]);
  });

  it("shows the EPERM toast for another user's process", async () => {
    const { user } = renderPage();
    await user.click(
      await screen.findByRole("button", { name: "Quit mds_stores (466)" })
    );
    const dialog = await screen.findByRole("alertdialog");
    await user.click(within(dialog).getByRole("button", { name: "Quit" }));
    const toast = await screen.findByText(
      "StatGlass can't quit processes owned by another user"
    );
    expect(toast).toBeVisible();
    expect(toast.closest("[data-sonner-toast]")).toHaveAttribute(
      "data-type",
      "error"
    );
  });

  it("offers the same actions in the row context menu", async () => {
    const { user, transport } = renderPage();
    const cell = await screen.findByRole("cell", { name: /Figma/ });
    fireEvent.contextMenu(cell);
    const menu = await screen.findByRole("menu");
    await user.click(
      within(menu).getByRole("menuitem", { name: "Force Quit…" })
    );
    const dialog = await screen.findByRole("alertdialog", {
      name: "Force quit Figma?",
    });
    await user.click(
      within(dialog).getByRole("button", { name: "Force Quit" })
    );
    await waitFor(() =>
      expect(signals(transport.calls)[0]?.args.slice(1, 2)).toEqual([1712])
    );
  });
});

describe("Processes page, network columns (D-081)", () => {
  const views = (calls: { command: string; args: unknown[] }[]) =>
    calls
      .filter((c) => c.command === "set_process_interest")
      .map((c) => c.args[2] as { network?: boolean } | null);

  it("shows down, up and total by process and asks for rates while the set is on", async () => {
    const { user, transport } = renderPage();
    await screen.findByRole("cell", { name: /Xcode/ });
    expect(views(transport.calls).at(-1)?.network).toBeUndefined();
    await user.click(screen.getByRole("radio", { name: "Network" }));
    await waitFor(() =>
      expect(views(transport.calls).at(-1)?.network).toBe(true)
    );
    expect(
      screen.getByRole("columnheader", { name: /Net total/ })
    ).toHaveAttribute("aria-sort", "descending");
    // The mock's next batch carries rates now that the view asks for them.
    act(() => transport.tick());
    const table = screen.getByRole("table", { name: "Processes" });
    await waitFor(() =>
      expect(within(table).getAllByRole("row")[1]?.textContent).toContain(
        "Safari"
      )
    );
    // The Safari row sums its members' down and up rates.
    const safari = withNetRates(
      [...PROCESSES, ...BACKGROUND_PROCESSES, ...IDLE_PROCESSES].filter(
        (p) => p.app === "Safari"
      )
    ).reduce((n, p) => n + (p.net_rx_bps ?? 0) + (p.net_tx_bps ?? 0), 0);
    expect(
      within(within(table).getAllByRole("row")[1] as HTMLElement).getByText(
        formatRate(safari, { units: displayUnits(null).rate })
      )
    ).toBeVisible();
    expect(screen.getByText(/cover your processes only/)).toBeVisible();

    await user.click(screen.getByRole("radio", { name: "CPU" }));
    await waitFor(() =>
      expect(views(transport.calls).at(-1)?.network).toBeUndefined()
    );
  });

  it("has no Network set when the host cannot attribute traffic", async () => {
    renderWithProviders(<ProcessesRoute />, {
      transportOptions: { scenarios: ["no-process-network"] },
    });
    await screen.findByRole("cell", { name: /Xcode/ });
    expect(screen.getByRole("radio", { name: "Disk" })).toBeVisible();
    expect(screen.queryByRole("radio", { name: "Network" })).toBeNull();
  });
});

describe("Processes page, GPU column (D-085)", () => {
  const views = (calls: { command: string; args: unknown[] }[]) =>
    calls
      .filter((c) => c.command === "set_process_interest")
      .map((c) => c.args[2] as { gpu?: boolean } | null);

  it("shows GPU share by process and asks for it while the set is on", async () => {
    const { user, transport } = renderPage();
    await screen.findByRole("cell", { name: /Xcode/ });
    expect(views(transport.calls).at(-1)?.gpu).toBeUndefined();
    await user.click(screen.getByRole("radio", { name: "GPU" }));
    await waitFor(() => expect(views(transport.calls).at(-1)?.gpu).toBe(true));
    expect(screen.getByRole("columnheader", { name: /% GPU/ })).toHaveAttribute(
      "aria-sort",
      "descending"
    );
    // The mock answers a view that starts asking for GPU time at once.
    const table = screen.getByRole("table", { name: "Processes" });
    await waitFor(() =>
      expect(within(table).getAllByRole("row")[1]?.textContent).toContain(
        "WindowServer"
      )
    );
    expect(within(table).getAllByRole("row")[1]?.textContent).toContain("14.2");
    expect(screen.getByText(/long GPU compute job/)).toBeVisible();

    await user.click(screen.getByRole("radio", { name: "CPU" }));
    await waitFor(() =>
      expect(views(transport.calls).at(-1)?.gpu).toBeUndefined()
    );
  });

  it("has no GPU set when the host cannot attribute GPU time", async () => {
    renderWithProviders(<ProcessesRoute />, {
      transportOptions: { scenarios: ["no-process-gpu"] },
    });
    await screen.findByRole("cell", { name: /Xcode/ });
    expect(screen.getByRole("radio", { name: "Network" })).toBeVisible();
    expect(screen.queryByRole("radio", { name: "GPU" })).toBeNull();
  });
});

describe("Processes page, App Store edition (D-065)", () => {
  it("has no Quit or Force Quit when the edition cannot signal", async () => {
    renderWithProviders(<ProcessesRoute />, {
      transportOptions: { scenarios: ["appstore"] },
    });
    const cell = await screen.findByRole("cell", { name: /Xcode/ });
    expect(screen.queryByRole("button", { name: /Quit Xcode/ })).toBeNull();
    fireEvent.contextMenu(cell);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("drops the actions when process_signal answers unavailable", async () => {
    // An edition answer that disagrees with the command: the command wins.
    const transport = createMockTransport({
      scenarios: ["appstore"],
      autoTick: false,
    });
    transport.getEdition = async () => ({
      listeners: true,
      process_signal: true,
      disk_space: true,
    });
    const { user } = renderWithProviders(
      <>
        <ProcessesRoute />
        <Toaster />
      </>,
      { transport }
    );
    await user.click(
      await screen.findByRole("button", { name: "Quit Xcode (2214)" })
    );
    const dialog = await screen.findByRole("alertdialog");
    await user.click(within(dialog).getByRole("button", { name: "Quit" }));
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: /Quit Xcode/ })).toBeNull()
    );
    expect(screen.getByRole("cell", { name: /Xcode/ })).toBeVisible();
  });
});
