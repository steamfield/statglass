import { POPOVER_CPU_STREAM } from "@core/widget-models/fixtures/charts";
import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";
import { renderWithProviders } from "@test/render";
import { act, fireEvent, screen } from "@testing-library/react-native";
import { AccessibilityInfo } from "react-native";
import * as Reanimated from "react-native-reanimated";
import { motionDurations } from "@/theme.generated";
import { StreamArea } from "@/widgets/stream-area";

const fixture = { ...POPOVER_CPU_STREAM, height: 60 };
const name = fixture.ariaLabel;
const decorative = { includeHiddenElements: true };
const caption = () => screen.queryByText("Loading history", decorative);
const sweep = () => screen.queryByTestId("chart-sweep", decorative);
const advance = (ms: number) => act(() => jest.advanceTimersByTimeAsync(ms));

beforeEach(() => {
  jest.useFakeTimers();
  jest
    .spyOn(AccessibilityInfo, "isReduceMotionEnabled")
    .mockResolvedValue(false);
});
afterEach(() => {
  jest.useRealTimers();
});

function expectReadings() {
  const chart = screen.getByRole("image", { name, busy: false });
  const paths = chart.queryAll((element) => element.type === "RNSVGPath");
  expect(paths).toHaveLength(2);
  for (const path of paths) expect(path).toBeVisible();
}

it("waits one pass for the caption, then uncovers the readings and fades marks late", async () => {
  const { rerender } = await renderWithProviders(
    <StreamArea {...fixture} loading />
  );
  expect(screen.getByRole("image", { name })).toBeBusy();
  expect(sweep()).toBeOnTheScreen();
  await advance(1599);
  expect(caption()).toBeNull();
  await advance(1);
  expect(caption()).toBeOnTheScreen();
  expect(screen.queryByText("Loading history")).toBeNull();

  // The still renderer lands on the target immediately. Check the timing at its boundary.
  const timing = jest.spyOn(Reanimated, "withTiming");
  const delay = jest.spyOn(Reanimated, "withDelay");
  const cancel = jest.spyOn(Reanimated, "cancelAnimation");
  await rerender(<StreamArea {...fixture} />);
  expect(sweep()).toBeNull();
  expect(caption()).toBeNull();
  expect(cancel).toHaveBeenCalled();
  expectReadings();
  expect(timing).toHaveBeenCalledWith(
    0,
    expect.objectContaining({ duration: motionDurations.wipe })
  );
  expect(delay.mock.calls[0]?.[0]).toBe(motionDurations.wipe / 2);
});

it("shows the caption after the same wait but skips both motions with Reduce Motion", async () => {
  jest.mocked(AccessibilityInfo.isReduceMotionEnabled).mockResolvedValue(true);
  const timing = jest.spyOn(Reanimated, "withTiming");
  const { rerender } = await renderWithProviders(
    <StreamArea {...fixture} loading />
  );
  await advance(1599);
  expect(caption()).toBeNull();
  expect(sweep()).toBeNull();
  await advance(1);
  expect(caption()).toBeOnTheScreen();
  await rerender(<StreamArea {...fixture} />);
  expectReadings();
  expect(timing).not.toHaveBeenCalled();
});

it("omits the caption below 60 points", async () => {
  await renderWithProviders(<StreamArea {...fixture} height={59} loading />);
  await advance(2000);
  expect(sweep()).toBeOnTheScreen();
  expect(caption()).toBeNull();
});

it("leaves a plot mounted with data still", async () => {
  const timing = jest.spyOn(Reanimated, "withTiming");
  await renderWithProviders(<StreamArea {...fixture} />);
  expectReadings();
  expect(timing).not.toHaveBeenCalled();
});

it("only fades a reply that beats the first sweep", async () => {
  const { rerender } = await renderWithProviders(
    <StreamArea {...fixture} loading />
  );
  await advance(motionDurations.fast - 1);
  const timing = jest.spyOn(Reanimated, "withTiming");
  await rerender(<StreamArea {...fixture} />);
  expectReadings();
  expect(timing).toHaveBeenCalledTimes(1);
  expect(timing).toHaveBeenCalledWith(
    1,
    expect.objectContaining({ duration: motionDurations.enter })
  );
});

it("scrolls a standing edge for three ticks and wipes only when an older row arrives", async () => {
  const end = fixture.tEndMs;
  const plot = (tick: number, firstMs: number) => {
    const tEndMs = end + tick * 1000;
    const fromMs = tEndMs - 8000;
    const values = Array.from({ length: 9 }, (_, i) =>
      fromMs + i * 1000 < firstMs ? null : 5
    );
    return (
      <StreamArea
        {...fixture}
        tEndMs={tEndMs}
        intervalMs={1000}
        series={[{ key: "cpu", step: 1, values }]}
        gaps={[
          { fromMs, toMs: firstMs, pending: true, label: "Loading history" },
        ]}
      />
    );
  };
  const first = end - 1000;
  const { rerender } = await renderWithProviders(plot(0, first));
  const timing = jest.spyOn(Reanimated, "withTiming");
  const wipes = () =>
    timing.mock.calls.filter(
      ([, config]) => config?.duration === motionDurations.wipe
    );
  for (let tick = 1; tick <= 3; tick++) {
    await advance(1000);
    await rerender(plot(tick, first));
    expect(wipes()).toHaveLength(0);
  }
  expect(sweep()?.parent).toHaveStyle({ width: "50%" });
  // Half an interval can be bucket alignment. A full older bucket is new data.
  await rerender(plot(3, first - 500));
  expect(wipes()).toHaveLength(0);
  await rerender(plot(3, first - 2000));
  expect(wipes().map(([target]) => target)).toEqual([0.25, 0]);
});

it("does not wipe when the last pending slot scrolls out", async () => {
  const plot = (tick: number) => {
    const tEndMs = fixture.tEndMs + tick * 1000;
    const values = [tick === 0 ? null : 5, ...Array<number>(8).fill(5)];
    const fromMs = tEndMs - 8000;
    const lead = { fromMs, toMs: fromMs + 1000, label: "Loading history" };
    return (
      <StreamArea
        {...fixture}
        tEndMs={tEndMs}
        intervalMs={1000}
        series={[{ key: "cpu", step: 1, values }]}
        gaps={tick === 0 ? [{ ...lead, pending: true }] : []}
      />
    );
  };
  const { rerender } = await renderWithProviders(plot(0));
  const timing = jest.spyOn(Reanimated, "withTiming");
  await advance(1000);
  await rerender(plot(1));
  expect(sweep()).toBeNull();
  expect(
    timing.mock.calls.filter(
      ([, config]) => config?.duration === motionDurations.wipe
    )
  ).toHaveLength(0);
});

it("sweeps a pending lead without hatching and uncovers only the part that arrives", async () => {
  const fromMs = fixture.tEndMs - 4000;
  const plot = (ms: number) => (
    <StreamArea
      {...fixture}
      series={[{ key: "cpu", step: 1, values: [null, null, 3, 5, 4] }]}
      gaps={[
        { fromMs, toMs: fromMs + ms, pending: true, label: "Loading history" },
      ]}
    />
  );
  const { rerender } = await renderWithProviders(plot(2000));
  await fireEvent(screen.getByRole("image", { name }), "layout", {
    nativeEvent: { layout: { width: 300, height: 60 } },
  });
  expect(screen.queryByRole("note")).toBeNull();
  expect(sweep()?.parent).toHaveStyle({ width: "50%" });
  await advance(1600);
  expect(caption()).toBeOnTheScreen();
  const timing = jest.spyOn(Reanimated, "withTiming");
  await rerender(plot(1000));
  expect(timing).toHaveBeenCalledWith(
    0.25,
    expect.objectContaining({ duration: motionDurations.wipe })
  );
  expect(sweep()?.parent).toHaveStyle({ width: "25%" });
  await advance(1600);
  expect(caption()).toBeNull();
});
