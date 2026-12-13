/** Connect host readings and chart windows to the card renderers. */
import { formatPercent } from "@core/format";
import {
  selectBattery,
  selectCpu,
  selectGpu,
  selectMemory,
  selectNetwork,
  selectPowerSource,
} from "@core/live-selectors";
import {
  batteryCard,
  cpuCard,
  gpuCard,
  memoryCard,
  networkCard,
} from "@core/popover/cards";
import { memo } from "react";
import { BatteryCard } from "@/cards/battery-card";
import { AREA_HEIGHT } from "@/cards/card-stream";
import { CpuCard } from "@/cards/cpu-card";
import { GpuCard } from "@/cards/gpu-card";
import { MemoryCard } from "@/cards/memory-card";
import { NetworkCard } from "@/cards/network-card";
import type {
  BatteryCardProps,
  CpuCardProps,
  GpuCardProps,
  MemoryCardProps,
  ModuleCardProps,
  NetworkCardProps,
} from "@/cards/types";
import { useHostAddresses } from "@/data/addresses";
import { useDisplayUnits } from "@/data/display-units";
import { useHostLive } from "@/data/live";
import { useCompactStream, useNetworkBars } from "@/data/live-stream";
import { historyNoticeFor, useReadNotice } from "./card-notices";
import { LivePower } from "./live-card-power";
import {
  type LiveProps,
  selectAwaiting,
  useCardReading,
} from "./live-card-props";

const percentCeiling = { formatCeiling: formatPercent };
// The raw readings and stream props still feed the scaffold's card bodies.
// Content and controls use the same ModuleCardProps contract as the polish.
const CpuPresentation = memo(function CpuPresentation(props: CpuCardProps) {
  const presentation: ModuleCardProps = {
    ...props,
    card: "cpu",
    content: cpuCard(props.cpu, {
      compact: props.compact,
      chartLabel: props.stream?.ariaLabel,
    }),
  };
  return <CpuCard {...props} {...presentation} />;
});

function Cpu({ host, ...chrome }: LiveProps) {
  const cpu = useCardReading(host, chrome.stale, selectCpu);
  const stream = useCompactStream(host, {
    ...percentCeiling,
    accent: "cpu",
    seriesKey: "cpu.total",
    subject: "CPU",
    now: formatPercent(cpu.total),
    height: AREA_HEIGHT,
    compact: chrome.compact,
  });
  const notice = useReadNotice(host, "cpu.total");
  return (
    <CpuPresentation
      {...chrome}
      cpu={cpu}
      stream={stream}
      notice={notice}
      historyNotice={historyNoticeFor(stream.historyFailure)}
    />
  );
}

function Memory({
  host,
  totalBytes,
  macOs,
  ...chrome
}: LiveProps & { totalBytes: number | null; macOs: boolean }) {
  const reading = useCardReading(host, chrome.stale, selectMemory);
  const { bytes } = useDisplayUnits();
  const awaiting = useHostLive(host, selectAwaiting);
  // Until the layout arrives, an expanded Mac card keeps the shape it will
  // have (pressure and composition rows, as dashes) so data doesn't resize it.
  const memory =
    awaiting && macOs && !chrome.compact
      ? { ...reading, composition: true, hasPressure: true }
      : reading;
  const props: MemoryCardProps & ModuleCardProps = {
    ...chrome,
    notice: useReadNotice(host, "mem.used"),
    card: "memory",
    content: memoryCard(memory, {
      bytes,
      totalBytes,
      compact: chrome.compact,
    }),
    memory,
    totalBytes,
    bytes,
  };
  return <MemoryCard {...props} />;
}

const GpuPresentation = memo(function GpuPresentation(props: GpuCardProps) {
  const presentation: ModuleCardProps = {
    ...props,
    card: "gpu",
    content: gpuCard(props.gpu, { chartLabel: props.stream?.ariaLabel }),
  };
  return <GpuCard {...props} {...presentation} />;
});

function Gpu({ host, ...chrome }: LiveProps) {
  const gpu = useCardReading(host, chrome.stale, selectGpu);
  const stream = useCompactStream(host, {
    ...percentCeiling,
    accent: "gpu",
    seriesKey: "gpu.util",
    subject: "GPU",
    now: formatPercent(gpu.util),
    height: AREA_HEIGHT,
    compact: chrome.compact,
    yMax: 100,
  });
  const notice = useReadNotice(host, "gpu.util");
  return (
    <GpuPresentation
      {...chrome}
      gpu={gpu}
      stream={stream}
      notice={notice}
      historyNotice={historyNoticeFor(stream.historyFailure)}
    />
  );
}

const NetworkPresentation = memo(function NetworkPresentation(
  props: NetworkCardProps
) {
  const presentation: ModuleCardProps = {
    ...props,
    card: "network",
    content: networkCard(props.network, {
      ...(props.rate !== undefined && { rate: props.rate }),
      chartLabel: props.bars?.ariaLabel,
    }),
  };
  return <NetworkCard {...props} {...presentation} />;
});

function Network({ host, ...chrome }: LiveProps) {
  const network = useCardReading(host, chrome.stale, selectNetwork);
  const { rate } = useDisplayUnits();
  const bars = useNetworkBars(host, chrome.compact);
  // Only the expanded card shows address lines, and a host that isn't live
  // gets its connection state rather than a failed addresses read.
  const live = useHostLive(host, (state) => state.connection === "live");
  const addresses = useHostAddresses(
    host,
    !chrome.stale && !chrome.compact && live
  );
  const notice = useReadNotice(host, "net.rx_total", "net.tx_total");
  return (
    <NetworkPresentation
      {...chrome}
      bars={bars}
      network={network}
      rate={rate}
      addresses={addresses}
      notice={notice}
      historyNotice={historyNoticeFor(bars.historyFailure)}
    />
  );
}

function Battery({ host, ...chrome }: LiveProps) {
  const battery = useCardReading(host, chrome.stale, selectBattery);
  const source = useCardReading(host, chrome.stale, selectPowerSource);
  const props: BatteryCardProps & ModuleCardProps = {
    ...chrome,
    notice: useReadNotice(host, "battery.charge"),
    card: "battery",
    content: batteryCard(battery, { powerSource: source }),
    source,
    battery,
  };
  return <BatteryCard {...props} />;
}

/** Render the selected host module at the requested density. */
export const LiveCard = memo(function LiveCard({
  card,
  totalBytes,
  includeBattery,
  macOs,
  ...props
}: LiveProps & {
  card: ModuleCardProps["card"];
  totalBytes: number | null;
  includeBattery: boolean;
  /** The host is a Mac, so its loading cards take the Mac's shape. */
  macOs: boolean;
}) {
  switch (card) {
    case "cpu":
      return <Cpu {...props} />;
    case "memory":
      return <Memory {...props} totalBytes={totalBytes} macOs={macOs} />;
    case "gpu":
      return <Gpu {...props} />;
    case "power":
      return (
        <LivePower {...props} includeBattery={includeBattery} macOs={macOs} />
      );
    case "network":
      return <Network {...props} />;
    case "battery":
      return <Battery {...props} />;
  }
});
