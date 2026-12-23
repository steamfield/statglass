import type {
  Event,
  HostHistoryPage,
  HostHistoryRequest,
} from "@core/generated/types";
import type { MockTransport } from "@core/mock-transport";
import { MINUTE_MS } from "@core/time-grid";

export function emptyPage(
  request: HostHistoryRequest,
  overrides: Partial<HostHistoryPage> = {}
): HostHistoryPage {
  return {
    tier: "m1",
    bucket_ms: MINUTE_MS,
    complete_to_ms: request.to_ms ?? request.from_ms,
    series: [],
    gaps: [],
    events: [],
    stats: [],
    clamped: [],
    ...overrides,
  };
}

/** One even bucket per requested point, with a stable measurement per metric. */
export function storedReply(
  request: HostHistoryRequest,
  values: Readonly<Record<string, number>>
): HostHistoryPage {
  const toMs = request.to_ms ?? request.from_ms;
  const bucketMs = Math.ceil((toMs - request.from_ms) / request.max_points);
  return emptyPage(request, {
    tier: "live1s",
    bucket_ms: bucketMs,
    series: request.series.map((key) => {
      const avg = values[key.metric] ?? 0;
      return {
        key,
        hold_ms: bucketMs,
        points: Array.from({ length: request.max_points }, (_, i) => ({
          t: request.from_ms + i * bucketMs,
          avg,
          min: avg,
          max: avg,
        })),
      };
    }),
  });
}

type Read = MockTransport["hostHistory"];

export const eventsReply =
  (events: Event[]): Read =>
  async (request) => ({
    status: "ok",
    data: emptyPage(request, { events }),
  });

export function cpuPage(request: HostHistoryRequest): HostHistoryPage {
  const { series, from_ms } = request;
  return {
    ...emptyPage(request),
    gaps: [
      {
        start_ms: from_ms + MINUTE_MS,
        end_ms: from_ms + 2 * MINUTE_MS,
        module: null,
        reason: "paused",
      },
    ],
    series: [
      {
        key: series[0] ?? { metric: "cpu.total", labels: [] },
        hold_ms: 0,
        points: [
          { t: from_ms, min: 21, avg: 30, max: 39 },
          { t: from_ms + MINUTE_MS, min: 40, avg: 50, max: 60 },
        ],
      },
    ],
  };
}
