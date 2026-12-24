/** A remote host's Timeline while part of its history is still to be copied. */
import { createMockTransport } from "@core/mock-transport";
import { DAY_MS, HOUR_MS } from "@core/time-grid";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import { installPollClock } from "@tests/poll-clock";
import { renderWithProviders } from "@tests/test-utils";
import { COPY_POLL_MS } from "~/lib/queries/timing";
import { HostStoreProvider } from "~/stores/host-store";
import TimelineRoute from "./route";

/** happy-dom has no canvas; the lanes' lines are drawn on one and not read here. */
const DRAWN = { width: 0, data: [0, 0, 0, 255], addColorStop: () => {} };
const NO_CANVAS = new Proxy({}, { get: () => () => DRAWN, set: () => true });
beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
    NO_CANVAS as CanvasRenderingContext2D
  );
  vi.stubGlobal(
    "Path2D",
    vi.fn(function Path2D() {
      return NO_CANVAS;
    })
  );
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function openTimeline(
  scenario: "remote-syncing" | "remote-gaps",
  windowMs: number
) {
  const transport = createMockTransport({
    scenarios: [scenario],
    chartWindow: { relative: windowMs },
    autoTick: false,
    historyRows: 60,
  });
  onTestFinished(() => transport.dispose());
  const view = renderWithProviders(
    <HostStoreProvider hostId={scenario}>
      <TimelineRoute />
    </HostStoreProvider>,
    { transport, route: "/dashboard/timeline" }
  );
  return { ...view, transport };
}

it("draws the part being copied as loading across the lanes and lists it in the table", async () => {
  const poll = installPollClock(COPY_POLL_MS);
  const { user, transport } = openTimeline(
    "remote-syncing",
    // The table has a row per reading: a day of them takes over a second to draw.
    3 * HOUR_MS
  );
  const lanes = await screen.findByRole("region", { name: "Stacked lanes" });
  await waitFor(() =>
    expect(lanes.querySelectorAll("[data-chart-loading]")).toHaveLength(1)
  );
  expect(
    within(lanes).queryByRole("note", { name: /synced|Loading/ })
  ).toBeNull();
  const [table] = within(lanes).getAllByRole("button", { name: /table/i });
  if (!table) throw new Error("no table button");
  await user.click(table);
  expect(
    await within(await screen.findByRole("dialog")).findByText(
      /Loading history/
    )
  ).toBeInTheDocument();
  // The open table takes the readings that replace the loading row.
  const dialog = () => within(screen.getByRole("dialog"));
  const before = dialog().getAllByRole("row").length;
  act(() =>
    transport.pushRemoteStatus("remote-syncing", {
      sync: "current",
      sync_percent: null,
    })
  );
  await poll();
  await waitFor(() => {
    expect(dialog().queryByText(/Loading history/)).toBeNull();
    expect(dialog().getAllByRole("row").length).toBeGreaterThan(before);
  });
});

it("names the agent, the stall and the outage in a Linux host's gaps", async () => {
  openTimeline("remote-gaps", DAY_MS);
  for (const name of [
    "Agent wasn’t running",
    "Host offline",
    "Too busy to sample",
  ])
    expect(
      (await screen.findAllByRole("note", { name })).length
    ).toBeGreaterThan(0);
});
