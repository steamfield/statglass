/** Battery charge card and embedded charge-history chart shared by Battery and Power & Sensors. */
import {
  formatPercent,
  formatTemperature,
  formatWattHours,
  MISSING,
  type TemperatureUnits,
} from "@core/format";
import { batteryTime } from "@core/format/battery";
import type { Event, Gap, HostId } from "@core/generated/types";
import { historyGrid } from "@core/history-grid";
import { held, selectBattery, selectPowerSource } from "@core/live-selectors";
import type { HostLive } from "@core/live-state";
import { BATTERY_HERO } from "@core/module-hero";
import { useRouter } from "expo-router";
import { memo, type ReactNode, useMemo, useState } from "react";
import { shallow } from "zustand/shallow";
import {
  useHistoryRange,
  useHostHistory,
  useRefreshOnRangeChange,
} from "@/data/history";
import { useHostLive } from "@/data/live";
import { usePhoneSettings } from "@/data/phone-settings";

import { HistoryNotice } from "@/module/history-notice";
import { ModuleChart } from "@/module/module-chart";
import type { SeriesView } from "@/module/series-chart";
import { Card } from "@/ui/card";
import { ListRow } from "@/ui/list-row";
import { Text } from "@/ui/text";
import { StatList } from "@/widgets/stat-list";

const SELECTION = BATTERY_HERO.keys.map((metric) => ({ metric, labels: [] }));

export function useBatteryReadings(host: HostId, live: boolean) {
  return useHostLive(host, live ? selectBatteryReadings : () => EMPTY, shallow);
}

function selectBatteryReadings(s: HostLive) {
  const { charge, health, cycles, timeRemainingMin } = selectBattery(s);
  return {
    charge,
    health,
    cycles,
    timeRemainingMin,
    source: selectPowerSource(s),
    powerW: held(s, "battery.power"),
    systemW: held(s, "power.system"),
    capacityWh: held(s, "battery.capacity_wh"),
    designWh: held(s, "battery.design_wh"),
    tempC: held(s, "battery.temp"),
  };
}

const EMPTY = {
  charge: null,
  timeRemainingMin: null,
  health: null,
  cycles: null,
  source: null,
  powerW: null,
  systemW: null,
  capacityWh: null,
  designWh: null,
  tempC: null,
};

export function batteryTimeField(
  readings: ReturnType<typeof useBatteryReadings>
) {
  const time = batteryTime(readings, readings.source);
  return readings.source === "adapter" || readings.timeRemainingMin === null
    ? { ...time, value: MISSING }
    : time;
}

/** Plot height of the battery charge chart, matching the desktop. */
const CHARGE_CHART_HEIGHT = 140;

/** The battery charge line over the points `view` supplies. */
export function ChargeChart({
  view,
  gaps,
  requestedTo,
  clockOffset,
  events = [],
  formatEvent,
}: {
  view: SeriesView;
  gaps: readonly Gap[];
  requestedTo: number;
  clockOffset: number;
  events?: readonly Event[] | undefined;
  formatEvent?: ((event: Event) => string) | undefined;
}) {
  const { grid, displayedRange, loading } = view;
  const series = useMemo(
    () =>
      BATTERY_HERO.lines(grid?.values ?? {}).map((line) => ({
        ...line,
        label: "Charge",
      })),
    [grid]
  );
  return (
    <ModuleChart
      key={displayedRange.toMs - displayedRange.fromMs}
      series={series}
      gaps={gaps}
      ceiling={100}
      format={formatPercent}
      range={displayedRange}
      nowMs={Math.max(requestedTo, displayedRange.toMs)}
      events={events}
      formatEvent={formatEvent}
      clockOffsetMs={clockOffset}
      height={CHARGE_CHART_HEIGHT}
      accent="battery"
      module="battery"
      label="Battery charge history"
      grid={grid}
      loading={loading}
    />
  );
}

/**
 * The battery card: readings above `chart`, which draws the charge history. The card
 * reads the live readings itself, so a tick re-renders it while `chart`, an element
 * its parent built, keeps its identity and is skipped.
 */
export function BatteryDayCard({
  chart,
  onWidth,
  units,
  host,
  live,
  onOpenBattery,
}: {
  chart: ReactNode;
  onWidth(width: number): void;
  units: TemperatureUnits;
  host: HostId;
  live: boolean;
  onOpenBattery?: () => void;
}) {
  const readings = useBatteryReadings(host, live);
  const { charge, health, cycles, capacityWh, designWh, tempC } = readings;
  const time = batteryTimeField(readings);
  return (
    <Card
      className="gap-3"
      testID="battery-charge-layout"
      onLayout={({ nativeEvent }) => onWidth(nativeEvent.layout.width)}
    >
      <Text variant="cardTitle" accessibilityRole="header">
        {BATTERY_HERO.subject}
      </Text>
      <StatList
        items={[
          { label: "Charge", value: formatPercent(charge) },
          { label: "Health", value: formatPercent(health) },
          {
            label: "Cycles",
            value: cycles === null ? MISSING : String(cycles),
          },
          time,
          {
            label: "Full charge",
            value: formatWattHours(capacityWh),
            ...(capacityWh !== null && {
              unit:
                designWh === null ? "Wh" : `of ${formatWattHours(designWh)} Wh`,
            }),
          },
          { label: "Temperature", value: formatTemperature(tempC, { units }) },
        ]}
      />
      {chart}
      {onOpenBattery && (
        <ListRow
          title="Open Battery"
          accessory="chevron"
          onPress={onOpenBattery}
        />
      )}
    </Card>
  );
}

function hasChargeSamples(grid: SeriesView["grid"]) {
  return BATTERY_HERO.lines(grid?.values ?? {}).some(({ values }) =>
    values.some((value) => value !== null)
  );
}

/** Embedded battery card on Power & Sensors; follows the global chart range. */
export const EmbeddedBatteryDay = memo(function EmbeddedBatteryDay({
  host,
  hostName,
  clockOffset,
  live,
  units,
}: {
  host: HostId;
  hostName: string | undefined;
  clockOffset: number;
  live: boolean;
  units: TemperatureUnits;
}) {
  const router = useRouter();
  const [width, setWidth] = useState<number | null>(null);
  const windowMs = usePhoneSettings((settings) => settings.chartWindowMs);
  const range = useHistoryRange(windowMs, clockOffset);
  const query = useHostHistory(host, SELECTION, range, width);
  useRefreshOnRangeChange(windowMs, query);
  const displayedRange = query.data?.range ?? range;
  const data = query.data?.page;
  const grid = useMemo(
    () =>
      data
        ? historyGrid(
            data,
            BATTERY_HERO.keys,
            displayedRange.fromMs,
            displayedRange.toMs
          )
        : null,
    [data, displayedRange]
  );
  return (
    <BatteryDayCard
      chart={
        <>
          <ChargeChart
            view={{
              grid,
              displayedRange,
              source: "history",
              loading: query.isPending,
              error: query.error,
            }}
            gaps={data?.gaps ?? []}
            requestedTo={range.toMs}
            clockOffset={clockOffset}
          />
          <HistoryNotice
            query={query}
            hostName={hostName}
            hasSamples={hasChargeSamples(grid)}
          />
        </>
      }
      onWidth={setWidth}
      units={units}
      host={host}
      live={live}
      onOpenBattery={() =>
        router.push({
          pathname: "/(hosts)/[host]/[module]",
          params: { host, module: "battery" },
        })
      }
    />
  );
});
