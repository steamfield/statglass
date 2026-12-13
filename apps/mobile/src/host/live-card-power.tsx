/** The host page's Power card wiring: readings, battery, and the compact trace. */
import { formatWatts } from "@core/format";
import {
  selectBattery,
  selectPower,
  selectPowerSource,
} from "@core/live-selectors";
import { powerCard } from "@core/popover/cards";
import type { StreamAreaData } from "@core/widget-models/stream-area";
import { PowerCard } from "@/cards/power-card";
import type { ModuleCardProps, PowerCardProps } from "@/cards/types";
import { useHostLive } from "@/data/live";
import { useCompactStream, type WithHistoryFailure } from "@/data/live-stream";
import { historyNoticeFor, useReadNotice } from "./card-notices";
import {
  type LiveProps,
  selectAwaiting,
  useCardReading,
} from "./live-card-props";

const noBattery = () => null;

type PowerLiveProps = LiveProps & { includeBattery: boolean; macOs: boolean };

/** Render Power; only the compact card reads the 14 pt system-power trace. */
export function LivePower(props: PowerLiveProps) {
  return props.compact ? (
    <CompactPower {...props} />
  ) : (
    <PowerBody {...props} stream={null} />
  );
}

function CompactPower(props: PowerLiveProps) {
  const stream = useCompactStream(props.host, {
    accent: "power",
    seriesKey: "power.system",
    subject: "System power",
    height: 14,
    compact: true,
    formatCeiling: formatWatts,
  });
  return <PowerBody {...props} stream={stream} />;
}

function PowerBody({
  host,
  includeBattery,
  macOs,
  stream,
  ...chrome
}: PowerLiveProps & {
  stream: WithHistoryFailure<StreamAreaData> | null;
}) {
  const reading = useCardReading(host, chrome.stale, selectPower);
  const awaiting = useHostLive(host, selectAwaiting);
  // A Mac reports power by component; keep those rails while the layout loads.
  const power = awaiting && macOs ? { ...reading, components: true } : reading;
  const source = useCardReading(host, chrome.stale, selectPowerSource);
  const battery = useCardReading(
    host,
    chrome.stale,
    includeBattery ? selectBattery : noBattery
  );
  // As on the Mac, the card's notice is system power's; the battery's sits by its meter.
  const notice = useReadNotice(host, "power.system");
  const batteryReadNotice = useReadNotice(host, "battery.charge");
  const props: PowerCardProps & ModuleCardProps = {
    ...chrome,
    notice,
    historyNotice: historyNoticeFor(stream?.historyFailure),
    card: "power",
    content: powerCard(power, { battery, powerSource: source }),
    power,
    source,
    battery,
    awaiting,
    batteryNotice: includeBattery ? batteryReadNotice : undefined,
  };
  return <PowerCard {...props} stream={stream} />;
}
