import { MISSING } from "@core/format";
import { networkCard } from "@core/popover/cards";
import {
  INLINE_BAR,
  MEMORY_STACK,
  POWER_STAT_GRID,
} from "@core/widget-models/fixtures/bars";
import { mirrorBarsModel } from "@core/widget-models/mirror-bars";
import { expect, jest, test } from "@jest/globals";
import { renderWithProviders } from "@test/render";
import { act, fireEvent, screen, within } from "@testing-library/react-native";
import { useState } from "react";
import * as ReactNative from "react-native";
import * as Reanimated from "react-native-reanimated";
import { motionDurations, themeColors } from "@/theme.generated";
import { WidgetAccent } from "@/widgets/accent";
import { InlineBar } from "@/widgets/inline-bar";
import { BarFill, MeterTrack } from "@/widgets/meter-track";
import { MirrorBars } from "@/widgets/mirror-bars";
import { Sparkbars } from "@/widgets/sparkbars";
import { StackBar } from "@/widgets/stack-bar";
import { StatList } from "@/widgets/stat-list";

test("draws the memory composition with its named slices and swap legend", async () => {
  await renderWithProviders(<StackBar {...MEMORY_STACK} />);
  const bar = screen.getByRole("image", {
    name: "Wired 3.9 GB, App 11.6 GB, Compressed 2.1 GB, Cached files 4.0 GB, Free 2.4 GB",
  });
  expect(screen.getAllByTestId("stack-segment")).toHaveLength(5);
  expect(screen.getAllByTestId("stack-segment")[0]).toHaveStyle({
    flexGrow: 3.9 / 24,
  });
  expect(bar).toBeOnTheScreen();
  expect(screen.getByText("Swap")).toBeOnTheScreen();
  expect(screen.getByText("512 MB")).toBeOnTheScreen();
});

test("shows an empty stack and leaves its missing values in the legend", async () => {
  await renderWithProviders(
    <StackBar
      {...MEMORY_STACK}
      segments={MEMORY_STACK.segments.map((segment) => ({
        ...segment,
        value: MISSING,
        fraction: null,
      }))}
    />
  );
  expect(screen.getByRole("image", { name: /Wired —/ })).toBeOnTheScreen();
  expect(screen.getByTestId("empty-stack")).toBeOnTheScreen();
  expect(screen.queryAllByTestId("stack-segment")).toHaveLength(0);
  expect(screen.getByText("Compressed")).toBeOnTheScreen();
  expect(screen.getAllByText(MISSING)).toHaveLength(5);
});

test("draws the inline fill width, preserves a missing track and omits a meaningless one", async () => {
  const { rerender } = await renderWithProviders(<InlineBar {...INLINE_BAR} />);
  expect(screen.getByText("3.2 GHz")).toBeOnTheScreen();
  expect(
    screen.getByTestId("meter-fill", { includeHiddenElements: true })
  ).toHaveStyle({
    width: "71%",
  });

  await rerender(<InlineBar {...INLINE_BAR} value={MISSING} fraction={null} />);
  expect(screen.getByText(MISSING)).toBeOnTheScreen();
  expect(
    screen.getByTestId("meter-track", { includeHiddenElements: true })
  ).toBeOnTheScreen();
  expect(
    screen.queryByTestId("meter-fill", { includeHiddenElements: true })
  ).toBeNull();

  await rerender(
    <InlineBar {...INLINE_BAR} value="Passive cooling" fraction="none" />
  );
  expect(screen.getByText("Passive cooling")).toBeOnTheScreen();
  expect(
    screen.queryByTestId("meter-track", { includeHiddenElements: true })
  ).toBeNull();
});

test("keeps the standalone meter visible and decorative when no sample exists", async () => {
  await renderWithProviders(<MeterTrack fraction={null} />);
  expect(
    screen.getByTestId("meter-track", { includeHiddenElements: true })
  ).toBeOnTheScreen();
  expect(screen.queryByTestId("meter-track")).toBeNull();
  expect(
    screen.queryByTestId("meter-fill", { includeHiddenElements: true })
  ).toBeNull();
});

test.each(["light", "dark"] as const)(
  "paints the battery ink ramp in the %s theme",
  async (scheme) => {
    jest.spyOn(ReactNative, "useColorScheme").mockReturnValue(scheme);
    await renderWithProviders(
      <WidgetAccent value="battery">
        <BarFill
          className="h-1"
          color={{ kind: "accent", ink: true, step: 2 }}
          testID="battery-ink"
        />
      </WidgetAccent>
    );
    expect(screen.getByTestId("battery-ink")).toHaveStyle({
      backgroundColor: `${themeColors[scheme]["battery-ink"]}99`,
    });
  }
);

test("rejects a measured meter without an accent in scope", async () => {
  await expect(
    renderWithProviders(<MeterTrack fraction={0.5} />)
  ).rejects.toThrow("the color names no accent and none is in scope");
});

test("puts the meter below the label and figure at accessibility text sizes", async () => {
  jest.spyOn(ReactNative, "useWindowDimensions").mockReturnValue({
    width: 440,
    height: 956,
    scale: 3,
    fontScale: 2.35,
  });
  await renderWithProviders(<InlineBar {...INLINE_BAR} layout="row" />);
  expect(screen.getByTestId("inline-bar-layout")).toHaveStyle({
    flexDirection: "column",
  });
  expect(screen.getByText("P-cluster")).toBeOnTheScreen();
  expect(screen.getByText("3.2 GHz")).toBeOnTheScreen();
});

const net = {
  up: [4, null, 0],
  down: [null, 10, null],
  upMax: 8,
  downMax: 10,
  intervalMs: 1000,
  accent: "net",
  ariaLabel: "Network, upload above the line, download below",
} as const;

test("places measured mirrored bars in their model slots and leaves gaps empty", async () => {
  const data = net;
  const model = mirrorBarsModel(data);
  const { rerender } = await renderWithProviders(<MirrorBars {...data} />);
  expect(
    screen.getByRole("image", { name: model.ariaLabel })
  ).toBeOnTheScreen();
  const marks = screen.getAllByTestId("mirror-bar");
  expect(marks).toHaveLength(3);
  expect(marks[0]).toHaveStyle({ height: model.up[0] });
  expect(marks[1]).toHaveStyle({ height: model.up[2] });
  expect(marks[2]).toHaveStyle({ height: model.down[1] });

  await rerender(<MirrorBars {...data} loading />);
  expect(
    screen.getByRole("image", { name: model.ariaLabel, busy: true })
  ).toBeOnTheScreen();
  expect(screen.queryAllByTestId("mirror-bar")).toHaveLength(0);
  await rerender(<MirrorBars {...data} />);
  expect(screen.getByRole("image", { name: model.ariaLabel })).not.toBeBusy();
  expect(screen.getAllByTestId("mirror-bar")).toHaveLength(3);
});

test.each(["light", "dark"] as const)(
  "shows the Network card's direction labels and ramp colors in %s",
  async (scheme) => {
    jest.spyOn(ReactNative, "useColorScheme").mockReturnValue(scheme);
    await renderWithProviders(<MirrorBars {...net} />);
    const colors = themeColors[scheme];
    const [up, , down] = screen.getAllByTestId("mirror-bar");
    expect(up).toHaveStyle({ backgroundColor: `${colors.net}99` });
    expect(down).toHaveStyle({ backgroundColor: colors.net });
    const card = networkCard({ rx: 10, tx: 0, linkRate: null }, {});
    for (const { label } of card.items) {
      expect(
        screen.getByText(label, { includeHiddenElements: true })
      ).toBeOnTheScreen();
    }
  }
);

test("draws a compact mirroring with separate ceilings and no marks for missing buckets", async () => {
  const gaps = Array<null>(59).fill(null);
  const data = { ...net, up: [4, ...gaps], down: [...gaps, 10] };
  const name = "Network over the last 30 minutes";
  const { rerender } = await renderWithProviders(
    <Sparkbars data={data} height={36} accessibilityLabel={name} />
  );
  const plot = screen.getByRole("image", { name });
  const width = 96;
  await fireEvent(plot, "layout", { nativeEvent: { layout: { width } } });
  const marks = within(plot).getAllByTestId("mirror-bar");
  const [up, down] = marks;
  expect(marks).toHaveLength(2);
  const model = mirrorBarsModel({ ...data, upHeight: 17.5, downHeight: 17.5 });
  expect(up).toHaveStyle({
    height: model.up[0],
    backgroundColor: `${themeColors.light.net}99`,
  });
  expect(down).toHaveStyle({
    height: model.down.at(-1),
    backgroundColor: themeColors.light.net,
  });
  expect(
    screen.queryByText("↓ Download", { includeHiddenElements: true })
  ).toBeNull();

  await rerender(
    <Sparkbars
      data={{ ...data, up: [], down: [] }}
      height={36}
      accessibilityLabel={name}
    />
  );
  expect(screen.getByRole("image", { name })).toBeOnTheScreen();
  expect(screen.queryAllByTestId("mirror-bar")).toHaveLength(0);
});

test.each(["light", "dark"] as const)(
  "keeps both ramp steps visible on short %s sparkbars",
  async (scheme) => {
    jest.spyOn(ReactNative, "useColorScheme").mockReturnValue(scheme);
    await renderWithProviders(
      <Sparkbars
        data={{ ...net, up: [1], down: [1] }}
        height={36}
        accessibilityLabel={net.ariaLabel}
      />
    );
    const colors = themeColors[scheme];
    const color = scheme === "light" ? colors["net-ink"] : colors.net;
    const [up, down] = screen.getAllByTestId("mirror-bar");
    expect(up).toHaveStyle({ backgroundColor: `${color}99` });
    expect(down).toHaveStyle({ backgroundColor: color });
  }
);

function LiveBars() {
  const [tEndMs, setEnd] = useState(1000);
  return (
    <>
      <MirrorBars {...net} tEndMs={tEndMs} />
      <ReactNative.Button
        title="Next sample"
        onPress={() => setEnd(tEndMs + 1000)}
      />
      <ReactNative.Button
        title="Jump ahead"
        onPress={() => setEnd(tEndMs + 3000)}
      />
    </>
  );
}

test.each([false, true])(
  "scrolls consecutive live slots with Reduce Motion set to %s",
  async (reduced) => {
    jest
      .spyOn(ReactNative.AccessibilityInfo, "isReduceMotionEnabled")
      .mockResolvedValue(reduced);
    const timing = jest.spyOn(Reanimated, "withTiming");
    await renderWithProviders(<LiveBars />);
    await fireEvent(
      screen.getByRole("image", { name: net.ariaLabel }),
      "layout",
      {
        nativeEvent: { layout: { width: 120 } },
      }
    );
    expect(timing).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByRole("button", { name: "Next sample" }));
    if (reduced) {
      expect(timing).not.toHaveBeenCalled();
      return;
    }
    expect(timing).toHaveBeenCalledTimes(1);
    expect(timing).toHaveBeenCalledWith(
      0,
      expect.objectContaining({ duration: motionDurations.tick })
    );
    await fireEvent.press(screen.getByRole("button", { name: "Jump ahead" }));
    expect(timing).toHaveBeenCalledTimes(1);
  }
);

test("sweeps the mirror axis and stops in Low Power Mode", async () => {
  jest
    .spyOn(ReactNative.AccessibilityInfo, "isReduceMotionEnabled")
    .mockResolvedValue(false);
  const timing = jest.spyOn(Reanimated, "withTiming");
  const delay = jest.spyOn(Reanimated, "withDelay");
  const stop = jest.spyOn(Reanimated, "cancelAnimation");
  await renderWithProviders(<MirrorBars {...net} loading />);
  const plot = screen.getByRole("image", { name: net.ariaLabel, busy: true });
  const axis = () =>
    plot.queryAll(
      (el) => el.type === "RNSVGRect" && Number(el.props.height) === 1
    );
  expect(axis()[0]?.props.y).toBe(18);
  expect(timing).toHaveBeenCalledWith(
    -60,
    expect.objectContaining({ duration: motionDurations.sweep })
  );
  expect(delay.mock.calls[0]?.[0]).toBe(motionDurations.fast);
  await act(() =>
    ReactNative.DeviceEventEmitter.emit("mockLowPowerModeChanged", {
      lowPowerMode: true,
    })
  );
  expect(stop).toHaveBeenCalledTimes(1);
  expect(axis()).toHaveLength(0);
  expect(plot).toBeBusy();
});

test("prints the power stat grid including a measured zero", async () => {
  jest.spyOn(ReactNative, "useColorScheme").mockReturnValue("light");
  await renderWithProviders(<StatList {...POWER_STAT_GRID} />);
  for (const item of POWER_STAT_GRID.items) {
    expect(screen.getByText(item.label)).toBeOnTheScreen();
    expect(screen.getByText(item.value)).toBeOnTheScreen();
  }
  const colourClasses = (value: string) =>
    String(screen.getByText(value).props.className)
      .split(/\s+/)
      .filter((name) => /^text-(?!left|center|right)/.test(name));
  expect(colourClasses("6.4 W")).toEqual(["text-foreground"]);
  expect(colourClasses("0.0 W")).toEqual(["text-muted-foreground"]);
});
