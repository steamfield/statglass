/** Battery readings and charge history for a host. */
import { formatPercent, formatWatts, MISSING, wattsParts } from "@core/format";
import type { HostId, PowerSource } from "@core/generated/types";
import { selectPowerSource } from "@core/live-selectors";
import { BATTERY_HERO } from "@core/module-hero";
import { moduleState, unavailableText } from "@core/module-state";
import { FULL_TABLE } from "@core/process-interest";
import { DAY_MS } from "@core/time-grid";
import type { ModuleRead } from "@/data/history";
import {
  remoteStatusLine,
  useHostLive,
  useHostLiveSubscription,
} from "@/data/live";
import { useModuleSeries } from "@/data/module-series";
import { useTemperatureUnits } from "@/data/temperature-unit";
import { useTemperatureEventLabel } from "@/module/event-labels";
import { EventLabelContext } from "@/module/events-list";
import { LiveProcessTable } from "@/module/live-process-table";
import { ModuleFrame } from "@/module/module-frame";
import { ModulePlaceholder } from "@/module/module-loading";
import { ModuleNotice } from "@/module/module-notice";
import type { ModulePageProps } from "@/module/pages/index";
import { RingCard, RingCards } from "@/module/rings/ring-cards";
import { useWattRingCeiling } from "@/module/rings/watt-ring-ceiling";
import { SeriesChart } from "@/module/series-chart";
import { useModulePage } from "@/module/use-module-page";
import {
  BatteryDayCard,
  batteryTimeField,
  ChargeChart,
  useBatteryReadings,
} from "./battery-day";

const BATTERY_READ: ModuleRead = {
  module: "battery",
  selection: BATTERY_HERO.keys.map((metric) => ({ metric, labels: [] })),
  gridKeys: BATTERY_HERO.keys,
};

const SOURCE_TEXT: Record<PowerSource, string> = {
  battery: "On battery",
  charging: "Charging",
  adapter: "On power adapter, not charging",
  unknown: "Power source unknown",
};

function batterySubtitle(readings: ReturnType<typeof useBatteryReadings>) {
  if (readings.source === null) return null;
  const source = SOURCE_TEXT[readings.source];
  const time = batteryTimeField(readings);
  return time.value !== MISSING && readings.source !== "unknown"
    ? `${source} · ${time.value} ${time.label.toLowerCase()}`
    : source;
}

/** The live subtitle line; reads its own readings so a tick re-renders only it. */
function BatterySubtitle({ host, live }: { host: HostId; live: boolean }) {
  return batterySubtitle(useBatteryReadings(host, live));
}

function BatteryRings({ host, live }: { host: HostId; live: boolean }) {
  const readings = useBatteryReadings(host, live);
  const ceiling = useWattRingCeiling(
    host,
    "battery.power",
    live,
    readings.powerW,
    10
  );
  const { charge, health, cycles, powerW, systemW } = readings;
  const time = batteryTimeField(readings);
  const draw = powerW === null ? null : Math.abs(powerW);
  const flow =
    powerW === null
      ? "No reading"
      : Math.abs(powerW) < 0.05
        ? "No current into or out of the battery"
        : powerW < 0
          ? "Drawn from the battery"
          : "Charging the battery";
  return (
    <RingCards>
      <RingCard
        title="Charge"
        accent="battery"
        ring={{
          label: "Battery charge",
          value: charge,
          max: 100,
          format: formatPercent,
          accent: "battery",
        }}
        detail={`${time.label} · ${time.value}`}
      />
      <RingCard
        title="Health"
        accent="battery"
        ring={{
          label: "Battery health",
          value: health,
          max: 100,
          format: formatPercent,
          accent: "battery",
        }}
        detail={`Cycles · ${cycles ?? MISSING}`}
      />
      <RingCard
        title="Power"
        accent="battery"
        unit="W"
        ring={{
          label: "Battery power (W)",
          value: draw,
          max: ceiling,
          format: (value) => wattsParts(value).value,
          accent: "battery",
        }}
        detail={`${flow} · System ${formatWatts(systemW).replace(" ", "\u00a0")}`}
      />
    </RingCards>
  );
}

/** Render battery readings and the selected charge history range. */
export function BatteryPage({ host, remote }: ModulePageProps) {
  const {
    windowMs,
    setWindowMs,
    width,
    setWidth,
    record,
    connected,
    connection,
    live,
    range,
  } = useModulePage(host, remote);
  const units = useTemperatureUnits();
  useHostLiveSubscription(host);
  const caps = useHostLive(host, (s) => s.capabilities);
  const state = moduleState(caps, null, "battery");
  const available = caps !== null && state === "on";
  const history = useModuleSeries(
    host,
    BATTERY_READ,
    range,
    width,
    connected && available
  );
  // Only whether a source is known; the subtitle reads the per-tick values.
  const hasSource = useHostLive(host, (s) =>
    live ? selectPowerSource(s) !== null : false
  );
  const { events } = history;
  const formatEvent = useTemperatureEventLabel(units);
  return (
    <EventLabelContext.Provider value={formatEvent}>
      <ModuleFrame
        eventsLoading={history.isLoading}
        title="Battery"
        subtitle={
          hasSource ? <BatterySubtitle host={host} live={live} /> : null
        }
        range={windowMs}
        onRange={setWindowMs}
        events={events}
        showDate={windowMs >= DAY_MS}
      >
        {!connected ? (
          <ModuleNotice
            message={remoteStatusLine(remote)?.label ?? "Reconnecting"}
          />
        ) : caps !== null && !available ? (
          <ModuleNotice
            message={
              unavailableText(state, "host") ?? "Battery is not available."
            }
          />
        ) : (
          <>
            {!live && <ModuleNotice message={connection.label} />}
            {caps === null && (live || connection.label === "Connecting") && (
              <ModulePlaceholder module="battery" />
            )}
            {available && (
              <>
                <BatteryRings host={host} live={live} />
                <BatteryDayCard
                  chart={
                    <SeriesChart
                      series={history}
                      hostName={record?.display_name}
                      render={(view) => (
                        <ChargeChart
                          view={view}
                          gaps={history.data?.gaps ?? []}
                          requestedTo={range.toMs}
                          clockOffset={range.offsetMs}
                          events={events}
                          formatEvent={formatEvent}
                        />
                      )}
                    />
                  }
                  onWidth={setWidth}
                  units={units}
                  host={host}
                  live={live}
                />
              </>
            )}
          </>
        )}
        {connected && available && (
          <LiveProcessTable host={host} sort="energy" view={FULL_TABLE} />
        )}
      </ModuleFrame>
    </EventLabelContext.Provider>
  );
}
