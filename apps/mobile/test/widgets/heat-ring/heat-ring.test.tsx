import { formatTemperature } from "@core/format";
import { PAUSE_EXPLANATION } from "@core/history-state";
import {
  CORE_LOAD_FIXTURE,
  HEAT_MATRIX_FIXTURE,
  RING_GAUGE_FIXTURES,
} from "@core/widget-models/fixtures/heat-ring";
import { gapBandsModel } from "@core/widget-models/gap-band";
import { heatMatrixModel } from "@core/widget-models/heat-matrix";
import {
  RING_GAUGE_DIMENSIONS,
  ringGaugeModel,
} from "@core/widget-models/ring-gauge";
import { expect, jest, test } from "@jest/globals";
import { renderWithProviders } from "@test/render";
import { fireEvent, screen } from "@testing-library/react-native";
import * as ReactNative from "react-native";
import { HeatMatrix } from "@/widgets/heat-matrix";
import { RingGauge } from "@/widgets/ring-gauge";

test("shows the thermal matrix readings and legend, and announces the current values", async () => {
  const model = heatMatrixModel(HEAT_MATRIX_FIXTURE);
  await renderWithProviders(<HeatMatrix model={model} height={80} />);

  expect(
    screen.getByRole("image", { name: model.spoken })
  ).toHaveAccessibilityValue({
    text: model.spokenValue,
  });
  expect(screen.getByText(model.legend.min)).toBeOnTheScreen();
  expect(screen.getByText(model.legend.max)).toBeOnTheScreen();
  for (const row of model.rows) {
    expect(screen.getByText(row.label)).toBeOnTheScreen();
    expect(screen.getByText(row.current)).toBeOnTheScreen();
  }
});

test("paints missing buckets with hatching and a measured zero with the accent", async () => {
  const model = heatMatrixModel({
    ...CORE_LOAD_FIXTURE,
    timeline: { bucketMs: 10_000, windowMs: 20_000 },
    rows: [{ key: "p0", label: "P0", current: 0, values: [0, null] }],
  });
  await renderWithProviders(<HeatMatrix model={model} height={80} />);

  expect(screen.getByTestId("heat-gap")).toBeOnTheScreen();
  expect(screen.getByTestId("heat-gap-stripe")).toBeOnTheScreen();
  expect(screen.getByTestId("heat-cell")).toHaveProp(
    "fillOpacity",
    model.cells[0]?.alpha
  );
});

test("a pending heat bucket stays plain next to a hatched gap", async () => {
  const model = heatMatrixModel({
    ...CORE_LOAD_FIXTURE,
    timeline: { bucketMs: 1000, windowMs: 3000 },
    rows: [{ key: "p0", label: "P0", current: 42, values: [null, null, 42] }],
  });
  const gapBands = gapBandsModel(
    [
      { fromMs: 0, toMs: 1000, label: "Asleep" },
      { fromMs: 1000, toMs: 2000, label: "Loading history", pending: true },
    ],
    0,
    3000
  );
  await renderWithProviders(
    <HeatMatrix model={model} gapBands={gapBands} height={80} />
  );
  await fireEvent(screen.getByTestId("heat-gap-plot"), "layout", {
    nativeEvent: { layout: { width: 240, height: 40 } },
  });
  expect(screen.getByRole("image", { name: model.spoken })).toBeBusy();
  expect(screen.getByTestId("heat-gap")).toBeOnTheScreen();
  expect(screen.getByTestId("heat-cell")).toBeOnTheScreen();
  expect(screen.getByRole("note")).toHaveAccessibleName("Asleep");
});

test("hatches a pause over a bucket that still has a measured average", async () => {
  const model = heatMatrixModel({
    ...HEAT_MATRIX_FIXTURE,
    rows: [{ key: "zone-1", label: "Zone 01", current: 40, values: [40] }],
  });
  await renderWithProviders(
    <HeatMatrix
      model={model}
      height={80}
      gapBands={[
        {
          key: "pause",
          leftFrac: 0.25,
          widthFrac: 0.5,
          label: "Paused",
          paused: true,
          pending: false,
          fromMs: 0,
          toMs: 1,
          showCaption: false,
        },
      ]}
    />
  );
  await fireEvent(screen.getByTestId("heat-gap-plot"), "layout", {
    nativeEvent: { layout: { width: 200, height: 40 } },
  });
  expect(screen.getByTestId("heat-cell")).toBeOnTheScreen();
  expect(
    screen.getByRole("note", { name: PAUSE_EXPLANATION })
  ).toBeOnTheScreen();
});

test("keeps cells 10 pt tall as rectangular slots when history returns fewer columns", async () => {
  const model = heatMatrixModel(HEAT_MATRIX_FIXTURE);
  await renderWithProviders(
    <HeatMatrix model={model} height={0} sides={{ label: 28, reading: 34 }} />
  );
  // Wide enough that each cell is wider than the 10 pt row height.
  await fireEvent(screen.getByTestId("heat-plot"), "layout", {
    nativeEvent: { layout: { width: model.columns * 14 } },
  });
  const [cell] = screen.getAllByTestId("heat-cell");
  expect(cell?.props.width).toBe(12);
  expect(cell?.props.height).toBe(10);
});

test("announces a loading matrix without drawing missing buckets", async () => {
  const model = heatMatrixModel({ ...HEAT_MATRIX_FIXTURE, loading: true });
  const { rerender } = await renderWithProviders(
    <HeatMatrix model={model} height={80} />
  );

  expect(
    screen.getByRole("image", { name: model.spoken, busy: true })
  ).toBeOnTheScreen();
  expect(screen.queryByText("Loading history…")).toBeNull();
  expect(
    screen.getAllByTestId("heat-loading", { includeHiddenElements: true })
  ).toHaveLength(model.rows.length);
  expect(screen.queryAllByTestId("heat-gap")).toHaveLength(0);
  expect(screen.queryAllByTestId("heat-cell")).toHaveLength(0);
  const loaded = heatMatrixModel(HEAT_MATRIX_FIXTURE);
  await rerender(<HeatMatrix model={loaded} height={80} />);
  expect(screen.getByRole("image", { name: loaded.spoken })).not.toBeBusy();
  expect(
    screen.queryByTestId("heat-loading", { includeHiddenElements: true })
  ).toBeNull();
  expect(screen.getAllByTestId("heat-cell")).toHaveLength(
    loaded.cells.filter((cell) => cell.alpha !== null).length
  );
});

test("shows a visible empty state when the matrix has no rows", async () => {
  const model = heatMatrixModel({ ...HEAT_MATRIX_FIXTURE, rows: [] });
  await renderWithProviders(<HeatMatrix model={model} height={80} />);

  expect(screen.getByText("No samples in this range")).toBeOnTheScreen();
  expect(
    screen.getByRole("image", { name: model.spoken })
  ).toHaveAccessibilityValue({
    text: "No samples in this range",
  });
});

test.each(RING_GAUGE_FIXTURES)(
  "shows and announces the $input.label gauge",
  async ({ input, geometry, size }) => {
    const model = ringGaugeModel(input, geometry);
    await renderWithProviders(<RingGauge model={model} size={size} />);

    expect(
      screen.getByRole("image", { name: model.spoken })
    ).toHaveAccessibilityValue({
      text: model.spokenValue,
    });
    expect(screen.getByText(model.figure)).toBeOnTheScreen();
    expect(screen.getByText(model.label)).toBeOnTheScreen();
    expect(screen.getAllByTestId("ring-arc")).toHaveLength(model.arcs.length);
    if (model.secondary)
      expect(screen.getByText(model.secondary)).toBeOnTheScreen();
  }
);

test("shows and announces a missing ring reading", async () => {
  const model = ringGaugeModel(
    {
      value: null,
      max: 90,
      label: "CPU temperature",
      format: formatTemperature,
    },
    RING_GAUGE_DIMENSIONS[88]
  );
  await renderWithProviders(<RingGauge model={model} size={88} />);
  expect(screen.getByText(model.figure)).toBeOnTheScreen();
  expect(screen.getByTestId("ring-track")).toBeOnTheScreen();
  expect(screen.queryByTestId("ring-arc")).toBeNull();
  expect(
    screen.getByRole("image", { name: model.spoken })
  ).toHaveAccessibilityValue({
    text: model.spokenValue,
  });
});

test("gives a ring's caption more room at accessibility text sizes", async () => {
  jest.spyOn(ReactNative, "useWindowDimensions").mockReturnValue({
    width: 402,
    height: 874,
    fontScale: 1.65,
    scale: 3,
  });
  const model = ringGaugeModel(
    { value: 57, max: 90, label: "CPU temperature", format: formatTemperature },
    RING_GAUGE_DIMENSIONS[88]
  );
  await renderWithProviders(<RingGauge model={model} size={88} />);

  const ring = screen.getByRole("image", { name: model.spoken });
  const { width } = ReactNative.StyleSheet.flatten(ring.props.style);
  expect(width).toBeGreaterThan(88);
  expect(screen.getByText(model.figure)).toBeOnTheScreen();
  expect(screen.getByText(model.label)).toBeOnTheScreen();
});
