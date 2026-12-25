import type { SpaceVisibility } from "@core/generated/types";
import { MOCK_SCAN_MS } from "@core/mock/disk-space";
import { createMockTransport } from "@core/mock-transport";
import type { QueryClient } from "@tanstack/react-query";
import { screen, waitFor, within } from "@testing-library/react";
import { installPollClock } from "@tests/poll-clock";
import { renderWithProviders } from "@tests/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { makeQueryClient } from "~/lib/query";
import { HostStoreProvider } from "~/stores/host-store";
import { row } from "./disk-space-test-fixtures";
import DiskSpaceRoute from "./route";

afterEach(() => vi.restoreAllMocks());

const LOST = "The sudo scan's connection to prod ended, so its report is gone.";
const REFUSAL =
  "sudo on prod asks for a password. A sudo scan needs passwordless sudo for this login.";

/** linux-tailscale's finished report of "/", as riley, who can't read /home/ci. */
async function scanned(
  edit?: Partial<SpaceVisibility> | null,
  queryClient?: QueryClient
) {
  const poll = installPollClock();
  let t = 1_700_000_000_000;
  const transport = createMockTransport({
    now: () => t,
    autoTick: false,
    scenarios: ["linux-host", "disk-space-hidden"],
  });
  if (edit !== undefined) {
    const read = transport.diskSpaceReport;
    transport.diskSpaceReport = async (host) => {
      const result = await read(host);
      if (result.status !== "ok" || !result.data?.visibility) return result;
      const visibility = edit && { ...result.data.visibility, ...edit };
      return { ...result, data: { ...result.data, visibility } };
    };
  }
  const startSudo = vi.spyOn(transport, "diskSpaceStartSudo");
  const start = vi.spyOn(transport, "diskSpaceStart");
  const r = renderWithProviders(
    <HostStoreProvider hostId="remote-linux">
      <DiskSpaceRoute />
    </HostStoreProvider>,
    { transport, ...(queryClient && { queryClient }), route: "/" }
  );
  const finish = async () => {
    await screen.findByText(/Scanning · about/);
    t += MOCK_SCAN_MS;
    await poll();
    await screen.findByRole("button", { name: "Scan again" });
    await waitFor(() => expect(row(/^usr, /)).toBeVisible());
  };
  await r.user.click(await screen.findByRole("button", { name: "Scan /" }));
  await finish();
  return { ...r, transport, start, startSudo, finish, poll };
}

const sudoButton = () =>
  screen.queryByRole("button", { name: "Scan with sudo" });
const press = (name: string) => screen.getByRole("button", { name });

describe("Scan with sudo (D-170)", () => {
  it("reads what the account couldn't, and says sudo read it", async () => {
    const r = await scanned();
    expect(screen.queryByText(/ · with sudo$/)).toBeNull();
    await r.user.click(press("Scan with sudo"));
    expect(r.startSudo).toHaveBeenCalledExactlyOnceWith("remote-linux", "/");
    await r.finish();

    expect(screen.getByText(/ · with sudo$/)).toBeVisible();
    expect(sudoButton()).toBeNull();
    expect(screen.queryByText(/can't read/)).toBeNull();
    await r.user.click(row(/^home, /));
    const ci = await waitFor(() => row(/^ci, /));
    expect(within(ci).getByText("38.6 GB")).toBeVisible();
  });

  it("scans with sudo again from a sudo report, and never from the volume list", async () => {
    const r = await scanned();
    await r.user.click(press("Scan with sudo"));
    await r.finish();
    await r.user.click(press("Scan again"));
    await r.finish();
    expect(r.startSudo).toHaveBeenCalledTimes(2);
    expect(r.start).toHaveBeenCalledTimes(1);

    await r.user.click(press("Volumes"));
    await r.user.click(await screen.findByRole("button", { name: "Scan /" }));
    await r.finish();
    expect(r.startSudo).toHaveBeenCalledTimes(2);
    expect(r.start).toHaveBeenCalledTimes(2);
    // The ordinary scan replaced the sudo report.
    expect(screen.getByText(/35 folders riley can't read/)).toBeVisible();
    expect(sudoButton()).toBeVisible();
  });

  it("says it is connecting, then why sudo refused, and keeps the report", async () => {
    const r = await scanned();
    let refuse = () => {};
    r.startSudo.mockImplementation(
      () =>
        new Promise((resolve) => {
          refuse = () =>
            resolve({
              status: "error",
              error: { kind: "disk_space", message: REFUSAL },
            });
        })
    );
    await r.user.click(press("Scan with sudo"));
    expect(press("Connecting…")).toBeDisabled();
    expect(press("Scan again")).toBeDisabled();
    refuse();
    expect(await screen.findByText(REFUSAL)).toBeVisible();
    expect(press("Scan with sudo")).toBeEnabled();
    expect(row(/^usr, /)).toBeVisible();
  });

  it("says on Scan again that a sudo report's next scan is connecting", async () => {
    const r = await scanned();
    expect(press("Scan with sudo")).toHaveAttribute(
      "title",
      expect.stringContaining("changes nothing on the host")
    );
    await r.user.click(press("Scan with sudo"));
    await r.finish();
    r.startSudo.mockImplementation(() => new Promise(() => {}));
    await r.user.click(press("Scan again"));
    expect(press("Connecting…")).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Scan again" })).toBeNull();
    await r.user.click(press("Connecting…"));
    expect(r.startSudo).toHaveBeenCalledTimes(2);
  });

  // Both run on the app's own query client: the test client's answers are
  // never fresh, which hides a report that isn't read again.
  it("shows the account's report when the first sudo scan is cancelled", async () => {
    const r = await scanned(undefined, makeQueryClient());
    await r.user.click(press("Scan with sudo"));
    await r.user.click(await screen.findByRole("button", { name: "Cancel" }));
    expect(
      await screen.findByText(/The last scan was cancelled/)
    ).toBeVisible();
    expect(press("Scan with sudo")).toBeVisible();
    expect(row(/^usr, /)).toBeVisible();
  });

  it("drops a sudo report whose connection ended during the next scan", async () => {
    const r = await scanned(undefined, makeQueryClient());
    const own = await r.transport.diskSpaceReport("remote-linux");
    await r.user.click(press("Scan with sudo"));
    await r.finish();
    await r.user.click(press("Scan again"));
    await screen.findByText(/Scanning · about/);

    const status = await r.transport.diskSpaceStatus("remote-linux");
    if (status.status !== "ok") throw new Error("the mock has a status");
    vi.spyOn(r.transport, "diskSpaceReport").mockResolvedValue(own);
    vi.spyOn(r.transport, "diskSpaceStatus").mockResolvedValue({
      status: "ok",
      data: { ...status.data, phase: "failed", report_id: null, error: LOST },
    });
    await r.poll();
    expect(await screen.findByText(new RegExp(LOST))).toBeVisible();
    expect(
      await screen.findByText(/35 folders riley can't read/)
    ).toBeVisible();
    expect(screen.queryByText(/ · with sudo$/)).toBeNull();
  });

  it("drops a sudo report whose connection ends soon after its scan", async () => {
    const r = await scanned(undefined, makeQueryClient());
    const own = await r.transport.diskSpaceReport("remote-linux");
    await r.user.click(press("Scan with sudo"));
    await r.finish();
    expect(await screen.findByText(/ · with sudo$/)).toBeVisible();

    const status = await r.transport.diskSpaceStatus("remote-linux");
    if (status.status !== "ok") throw new Error("the mock has a status");
    vi.spyOn(r.transport, "diskSpaceReport").mockResolvedValue(own);
    vi.spyOn(r.transport, "diskSpaceStatus").mockResolvedValue({
      status: "ok",
      data: { ...status.data, phase: "failed", report_id: null, error: LOST },
    });
    vi.spyOn(r.transport, "diskSpacePath").mockResolvedValue({
      status: "error",
      error: { kind: "disk_space", message: LOST },
    });
    await r.user.click(
      within(row(/^usr, /)).getByRole("button", {
        name: "Copy the path of usr",
      })
    );
    expect(
      await screen.findByText(/35 folders riley can't read/)
    ).toBeVisible();
    expect(screen.queryByText(/ · with sudo$/)).toBeNull();
  });

  it.each([
    ["the account read every folder", { denied: 0, hidden: [] }],
    ["the scan already ran as root", { sudo: "unneeded" as const }],
    ["the host is too old to say who scanned", null],
  ])("isn't offered when %s", async (_, visibility) => {
    await scanned(visibility);
    expect(press("Scan again")).toBeVisible();
    expect(sudoButton()).toBeNull();
  });
});
