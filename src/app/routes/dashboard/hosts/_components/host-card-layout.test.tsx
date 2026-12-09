import { createMockTransport, type MockTransport } from "@core/mock-transport";
import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { renderWithProviders } from "@tests/test-utils";
import { HostSelectionContext } from "~/lib/host-selection";
import HostsRoute from "../route";

const sources: MockTransport[] = [];
afterEach(() => {
  cleanup();
  for (const source of sources.splice(0)) source.dispose();
  vi.restoreAllMocks();
});

async function mount(extra: "multi-host"[] = []) {
  const source = createMockTransport({
    autoTick: false,
    scenarios: ["hosts-dashboard", ...extra],
  });
  sources.push(source);
  const hosts = await source.listHosts();
  renderWithProviders(
    <HostSelectionContext.Provider
      value={{ hosts, selected: hosts[0]?.id ?? "", select: () => {} }}
    >
      <HostsRoute />
    </HostSelectionContext.Provider>,
    { transport: source, route: "/dashboard/hosts" }
  );
  return source;
}

it("gives CPU its own chart and memory a meter row with its percentage", async () => {
  await mount();
  const card = within(await screen.findByRole("region", { name: "This Mac" }));
  expect(
    card.getByRole("img", { name: /^CPU, last 10 minutes/ })
  ).toBeVisible();
  expect(card.queryByRole("img", { name: /^Memory/ })).toBeNull();
  const row = (await card.findByText("Memory")).parentElement;
  expect(row).toHaveTextContent(/^Memory\d+%$/);
  expect(row?.querySelector("[aria-hidden]")).not.toBeNull();
});

it("copies a clicked address and says so", async () => {
  const writeText = vi
    .spyOn(navigator.clipboard, "writeText")
    .mockResolvedValue(undefined);
  await mount();
  const local = within(await screen.findByRole("region", { name: "This Mac" }));
  expect(local.queryByText("Tailscale")).toBeNull();
  fireEvent.click(
    await local.findByRole("button", {
      name: "Copy LAN address 192.168.1.24",
    })
  );
  await waitFor(() => expect(writeText).toHaveBeenCalledWith("192.168.1.24"));
  expect(await screen.findByText("Copied")).toBeInTheDocument();
});

it("shows a configured Tailscale address on a remote card", async () => {
  const source = await mount(["multi-host"]);
  const dual = (await source.listRemoteHosts()).find(
    (host) => host.config.tailscale && host.status.state === "connected"
  );
  if (!dual)
    throw new Error("Missing a connected host with a Tailscale address");
  const card = within(
    await screen.findByRole("region", { name: dual.config.name })
  );
  expect(
    await card.findByRole("button", {
      name: `Copy Tailscale address ${dual.config.tailscale}`,
    })
  ).toBeVisible();
});

it("renders no address rows for a host that is not connected", async () => {
  await mount();
  const offline = within(
    await screen.findByRole("region", { name: "offline" })
  );
  expect(
    offline.queryByRole("button", { name: /^Copy .* address/ })
  ).toBeNull();
  expect(offline.queryByText("LAN")).toBeNull();
});
