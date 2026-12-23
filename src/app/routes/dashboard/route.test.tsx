import { createMockTransport } from "@core/mock-transport";
import { GITHUB_ISSUES_URL } from "@core/star-prompt";
import { act, screen, waitFor, within } from "@testing-library/react";
import { Profiler } from "react";
import { Route, Routes } from "react-router";
import { Toaster } from "~/components/ui/sonner";
import { HostSelectionContext } from "~/lib/host-selection";
import { HostStoreProvider } from "~/stores/host-store";
import { renderWithProviders } from "../../../../tests/test-utils";
import ContainersRoute from "./containers/route";
import DiskSpaceRoute from "./disk-space/route";
import { RemoteHostCard } from "./hosts/_components/host-cards";
import ProcessesRoute from "./processes/route";
import DashboardLayout from "./route";

function renderShell(
  scenarios: Parameters<typeof renderWithProviders>[1] = {}
) {
  return renderWithProviders(<DashboardLayout />, {
    route: "/dashboard/overview",
    ...scenarios,
  });
}

const sidebarLinks = () =>
  within(screen.getByRole("navigation"))
    .getAllByRole("link")
    .map((a) => a.textContent ?? "");

describe("Dashboard shell", () => {
  it("follows navigate-requested to a dashboard route", async () => {
    const { transport, router } = renderShell();
    act(() => transport.requestNavigate("/dashboard/settings"));
    expect(router.state.location.pathname).toBe("/dashboard/settings");
  });

  it("ignores navigate-requested for a route outside the dashboard", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { transport, router } = renderShell();
    act(() => transport.requestNavigate("/popover"));
    expect(router.state.location.pathname).toBe("/dashboard/overview");
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("lists every module on a supported MacBook", async () => {
    renderShell();
    await waitFor(() =>
      expect(sidebarLinks().join("|")).toMatch(/Power & Sensors.*Battery/)
    );
  });

  it("leaves Battery out on a Mac without one", async () => {
    renderShell({ transportOptions: { scenarios: ["no-battery"] } });
    // Every module reads "on" until capabilities arrive, then Battery goes.
    await waitFor(() =>
      expect(sidebarLinks().some((t) => t.startsWith("Battery"))).toBe(false)
    );
    const links = within(screen.getByRole("navigation")).getAllByRole("link");
    expect(links.map((link) => link.getAttribute("href"))).toContain(
      "/dashboard/disk"
    );
  });

  it("leaves Power & Sensors out on an unknown chip", async () => {
    renderShell({ transportOptions: { scenarios: ["unknown-chip"] } });
    await waitFor(() =>
      expect(sidebarLinks().some((t) => t.startsWith("Power"))).toBe(false)
    );
    expect(sidebarLinks().some((t) => t.startsWith("Battery"))).toBe(true);
  });

  it("opens GitHub Issues when the sidebar Feedback action is clicked", async () => {
    const { transport, user } = renderShell();
    const feedback = screen.getByRole("button", { name: "Feedback" });
    await user.click(feedback);
    expect(transport.calls).toContainEqual({
      command: "open_url",
      args: [GITHUB_ISSUES_URL],
    });
  });

  it("explains the Feedback action on hover", async () => {
    const { user } = renderShell();
    await user.hover(screen.getByRole("button", { name: "Feedback" }));
    expect(
      await screen.findByText(
        "Have an issue or want a feature? File feedback on GitHub."
      )
    ).toBeInTheDocument();
  });

  it("says so quietly when Feedback can't open the browser", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const transport = createMockTransport({ scenarios: ["paused"] });
    transport.openUrl = async () => {
      throw new Error("no browser");
    };
    const { user } = renderWithProviders(
      <>
        <DashboardLayout />
        <Toaster />
      </>,
      { transport, route: "/dashboard/overview" }
    );
    await user.click(screen.getByRole("button", { name: "Feedback" }));
    expect(await screen.findByText("Couldn't open link.")).toBeInTheDocument();
    error.mockRestore();
    transport.dispose();
  });
});

it("keeps the dashboard shell stable when polls change only card facts", async () => {
  vi.useFakeTimers();
  const transport = createMockTransport({
    scenarios: ["multi-host", "paused"],
    historyRows: 60,
  });
  const list = transport.listRemoteHosts;
  let polls = 0;
  let connectionChanged = false;
  transport.listRemoteHosts = async () =>
    (await list()).map((host) => ({
      ...host,
      status: {
        ...host.status,
        last_seen_ms: ++polls,
        cpu_pct: polls,
        vitals: { ...host.status.vitals, load_1m: polls },
        update: {
          target: "1.0.0",
          phase: { kind: "uploading", sent_bytes: polls, total_bytes: 100 },
        },
        state: connectionChanged ? "offline" : host.status.state,
      },
    }));
  let renders = 0;
  let mounted: ReturnType<typeof renderWithProviders> | undefined;
  try {
    await act(async () => {
      mounted = renderWithProviders(
        <Profiler id="dashboard" onRender={() => renders++}>
          <DashboardLayout />
        </Profiler>,
        {
          transport,
          route: "/dashboard/hosts",
        }
      );
    });
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(polls).toBeGreaterThan(0);
    const before = renders;
    const beforePolls = polls;
    await act(() => vi.advanceTimersByTimeAsync(5001));
    expect(polls).toBeGreaterThan(beforePolls);
    expect(renders).toBe(before);
    connectionChanged = true;
    await act(() => vi.advanceTimersByTimeAsync(5001));
    expect(renders).toBeGreaterThan(before);
  } finally {
    mounted?.unmount();
    transport.dispose();
    vi.useRealTimers();
  }
});

it("refreshes host status on a mock push and derives updating from Rust status", async () => {
  const transport = createMockTransport({
    scenarios: ["multi-host"],
    windowLabel: "popover",
    historyRows: 60,
  });
  const mounted = renderWithProviders(
    <RemoteHostCard id="remote-studio" origin="tl" />,
    { transport }
  );
  try {
    await screen.findByRole("region", { name: "Studio Mac" });
    expect(
      screen.queryByRole("button", { name: "Updating…" })
    ).not.toBeInTheDocument();
    act(() =>
      transport.pushRemoteStatus("remote-studio", {
        update: { target: "1.0.0", phase: { kind: "reconnecting" } },
      })
    );
    expect(
      await screen.findByRole("button", { name: "Updating…" })
    ).toBeDisabled();
    expect(screen.getByText("Updating to 1.0.0 · Reconnecting")).toBeVisible();
    act(() => transport.pushRemoteStatus("remote-studio", { update: null }));
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "Updating…" })
      ).not.toBeInTheDocument()
    );
  } finally {
    mounted.unmount();
    transport.dispose();
  }
});

const REMOTE_HOST = "remote-linux";
const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const card = () => screen.queryByRole("region", { name: "Host connection" });
/** The page below its header and banners. */
const body = () => document.querySelector("[data-enter-group]");

/** Opens a page of a connected remote host. `push` changes the host's status. */
async function openPage(path: string, title: string) {
  vi.useFakeTimers({ now: 1_795_000_000_000 });
  const transport = createMockTransport({
    scenarios: ["linux-host"],
    autoTick: false,
    historyRows: 60,
  });
  const hosts = await transport.listHosts();
  const view = renderWithProviders(
    <HostSelectionContext
      value={{ hosts, selected: REMOTE_HOST, select: () => {} }}
    >
      <HostStoreProvider hostId={REMOTE_HOST}>
        <Routes>
          <Route path="/dashboard" element={<DashboardLayout />}>
            <Route path="processes" element={<ProcessesRoute />} />
            <Route path="containers" element={<ContainersRoute />} />
            <Route path="disk-space" element={<DiskSpaceRoute />} />
          </Route>
        </Routes>
      </HostStoreProvider>
    </HostSelectionContext>,
    { transport, route: `/dashboard/${path}` }
  );
  onTestFinished(() => {
    view.unmount();
    transport.dispose();
    vi.useRealTimers();
  });
  await advance(1_000);
  expect(screen.getByRole("heading", { name: title })).toBeVisible();
  expect(body()).not.toBeEmptyDOMElement();
  const push = async (
    status: Parameters<typeof transport.pushRemoteStatus>[1]
  ) => {
    transport.pushRemoteStatus(REMOTE_HOST, status);
    await advance(0);
  };
  return { push };
}

describe.each([
  ["processes", "Processes"],
  ["containers", "Containers"],
])("a remote host's %s page through a drop", (path, title) => {
  it("keeps the page under one status line for 30 seconds, then shows the card", async () => {
    const { push } = await openPage(path, title);
    const page = body();
    await push({ state: "connecting", route: null, last_seen_ms: Date.now() });
    await advance(5_000);
    expect(screen.getByText("last reading 5 s ago")).toBeVisible();
    expect(body()).toBe(page);
    expect(card()).toBeNull();
    await advance(25_000);
    expect(card()).toBeVisible();
    expect(body()).toBeNull();
  });

  it("goes straight to the card when the host key fails", async () => {
    const { push } = await openPage(path, title);
    await push({
      state: "connecting",
      failure_kind: "host_key",
      last_seen_ms: Date.now(),
    });
    expect(card()).toHaveTextContent("Verify linux-tailscale’s SSH host key");
    expect(body()).toBeNull();
  });
});

it("shows the card at once on Disk space, whose report goes with the connection", async () => {
  const { push } = await openPage("disk-space", "Disk space");
  await push({ state: "connecting", route: null, last_seen_ms: Date.now() });
  expect(card()).toBeVisible();
  expect(body()).toBeNull();
});
