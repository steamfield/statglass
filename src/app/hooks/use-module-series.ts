import { MAX_CHART_POINTS } from "@core/chart-buckets";
import { useHistorySeries } from "~/hooks/use-history-series";
import { useWindowSeries, type WindowSeries } from "~/hooks/use-window-series";

/**
 * Module charts use the live ring for short rolling windows and stored history otherwise.
 *
 * @throws {RangeError} When `windowMs` or the grid interval is not a positive finite number.
 */
export function useModuleSeries(
  keys: readonly string[],
  windowMs: number,
  options: { brush?: boolean } = {}
): WindowSeries {
  const history = useHistorySeries(keys, windowMs, MAX_CHART_POINTS);
  const live = useWindowSeries(keys, windowMs, {
    ...options,
    enabled: !history.enabled,
  });
  if (!history.enabled) return live;
  return {
    values: history.grid?.values ?? {},
    tEndMs: history.grid?.endMs ?? 0,
    intervalMs: history.grid?.bucketMs ?? live.intervalMs,
    ringLoading: false,
    loading: history.loading,
    error: history.error,
  };
}
