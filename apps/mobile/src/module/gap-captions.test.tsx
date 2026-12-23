import { MOCK_HOST_ID } from "@core/mock/fixtures";
import { createMockTransport } from "@core/mock-transport";
import { afterEach, beforeEach, expect, jest, test } from "@jest/globals";
import {
  layoutChart,
  openModule,
  setModuleClock,
} from "@test/helpers/module-screen";
import { fireEvent, screen } from "@testing-library/react-native";

beforeEach(setModuleClock);
afterEach(() => {
  jest.useRealTimers();
});

const HOSTS = [
  {
    os: "Linux",
    host: "remote-gaps",
    // The host's agent stopped 10 hours ago.
    range: "Last 1 day",
    caption: "Agent wasn’t running",
  },
  {
    os: "Mac",
    host: MOCK_HOST_ID,
    // The app was closed one afternoon three days ago.
    range: "Last 7 days",
    caption: "StatGlass wasn’t running",
  },
];
const CHARTS = [
  { chart: "CPU history", module: "cpu", card: "history-plot-layout" },
  {
    chart: "core load",
    module: "cpu",
    card: "core-heatmap-layout",
    heat: true,
  },
  { chart: "network history", module: "network", card: "history-plot-layout" },
  {
    chart: "sensors",
    module: "power",
    card: "thermal-heatmap-layout",
    heat: true,
  },
];

test.each(
  HOSTS.flatMap((host) => CHARTS.map((chart) => ({ ...host, ...chart })))
)(
  "$chart on a $os host names the program that stopped",
  async ({ host, range, caption, module, card, heat }) => {
    const transport = createMockTransport({
      scenarios: ["remote-gaps"],
      autoTick: false,
    });
    await openModule(transport, module, host);
    await fireEvent.press(await screen.findByRole("tab", { name: /^More/ }));
    await fireEvent.press(screen.getByRole("button", { name: range }));
    await layoutChart(card);
    if (heat) await layoutChart("heat-gap-plot", 200, 80);
    else await layoutChart("history-chart-plot");
    expect(
      (await screen.findAllByRole("note", { name: caption })).length
    ).toBeGreaterThan(0);
  }
);
