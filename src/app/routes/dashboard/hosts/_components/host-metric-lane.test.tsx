/** CPU lane axes, gap edges and accessible live readings. */
import { cssPercent } from "@core/format";
import { createMockTransport } from "@core/mock-transport";
import { DAY_MS, HOUR_MS, MINUTE_MS } from "@core/time-grid";
import { unwrap } from "@core/transport";
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { renderWithProviders } from "@tests/test-utils";
import { onTestFinished } from "vitest";
import { HostSelectionContext } from "~/lib/host-selection";
import { LocalHostCard, RemoteHostCard } from "./host-cards";
import { HostMetricLane } from "./host-metric-lane";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const tenMinutes = { relative: 10 * MINUTE_MS };

it("updates both cards on a range change and replaces a disconnected lane", async () => {
  const transport = createMockTransport({
    autoTick: false,
    historyRows: 1,
    scenarios: ["hosts-dashboard"],
  });
  onTestFinished(() => transport.dispose());
  const hosts = await transport.listHosts();
  const local = hosts.find((host) => host.is_local);
  if (!local) throw new Error("Missing local host");
  const card = (name: string) => within(screen.getByRole("region", { name }));
  renderWithProviders(
    <HostSelectionContext
      value={{ hosts, selected: local.id, select: () => {} }}
    >
      <LocalHostCard host={local} origin="tl" target={null} />
      <RemoteHostCard id="remote-build" origin="tr" />
    </HostSelectionContext>,
    { transport }
  );
  await screen.findByRole("region", { name: "build" });
  await waitFor(() => {
    expect(screen.queryAllByText("Loading recent history…")).toEqual([]);
    expect(
      card("build")
        .getByRole("img", { name: /^CPU, last 15 minutes/ })
        .querySelector("[data-line]")
    ).not.toHaveAttribute("d", "");
  });
  vi.spyOn(transport, "queryHistory").mockResolvedValue({
    status: "ok",
    data: {
      series: [],
      gaps: [],
      unsynced: [],
      tier: "m15",
      bucket_ms: 36 * HOUR_MS,
    },
  });
  await act(async () => {
    await unwrap(
      transport.updateSettings({
        general: { chart_window: { relative: 90 * DAY_MS } },
      })
    );
  });
  await waitFor(() => {
    expect(screen.queryAllByText("Loading recent history…")).toEqual([]);
    for (const name of ["This Mac", "build"]) {
      const lane = card(name).getByRole("img", { name: /^CPU, last 90 days/ });
      expect(lane.querySelector("[data-line]")).toHaveAttribute("d", "");
      expect(card(name).getByText("−90d")).toBeVisible();
    }
  });
  act(() => transport.pushRemoteStatus("remote-build", { state: "offline" }));
  await screen.findByText("Offline");
  expect(card("build").queryByRole("img", { name: /^CPU/ })).toBeNull();
  expect(card("This Mac").getByText("−90d")).toBeVisible();
});

it("labels the empty seven-day lane and switches to clock ticks for a fixed range", () => {
  const props = {
    value: "—",
    values: [],
    endMs: 0,
    toMs: 0,
    intervalMs: 10000,
    yMax: 100,
    gaps: [],
  };
  const view = render(
    <HostMetricLane {...props} window={{ relative: 7 * DAY_MS }} />
  );
  expect(view.getByRole("img")).toHaveAccessibleName(
    "CPU, last 7 days, no live reading."
  );
  expect(view.getByText("−7d").parentElement).toHaveTextContent("−7d−84hnow");
  expect(view.container.querySelector("[data-line]")).toHaveAttribute("d", "");
  expect(view.container.querySelector("[data-gap-edge]")).toBeNull();

  const from_ms = new Date(2026, 5, 2, 11, 0).getTime();
  const absolute = { from_ms, to_ms: from_ms + HOUR_MS };
  view.rerender(
    <HostMetricLane {...props} window={{ absolute }} toMs={absolute.to_ms} />
  );
  expect(view.getByRole("img")).toHaveAccessibleName(
    "CPU, Custom range, no live reading."
  );
  expect(view.getByText("11:00").parentElement).toHaveTextContent(
    "11:0011:3012:00"
  );
});

it("places an offline band through the window end beyond the last stored bucket", () => {
  const view = render(
    <HostMetricLane
      window="1h"
      value="—"
      values={[10, 18, null, null]}
      endMs={45 * MINUTE_MS}
      toMs={HOUR_MS}
      intervalMs={15 * MINUTE_MS}
      yMax={100}
      gaps={[{ fromMs: HOUR_MS / 2, toMs: HOUR_MS, label: "Host offline" }]}
    />
  );
  expect(view.getByRole("note", { name: "Host offline" })).toHaveStyle({
    left: cssPercent(0.5, 2),
    width: cssPercent(0.5, 2),
  });
});

it.each([
  { values: [null, 10, 20, null], dots: 2 },
  { values: [10, 20, null, 30, 40], dots: 2 },
  { values: [null, 10, null], dots: 1 },
  { values: [null, null, null], dots: 0 },
])(
  "marks gap edges without doubling singleton dots: $values",
  ({ values, dots }) => {
    const view = render(
      <HostMetricLane
        window={tenMinutes}
        value="—"
        values={values}
        endMs={600000}
        toMs={600000}
        intervalMs={10000}
        yMax={100}
        gaps={[]}
      />
    );
    expect(view.container.querySelectorAll("[data-gap-edge]")).toHaveLength(
      dots
    );
  }
);

it("names the current reading without announcing each intervening tick", () => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(0);
  const lane = (value: string) => (
    <HostMetricLane
      window={tenMinutes}
      value={value}
      values={[10, 18]}
      endMs={600000}
      toMs={600000}
      intervalMs={10000}
      yMax={100}
      gaps={[]}
    />
  );
  const view = render(lane("18%"));
  try {
    expect(view.getByRole("img")).not.toHaveAttribute("aria-label");
    expect(view.getByRole("img")).toHaveAccessibleName(
      "CPU, last 10 minutes, now 18%."
    );
    clock.mockReturnValue(1000);
    view.rerender(lane("19%"));
    expect(view.getByRole("img")).toHaveAccessibleName(
      "CPU, last 10 minutes, now 18%."
    );
    clock.mockReturnValue(10000);
    view.rerender(lane("20%"));
    expect(view.getByRole("img")).toHaveAccessibleName(
      "CPU, last 10 minutes, now 20%."
    );
    view.rerender(lane("—"));
    expect(view.getByRole("img")).toHaveAccessibleName(
      "CPU, last 10 minutes, now 20%."
    );
    clock.mockReturnValue(20000);
    view.rerender(lane("21%"));
    expect(view.getByRole("img")).toHaveAccessibleName(
      "CPU, last 10 minutes, now 21%."
    );
  } finally {
    clock.mockRestore();
  }
});

it("flushes a pending missing reading at the next bucket without further ticks", () => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
  const lane = (value: string) => (
    <HostMetricLane
      window={tenMinutes}
      value={value}
      values={[18]}
      endMs={0}
      toMs={0}
      intervalMs={10000}
      yMax={100}
      gaps={[]}
    />
  );
  const view = render(lane("18%"));
  act(() => vi.advanceTimersByTime(1000));
  view.rerender(lane("—"));
  act(() => vi.advanceTimersByTime(8999));
  expect(view.getByRole("img")).toHaveAccessibleName(
    "CPU, last 10 minutes, now 18%."
  );
  act(() => vi.advanceTimersByTime(1));
  expect(view.getByRole("img")).toHaveAccessibleName(
    "CPU, last 10 minutes, no live reading."
  );
  view.unmount();
  expect(vi.getTimerCount()).toBe(0);
});

it("stops the loading light when the first read fails", async () => {
  const transport = createMockTransport({
    autoTick: false,
    historyRows: 1,
    scenarios: ["hosts-dashboard"],
  });
  onTestFinished(() => transport.dispose());
  vi.spyOn(transport, "queryHistory").mockResolvedValue({
    status: "error",
    error: { kind: "internal", message: "unreadable" },
  });
  renderWithProviders(<RemoteHostCard id="remote-build" origin="tl" />, {
    transport,
  });
  const card = await screen.findByRole("region", { name: "build" });
  expect(card.querySelector("[data-chart-loading]")).toBeInTheDocument();
  await screen.findByText(/Couldn't load recent history for build|unreadable/);
  expect(card.querySelector("[data-chart-loading]")).toBeNull();
});

it("draws the part of a host's day still being copied as loading, not as a gap", async () => {
  const transport = createMockTransport({
    autoTick: false,
    historyRows: 1,
    scenarios: ["remote-syncing"],
    chartWindow: { relative: DAY_MS },
  });
  onTestFinished(() => transport.dispose());
  renderWithProviders(<RemoteHostCard id="remote-syncing" origin="tl" />, {
    transport,
  });
  const card = await screen.findByRole("region", { name: "syncing" });
  const plot = () => within(card).getByRole("img", { name: /^CPU/ });
  await waitFor(() =>
    expect(plot().querySelector("[data-line]")).not.toHaveAttribute("d", "")
  );
  expect(plot()).toHaveAttribute("aria-busy", "true");
  expect(card.querySelector("[data-chart-loading]")).toBeInTheDocument();
  expect(
    within(card).queryByRole("note", { name: /synced|Loading/ })
  ).toBeNull();
  expect(
    within(card).getByText("Tailscale · syncing history 40%")
  ).toBeVisible();
});
