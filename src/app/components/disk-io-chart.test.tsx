/** Gap labels on the disk read/write chart, by the kind of host that records. */

import type { DiskIoPage } from "@core/generated/types";
import type { ScenarioName } from "@core/mock/fixtures";
import { HOUR_MS, MINUTE_MS } from "@core/time-grid";
import { screen } from "@testing-library/react";
import { renderWithProviders } from "@tests/test-utils";
import { useDiskIoReadWriteChart } from "./disk-io-chart";

const TO = 1_800_000_000_000;
const RANGE = { fromMs: TO - HOUR_MS, toMs: TO };
const PAGE: DiskIoPage = {
  from_ms: RANGE.fromMs,
  to_ms: TO,
  tier: "m1",
  bucket_ms: MINUTE_MS,
  points: [],
  gaps: [
    {
      start_ms: TO - 40 * MINUTE_MS,
      end_ms: TO - 20 * MINUTE_MS,
      module: null,
      reason: "app_not_running",
    },
  ],
  read_bytes: null,
  write_bytes: null,
  read_covered_ms: 0,
  write_covered_ms: 0,
};

function GapLabels() {
  const { gaps } = useDiskIoReadWriteChart(PAGE, RANGE, TO);
  return gaps.map((gap) => <p key={gap.fromMs}>{gap.label}</p>);
}

it.each<[string, ScenarioName[], string]>([
  ["the agent on a Linux host", ["linux"], "Agent wasn’t running"],
  ["StatGlass on a Mac", [], "StatGlass wasn’t running"],
])("names %s in a gap where nothing recorded", async (_, scenarios, label) => {
  const { transport } = renderWithProviders(<GapLabels />, {
    transportOptions: { scenarios, historyRows: 1 },
  });
  onTestFinished(() => transport.dispose());
  expect(await screen.findByText(label)).toBeVisible();
});
