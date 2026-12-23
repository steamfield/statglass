/** Power draw, sensors and battery history for a host. */
import { formatWatts } from "@core/format";
import type { Capabilities, Event, HostId } from "@core/generated/types";
import { clusterFreqKey, selectPowerSource } from "@core/live-selectors";
import { POWER_HERO } from "@core/module-hero";
import { moduleState, unavailableText } from "@core/module-state";
import { FULL_TABLE } from "@core/process-interest";
import { DAY_MS } from "@core/time-grid";
import { View } from "react-native";
import { shallow } from "zustand/shallow";
import { MODULE_TITLES, type ModuleRead } from "@/data/history";
import { useHostLive, useHostLiveSubscription } from "@/data/live";
import { type ModuleSeries, useModuleSeries } from "@/data/module-series";
import { useTemperatureUnits } from "@/data/temperature-unit";
import { ChartCard } from "@/module/chart-card";
import { ConnectionNotice } from "@/module/connection-notice";
import { useTemperatureEventLabel } from "@/module/event-labels";
import { EventLabelContext } from "@/module/events-list";
import { LiveProcessTable } from "@/module/live-process-table";
import { ModuleChart } from "@/module/module-chart";
import { ModuleFrame } from "@/module/module-frame";
import { ModulePlaceholder } from "@/module/module-loading";
import { ModuleNotice } from "@/module/module-notice";
import { EmbeddedBatteryDay } from "@/module/pages/battery/battery-day";
import type { ModulePageProps } from "@/module/pages/index";
import { SeriesChart, type SeriesView } from "@/module/series-chart";
import { type ModulePage, useModulePage } from "@/module/use-module-page";
import { Text } from "@/ui/text";
import { BarSwatch } from "@/widgets/stack-bar";
import { PowerRings } from "./power-rings";
import { CpuPowerNote, PowerStats } from "./power-stats";
import { PowerSubtitle } from "./power-subtitle";
import { ThermalHistory } from "./thermal-history";

/** Plot height of the system power chart, matching the desktop. */
const POWER_CHART_HEIGHT = 220;
const POWER_READ: ModuleRead = {
  module: "power",
  selection: POWER_HERO.keys.map((metric) => ({ metric, labels: [] })),
  gridKeys: POWER_HERO.keys,
};

function powerAvailability(caps: Capabilities | null) {
  const state = moduleState(caps, null, "power");
  const power = caps !== null && state === "on";
  const sensorCap = caps?.modules.sensors;
  const sensors = typeof sensorCap === "object" && "available" in sensorCap;
  const message =
    state === "unknown_chip"
      ? "Power & Sensors is not available on this Mac."
      : caps !== null && !power && !sensors
        ? (unavailableText(state, "host") ??
          "Power & Sensors is not available.")
        : null;
  return {
    pending: caps === null,
    power,
    sensors,
    message,
    battery: caps !== null && moduleState(caps, null, "battery") === "on",
  };
}

/** Render available power and sensor sections for the host. */
export function PowerPage({ host, remote }: ModulePageProps) {
  const {
    windowMs,
    setWindowMs,
    width,
    setWidth,
    record: hostRecord,
    connected,
    connection,
    live,
    range,
  } = useModulePage(host, remote);
  useHostLiveSubscription(host);
  const available = useHostLive(
    host,
    ({ capabilities }) => powerAvailability(capabilities),
    shallow
  );
  const history = useModuleSeries(
    host,
    POWER_READ,
    range,
    width,
    connected && available.power
  );
  const units = useTemperatureUnits();
  const formatEvent = useTemperatureEventLabel(units);
  const { events } = history;
  const source = useHostLive(host, selectPowerSource);
  const pCluster = hostRecord?.info.cpu_topology.find(
    ({ kind }) => kind !== "efficiency"
  );
  const showSections =
    connected && !available.pending && available.message === null;

  return (
    <EventLabelContext.Provider value={formatEvent}>
      <ModuleFrame
        eventsLoading={history.isLoading}
        title={MODULE_TITLES.power}
        subtitle={
          live && available.power && source !== null ? (
            <PowerSubtitle host={host} source={source} />
          ) : null
        }
        range={windowMs}
        onRange={setWindowMs}
        events={events}
        showDate={windowMs >= DAY_MS}
      >
        {powerNotice(connection, connected ? available.message : null)}
        {connected &&
          available.pending &&
          (connection.state === "live" ||
            connection.label === "Connecting") && (
            <ModulePlaceholder module="power" />
          )}
        {showSections && (
          <>
            <PowerRings
              host={host}
              live={live}
              units={units}
              pFreqKey={pCluster ? clusterFreqKey(pCluster.name) : ""}
              source={live ? source : null}
              hasPower={available.power}
              showPassiveCooling={
                available.sensors && hostRecord?.info.os === "mac_os"
              }
            />
            {available.power && (
              <PowerDraw
                host={host}
                hostName={hostRecord?.display_name}
                history={history}
                onWidth={setWidth}
                live={live}
                range={range}
                formatEvent={formatEvent}
              />
            )}
            {available.sensors && (
              <ThermalHistory
                host={host}
                hostName={hostRecord?.display_name}
                range={range}
                live={live}
                units={units}
              />
            )}
            {available.battery && (
              <EmbeddedBatteryDay
                host={host}
                hostName={hostRecord?.display_name}
                range={range}
                clockOffset={range.offsetMs}
                live={live}
                units={units}
              />
            )}
            <LiveProcessTable host={host} sort="energy" view={FULL_TABLE} />
          </>
        )}
      </ModuleFrame>
    </EventLabelContext.Provider>
  );
}

function systemLines(grid: SeriesView["grid"]) {
  return POWER_HERO.lines(grid?.values ?? {}).map((line) => ({
    ...line,
    label: "System",
  }));
}

function powerNotice(
  connection: ModulePage["connection"],
  unavailable: string | null
) {
  if (unavailable) return <ModuleNotice message={unavailable} />;
  return connection.state === "live" ? null : (
    <ConnectionNotice connection={connection} />
  );
}

function PowerDraw({
  host,
  hostName,
  history,
  onWidth,
  live,
  range,
  formatEvent,
}: {
  host: HostId;
  hostName: string | undefined;
  history: ModuleSeries;
  onWidth(width: number): void;
  live: boolean;
  range: ModulePage["range"];
  formatEvent: (event: Event) => string;
}) {
  const { data, events } = history;
  return (
    <>
      <PowerStats host={host} live={live} stats={data?.stats ?? []} />
      <ChartCard
        accent="power"
        className="gap-2"
        testID="history-plot-layout"
        onLayout={({ nativeEvent }) => onWidth(nativeEvent.layout.width)}
      >
        <View className="flex-row items-center gap-1.5">
          <BarSwatch accent="power" step={1} />
          <Text variant="caption">System</Text>
        </View>
        <SeriesChart
          series={history}
          hostName={hostName}
          render={({ grid, displayedRange, loading }) => (
            <ModuleChart
              series={systemLines(grid)}
              gaps={data?.gaps ?? []}
              ceiling={{ min: POWER_HERO.yAxis.min }}
              format={formatWatts}
              range={displayedRange}
              nowMs={Math.max(range.toMs, displayedRange.toMs)}
              events={events ?? []}
              formatEvent={formatEvent}
              clockOffsetMs={range.offsetMs}
              height={POWER_CHART_HEIGHT}
              accent="power"
              module="power"
              label={`${MODULE_TITLES.power} history`}
              grid={grid}
              loading={loading}
            />
          )}
        />
        <CpuPowerNote host={host} live={live} />
      </ChartCard>
    </>
  );
}
