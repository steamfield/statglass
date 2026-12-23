import { formatClock } from "@core/format";
import type { Gap, HistoryPage } from "@core/generated/types";
import { MOCK_HOST_ID, type ScenarioName } from "@core/mock/fixtures";
import { createMockTransport } from "@core/mock-transport";
import { DAY_MS, HOUR_MS } from "@core/time-grid";
import { act, screen, waitFor } from "@testing-library/react";
import { renderWithProviders } from "@tests/test-utils";
import { type ReactElement, useState } from "react";
import { LiveMirrorChart } from "~/components/live-mirror-chart";
import { CoreLoadCard } from "~/routes/dashboard/cpu/_components/core-load-card";
import { TotalCard } from "~/routes/dashboard/cpu/_components/total-card";
import { HostStoreProvider } from "~/stores/host-store";
import { useGapBands } from "./use-gap-bands";

const NOW = 1_800_000_000_000;
const MIN = 60_000;
// A sleep inside the last hour (mock `sleep-gap` scenario).
const ASLEEP = `Asleep ${formatClock(NOW - 52 * MIN)}–${formatClock(NOW - 23 * MIN)} · not interpolated`;

function Charts({ windowMs }: { windowMs: number }) {
  const gaps = useGapBands("network");
  return (
    <>
      <TotalCard windowMs={windowMs} />
      <CoreLoadCard clusters={[]} windowMs={windowMs} />
      <LiveMirrorChart
        subject="Network"
        upKey="net.tx_total"
        downKey="net.rx_total"
        upLabel="Upload"
        downLabel="Download"
        windowMs={windowMs}
        accent="net"
        format={String}
        minCeiling={1}
        gaps={gaps}
      />
    </>
  );
}

async function renderCharts(
  scenarios: ScenarioName[],
  charts: ReactElement = <Charts windowMs={60 * MIN} />
) {
  const r = renderWithProviders(charts, {
    transportOptions: { now: () => NOW, scenarios, historyRows: 3600 },
    backfillMs: 60 * MIN,
  });
  onTestFinished(() => {
    r.unmount();
    r.transport.dispose();
  });
  await screen.findByRole("img", { name: /^CPU total and system/ });
  act(() => r.transport.tick());
  return r;
}

const historyCalls = (r: Awaited<ReturnType<typeof renderCharts>>) =>
  r.transport.calls.filter((c) => c.command === "query_history").length;

describe("gap bands on module page charts (plan 4.17)", () => {
  it("labels a sleep inside the window on the area and the mirrored chart", async () => {
    await renderCharts(["sleep-gap"]);
    await waitFor(() =>
      expect(screen.getAllByRole("note", { name: ASLEEP })).toHaveLength(2)
    );
  });

  it("draws nothing for a gap outside the window", async () => {
    function WindowPicker() {
      const [windowMs, setWindowMs] = useState(60 * MIN);
      return (
        <>
          <button type="button" onClick={() => setWindowMs(5 * MIN)}>
            Last 5 minutes
          </button>
          <Charts windowMs={windowMs} />
        </>
      );
    }
    const { user } = await renderCharts(["sleep-gap"], <WindowPicker />);
    await waitFor(() =>
      expect(screen.getAllByRole("note", { name: ASLEEP })).toHaveLength(2)
    );
    await user.click(screen.getByRole("button", { name: "Last 5 minutes" }));
    expect(screen.queryByRole("note")).toBeNull();
  });

  it("asks history for the gaps once for every chart on the page", async () => {
    const r = await renderCharts(["sleep-gap"]);
    await screen.findAllByRole("note", { name: ASLEEP });
    expect(historyCalls(r)).toBe(1);
  });

  it("marks an open pause up to now", async () => {
    vi.useFakeTimers();
    try {
      const pending = renderCharts(["paused"]);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1100);
      });
      await pending;
    } finally {
      vi.useRealTimers();
    }
    await waitFor(() =>
      expect(
        screen.getAllByRole("note", {
          name: "Recording was paused during this interval. No samples were collected.",
        })
      ).toHaveLength(2)
    );
  });
});

describe("bands over a day of a remote host's history", () => {
  // The mock's remote hosts run two minutes ahead of this Mac.
  const HOST_NOW = NOW + 2 * MIN;

  function DayBands() {
    const bands = useGapBands("cpu", { windowMs: DAY_MS, endMs: HOST_NOW });
    return (
      <ul>
        {bands.map((band) => (
          <li key={band.fromMs}>
            {`${band.label}: ${(HOST_NOW - band.fromMs) / HOUR_MS} h to ${(HOST_NOW - band.toMs) / HOUR_MS} h ago`}
          </li>
        ))}
      </ul>
    );
  }

  const bands = () =>
    screen.queryAllByRole("listitem").map((item) => item.textContent);

  /** Each band's ends in hours ago. */
  const hours = () =>
    bands().map((band) =>
      [...(band ?? "").matchAll(/([\d.]+) h/g)]
        .map(([, ago]) => Number(ago).toFixed(2))
        .join(" to ")
    );

  /** Bands for `host`; `stored` replaces the gaps the mock records. */
  async function showDay(
    scenarios: ScenarioName[],
    host: string,
    stored?: Gap[],
    answer = (page: HistoryPage) => page
  ) {
    vi.useFakeTimers({ now: NOW });
    const transport = createMockTransport({
      scenarios,
      autoTick: false,
      historyRows: 1,
    });
    const read = transport.queryHistory.bind(transport);
    const requests = vi
      .spyOn(transport, "queryHistory")
      .mockImplementation(async (request) => {
        const page = await read(request);
        if (page.status === "error") return page;
        const gaps = stored ?? page.data.gaps;
        return { ...page, data: answer({ ...page.data, gaps }) };
      });
    const view = renderWithProviders(
      <HostStoreProvider hostId={host}>
        <DayBands />
      </HostStoreProvider>,
      { transport }
    );
    onTestFinished(() => {
      view.unmount();
      transport.dispose();
      vi.useRealTimers();
    });
    await act(() => vi.advanceTimersByTimeAsync(100));
    return { transport, requests };
  }

  it("marks the span still to be copied", async () => {
    const { requests } = await showDay(
      ["remote-syncing"],
      "remote-syncing",
      []
    );
    // The chart's own range, so both are answered from the same tier.
    expect(requests.mock.calls[0]?.[0]).toMatchObject({
      from_ms: HOST_NOW - DAY_MS,
      to_ms: HOST_NOW,
    });
    expect(bands()).toEqual(["Loading history: 10 h to 1 h ago"]);
  });

  it("keeps a stored gap's own label inside that span", async () => {
    await showDay(["remote-syncing"], "remote-syncing", [
      {
        start_ms: HOST_NOW - 6 * HOUR_MS,
        end_ms: HOST_NOW - 4 * HOUR_MS,
        module: null,
        reason: "stalled",
      },
    ]);
    expect(bands()).toEqual([
      "Loading history: 10 h to 6 h ago",
      "Too busy to sample: 6 h to 4 h ago",
      "Loading history: 4 h to 1 h ago",
    ]);
  });

  it("shows both missing parts while a new host's last hour arrives", async () => {
    await showDay(["remote-first-sync"], "remote-first-sync", []);
    // The last five minutes came with the connection.
    expect(hours()).toEqual(["24.00 to 0.08"]);
    await act(() => vi.advanceTimersByTimeAsync(3_000));
    expect(hours()).toEqual(["24.00 to 1.00", "0.73 to 0.08"]);
    await act(() => vi.advanceTimersByTimeAsync(12_000));
    expect(hours()).toEqual(["24.00 to 1.00"]);
  });

  it("names the agent in a Linux host's gaps", async () => {
    await showDay(["remote-gaps"], "remote-gaps");
    expect(bands().map((band) => band?.split(":")[0])).toEqual([
      "Too busy to sample",
      "Agent wasn’t running",
      "Host offline",
      "Too busy to sample",
    ]);
  });

  it("draws nothing for This Mac", async () => {
    const { requests } = await showDay(["remote-syncing"], MOCK_HOST_ID, []);
    expect(requests).toHaveBeenCalled();
    expect(bands()).toEqual([]);
  });

  it("looks again within seconds when the first read came before any rows", async () => {
    let landed = false;
    const { requests } = await showDay(
      ["remote-syncing"],
      "remote-syncing",
      [],
      (page) => (landed ? page : { ...page, series: [], unsynced: [] })
    );
    expect(bands()).toEqual([]);
    landed = true;
    await act(() => vi.advanceTimersByTimeAsync(3_100));
    expect(requests).toHaveBeenCalledTimes(2);
    expect(hours()).toEqual(["10.00 to 1.00"]);
  });

  it("asks every few seconds while the span is copied, then stops", async () => {
    const { transport, requests } = await showDay(
      ["remote-syncing"],
      "remote-syncing",
      []
    );
    expect(requests).toHaveBeenCalledTimes(1);
    await act(() => vi.advanceTimersByTimeAsync(3_000));
    expect(requests).toHaveBeenCalledTimes(2);
    act(() =>
      transport.pushRemoteStatus("remote-syncing", {
        sync: "current",
        sync_percent: null,
      })
    );
    // The last part is read before anything could call it missing.
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(bands()).toEqual([expect.stringMatching(/^Loading history: 10 h/)]);
    await act(() => vi.advanceTimersByTimeAsync(2_500));
    expect(requests).toHaveBeenCalledTimes(3);
    expect(bands()).toEqual([]);
    // Settled: whatever it read last, nothing more is on its way.
    await act(() => vi.advanceTimersByTimeAsync(4_000));
    const settled = requests.mock.calls.length;
    await act(() => vi.advanceTimersByTimeAsync(5 * MIN));
    expect(requests).toHaveBeenCalledTimes(settled);
  });
});
