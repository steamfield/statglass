import type { LiveMsg, SeriesKey } from "@core/generated/types";
import type { MockTransport } from "@core/mock-transport";
import { waitForLiveSubscriber } from "@test/helpers/module-screen";
import { act } from "@testing-library/react-native";

type RingRows = readonly (readonly (number | null)[])[];

/** Send a layout and one-second backfill ending at the given host time. */
export async function startRing(
  transport: MockTransport,
  {
    layout,
    series,
    rows,
    endMs,
    kind = "gauge",
    status,
  }: {
    layout: number;
    series: SeriesKey[];
    rows: RingRows;
    endMs: number;
    kind?: Extract<LiveMsg, { kind: "layout" }>["kinds"][number];
    status?: Extract<LiveMsg, { kind: "status" }>;
  }
) {
  await waitForLiveSubscriber(transport);
  await act(() => {
    if (status) transport.push(status);
    transport.push({
      kind: "layout",
      layout_no: layout,
      series,
      kinds: series.map(() => kind),
    });
    if (rows.length === 0) return;
    transport.push({
      kind: "backfill",
      layout_no: layout,
      timeline: 0,
      interval_ms: 1000,
      start_ms: endMs - (rows.length - 1) * 1000,
      holds_ms: series.map(() => 1000),
      rows: rows.map((row) => [...row]),
    });
  });
}
