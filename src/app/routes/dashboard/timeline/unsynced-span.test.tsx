/** A remote host's Timeline while part of its history is still to be copied. */
import { createMockTransport } from "@core/mock-transport";
import { DAY_MS } from "@core/time-grid";
import { cleanup, screen, within } from "@testing-library/react";
import { renderWithProviders } from "@tests/test-utils";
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

function openTimeline(scenario: "remote-syncing" | "remote-gaps") {
  const transport = createMockTransport({
    scenarios: [scenario],
    chartWindow: { relative: DAY_MS },
    autoTick: false,
    historyRows: 60,
  });
  onTestFinished(() => transport.dispose());
  return renderWithProviders(
    <HostStoreProvider hostId={scenario}>
      <TimelineRoute />
    </HostStoreProvider>,
    { transport, route: "/dashboard/timeline" }
  );
}

it("draws one Not synced yet band across the lanes and lists it in the table", async () => {
  const { user } = openTimeline("remote-syncing");
  const lanes = await screen.findByRole("region", { name: "Stacked lanes" });
  expect(
    await within(lanes).findAllByRole("note", { name: "Not synced yet" })
  ).toHaveLength(1);
  const [table] = within(lanes).getAllByRole("button", { name: /table/i });
  if (!table) throw new Error("no table button");
  await user.click(table);
  expect(
    await within(await screen.findByRole("dialog")).findByText(/Not synced yet/)
  ).toBeInTheDocument();
});

it("names the agent, the stall and the outage in a Linux host's gaps", async () => {
  openTimeline("remote-gaps");
  for (const name of [
    "Agent wasn’t running",
    "Host offline",
    "Sampling stalled · host out of memory or CPU",
  ])
    expect(
      (await screen.findAllByRole("note", { name })).length
    ).toBeGreaterThan(0);
});
