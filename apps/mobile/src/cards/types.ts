/**
 * Props of the phone's popover cards. Each card is presentational: it takes
 * a core live selection (and a prepared stream where it draws one) plus the
 * chrome every card shares, and renders it.
 */
import type { ByteUnits, RateUnits } from "@core/format";
import type { PowerSource } from "@core/generated/types";
import type {
  BatterySelection,
  CpuSelection,
  GpuSelection,
  MemorySelection,
  NetworkSelection,
  PowerSelection,
} from "@core/live-selectors";
import type { ModuleState, UiModule } from "@core/module-state";
import type { PopoverCard } from "@core/popover/card-order";
import type { CardContent } from "@core/popover/cards";
import type { MirrorBarsData } from "@core/widget-models/mirror-bars";
import type { StreamAreaData } from "@core/widget-models/stream-area";
import type { ReactNode } from "react";
import type { ViewProps } from "react-native";

export interface ModuleCardProps
  extends Pick<ViewProps, "accessibilityActions" | "onAccessibilityAction"> {
  card: PopoverCard;
  content: CardContent;
  compact: boolean;
  onToggleDensity(): void;
  onOpen(): void;
  stale: boolean;
  /** Why the card's collector has no current reading, in the popover's words. */
  notice?: string | undefined;
  /** The compact history failure line with retry, under the plot. */
  historyNotice?: ReactNode;
}

/** Props shared by the current card renderers. */
export interface CardChrome
  extends Pick<
    ModuleCardProps,
    | "compact"
    | "onToggleDensity"
    | "onOpen"
    | "stale"
    | "notice"
    | "historyNotice"
    | "accessibilityActions"
    | "onAccessibilityAction"
  > {
  /** Accepted from the host stack scaffold until it owns the whole gesture. */
  onLongPress?(): void;
}

export interface CpuCardProps extends CardChrome {
  cpu: CpuSelection;
  stream: StreamAreaData | null;
}

export interface MemoryCardProps extends CardChrome {
  memory: MemorySelection;
  /** Installed capacity from the host record. */
  totalBytes: number | null;
  /** Memory unit for the used figure; GB when absent (the welcome example). */
  bytes?: ByteUnits;
}

export interface GpuCardProps extends CardChrome {
  gpu: GpuSelection;
  stream: StreamAreaData | null;
}

export interface PowerCardProps extends CardChrome {
  power: PowerSelection;
  source: PowerSource | null;
  /** Battery readings when Power and Battery share the card. */
  battery: BatterySelection | null;
  /** No layout yet: draw the expected rows as dashes, never "No power readings". */
  awaiting?: boolean;
  /** The 14 pt system-power trace of the compact card. Null draws no trace. */
  stream?: StreamAreaData | null;
  /** The battery's read-failure notice, shown by its meter rather than under the card. */
  batteryNotice?: string | undefined;
}

/** What the host answered about its addresses, as the Network card needs it. */
export interface CardAddresses {
  /** The local address: the first IPv4, else the first IPv6; null when there is none. */
  lan: string | null;
  /** The public address lookup: still running, its answer, or no answer. */
  publicIp: { state: "pending" | "ready" | "unavailable"; ip?: string };
  /** Why the addresses couldn't be read at all. */
  error: string | null;
}

export interface NetworkCardProps extends CardChrome {
  network: NetworkSelection;
  bars: MirrorBarsData | null;
  /** Read only for the expanded card; absent when the host gave none. */
  addresses?: CardAddresses;
  /** Network unit for the rates; MB/s when absent (the welcome example). */
  rate?: RateUnits;
}

export interface BatteryCardProps extends CardChrome {
  battery: BatterySelection;
  source: PowerSource | null;
}

/** A module the host cannot run, in place of its card. */
export interface UnavailableCardProps {
  module: UiModule;
  state: ModuleState;
}
