import { formatClock } from "@core/format";
import type { ScenarioName } from "@core/mock/fixtures";
import { act, screen, waitFor } from "@testing-library/react";
import { renderWithProviders } from "@tests/test-utils";
import { type ReactElement, useState } from "react";
import { LiveMirrorChart } from "~/components/live-mirror-chart";
import { CoreLoadCard } from "~/routes/dashboard/cpu/_components/core-load-card";
import { TotalCard } from "~/routes/dashboard/cpu/_components/total-card";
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
