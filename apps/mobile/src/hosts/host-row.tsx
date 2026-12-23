/** The hosts list's connection status, readings and row action. */
import type { HostRecord, OsKind } from "@core/generated/types";
import {
  hostStatusSummary,
  type PhoneRemoteHostStatus,
  type Tone,
} from "@core/phone-connection";
import { failureReason } from "@core/remote-errors";
import {
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useWindowDimensions, View } from "react-native";
import Animated, {
  useAnimatedStyle,
  withTiming,
} from "react-native-reanimated";
import { StatusIcon } from "@/cards/module-card";
import { useDisplayUnits } from "@/data/display-units";
import { useHostSparkline } from "@/data/host-sparkline";
import {
  useClearOfflineHostReadings,
  useHostStatus,
  useHostVitals,
} from "@/data/hosts";
import {
  lastReadingAt,
  reconnectingLabel,
  useLabelWithAge,
} from "@/data/last-reading";
import { updateFigures } from "@/data/last-update";
import { usePhoneSettings } from "@/data/phone-settings";
import { emptyCpuSparkline, loadingCpuSparkline } from "@/data/sparkline-model";
import { usePhoneTransport } from "@/data/transport-context";
import { PressableCard } from "@/ui/card";
import { Icon, type IconName } from "@/ui/icons";
import { useMotion } from "@/ui/motion";
import { Text } from "@/ui/text";
import { useThemeColors } from "@/ui/theme-colors";
import { HostDrag } from "./host-drag";
import { LARGE_TYPE_SCALE, RowContext, rowReadings } from "./row-context";
import type { RowCharts } from "./row-model";

const PLATFORMS: Record<OsKind, { label: string; icon: IconName }> = {
  mac_os: { label: "macOS", icon: "apple.logo" },
  linux: { label: "Linux", icon: "server.rack" },
  unknown: { label: "Unknown OS", icon: "ellipsis" },
};

function useRowOpacity(stale: boolean) {
  const { fast } = useMotion();
  const opacity = stale ? 0.5 : 1;
  return useAnimatedStyle(() => ({
    opacity: fast ? withTiming(opacity, { duration: fast }) : opacity,
  }));
}

function useRow(host: HostRecord, needsPairing: boolean) {
  const status = useHostStatus(host.id);
  const remote = status.isError ? null : (status.data?.status ?? null);
  const connected =
    !needsPairing && (host.is_local || remote?.state === "connected");
  const charts = useHostSparkline(host.id, !needsPairing);
  const loading =
    !needsPairing && (status.isPending || remote?.state === "connecting");
  const figures = useRowFigures(host, connected, loading, charts);
  const errors = [
    !needsPairing && !host.is_local && status.isError
      ? failureReason(status.error, "Pull down to reload.")
      : null,
    readError(figures.vitalsError, "Vitals", connected),
    readError(charts.error, "History", connected),
    readError(charts.summaryError, "Live summaries", connected),
  ].filter((error) => error !== null);
  const connection = rowConnection(
    host.is_local,
    remote,
    needsPairing,
    figures.stale,
    figures.holding,
    connected && charts.paused,
    status.isPending,
    connected && charts.idle,
    lastReadingAt(charts.lastFrameTs, remote)
  );
  return {
    ...figures,
    connection,
    errors,
    announceReadings: connected || figures.holding || figures.snapshot !== null,
  };
}

// A history query may not run again until a manual refresh. Keep its last
// plot briefly, then fall back to the available summaries even if still live.
function useGraceExpired(waiting: boolean, graceMs: number) {
  const [expired, setExpired] = useState(false);
  useEffect(() => {
    if (!waiting) {
      setExpired(false);
      return;
    }
    const timer = setTimeout(() => setExpired(true), graceMs);
    return () => clearTimeout(timer);
  }, [waiting, graceMs]);
  return waiting && expired;
}

function useHeldPlot(
  charts: RowCharts,
  connected: boolean,
  previous: RowCharts["cpu"] | undefined
) {
  const failed = charts.monitoring && charts.error != null;
  const expired = useGraceExpired(failed, charts.graceMs);
  const waiting =
    !connected || charts.pending || charts.cpu.loading || (failed && !expired);
  return previous &&
    !previous.loading &&
    !previous.gaps?.some((band) => band.pending) &&
    waiting
    ? previous
    : charts.cpu;
}

function useHeldReadings(
  host: HostRecord,
  connected: boolean,
  windowMs: number,
  charts: RowCharts
) {
  const vitals = useHostVitals(host.id, connected);
  useClearOfflineHostReadings(host.id, connected);
  const transport = usePhoneTransport();
  const stale = charts.stale;
  // The queries still stop and clear on disconnect. Keep only the visible
  // presentation across that reset and the first reads of a new session.
  const saved = useRef<{
    host: string;
    transport: typeof transport;
    windowMs: number;
    cpu: typeof charts.cpu;
    vitals: typeof vitals.data;
  } | null>(null);
  const previous =
    charts.monitoring &&
    !stale &&
    saved.current?.host === host.id &&
    saved.current.transport === transport
      ? saved.current
      : null;
  const emptyExpired = useGraceExpired(
    charts.monitoring && vitals.empty,
    charts.graceMs
  );
  const data = connected
    ? vitals.exhausted || emptyExpired
      ? undefined
      : (vitals.data ?? previous?.vitals)
    : previous?.vitals;
  const sameWindow = previous?.windowMs === windowMs;
  const plot = useHeldPlot(
    charts,
    connected,
    sameWindow ? previous.cpu : undefined
  );
  useLayoutEffect(() => {
    if (!charts.monitoring || stale) saved.current = null;
    else if (connected && (data || charts.latest || !plot.loading))
      saved.current = {
        host: host.id,
        transport,
        windowMs,
        cpu: plot,
        vitals: data,
      };
  }, [
    charts.monitoring,
    charts.latest,
    connected,
    data,
    host.id,
    plot,
    stale,
    transport,
    windowMs,
  ]);
  return {
    holding: previous !== null && !connected,
    awaitingReadings:
      charts.awaitingFrame || (!!data && !vitals.data && !charts.latest),
    data,
    plot,
    vitalsError: data ? null : vitals.error,
    sameWindow,
  };
}

function useRowFigures(
  host: HostRecord,
  connected: boolean,
  loading: boolean,
  charts: RowCharts
) {
  const windowMs = usePhoneSettings((s) => s.chartWindowMs);
  const units = useDisplayUnits();
  const { holding, awaitingReadings, data, plot, vitalsError, sameWindow } =
    useHeldReadings(host, connected, windowMs, charts);
  const stale = charts.stale;
  const snapshot =
    stale && charts.retained
      ? updateFigures(charts.retained, host.info.mem_total_bytes)
      : null;
  const current =
    (connected || holding) && !stale && !charts.paused && !charts.idle;
  const readings = rowReadings(data ?? null, charts.latest, current, units);
  const cpu =
    stale || (!connected && !holding && !loading)
      ? emptyCpuSparkline(windowMs)
      : connected || (holding && sameWindow)
        ? plot
        : loadingCpuSparkline(windowMs);
  return {
    stale,
    holding: holding || (connected && !stale && awaitingReadings),
    readings: snapshot ? { ...readings, ...snapshot } : readings,
    snapshot,
    vitalsError,
    cpu,
    ticks: charts.cpuTicks,
  };
}

function rowLabel(
  host: HostRecord,
  {
    connection,
    readings,
    errors,
    cpu,
    announceReadings,
    stale,
    snapshot,
  }: ReturnType<typeof useRow>
) {
  const measurements = !announceReadings
    ? []
    : [
        snapshot?.label ?? readings.warning,
        `CPU ${readings.cpu}`,
        `Memory ${readings.memory}`,
        ...(stale ? [] : readings.vitals).map(
          ({ label, value, secondary }) =>
            [label, value, secondary].filter(Boolean).join(" ") +
            (label === "Disk" && readings.diskWarning && readings.pressure === 2
              ? ", Low disk space"
              : "")
        ),
        cpu.loading || stale ? null : cpu.ariaLabel,
      ];
  return [
    host.display_name,
    PLATFORMS[host.info.os].label,
    connection.label,
    ...measurements,
    ...errors,
  ]
    .filter(Boolean)
    .join(", ");
}

/**
 * Compact host card with a single VoiceOver stop for the whole row.
 * @throws {Error} If no phone transport has been chosen.
 */
export function HostRow({
  host,
  needsPairing,
  onOpen,
}: {
  host: HostRecord;
  needsPairing: boolean;
  onOpen: () => void;
}) {
  const row = useRow(host, needsPairing);
  const opacity = useRowOpacity(row.stale);
  // Let native text size the first complete skeleton. Keep that slot until
  // rotation or Dynamic Type changes the available space. At large type the
  // status can wrap, so the slot is only the least the row takes.
  const { width, fontScale } = useWindowDimensions();
  const [slot, setSlot] = useState<{
    width: number;
    fontScale: number;
    height: number;
  }>();
  const measured = slot?.width === width && slot.fontScale === fontScale;

  const drag = useContext(HostDrag);
  return (
    <PressableCard
      {...drag}
      accessible
      accessibilityLabel={rowLabel(host, row)}
      onLayout={({ nativeEvent }) => {
        if (!measured && nativeEvent.layout.height > 0)
          setSlot({ width, fontScale, height: nativeEvent.layout.height });
      }}
      style={
        measured
          ? {
              [fontScale >= LARGE_TYPE_SCALE ? "minHeight" : "height"]:
                slot.height,
            }
          : undefined
      }
      onPress={onOpen}
      className="gap-2"
    >
      <HostRowHeader
        name={host.display_name}
        icon={PLATFORMS[host.info.os].icon}
        connection={row.connection}
        detail={
          row.snapshot?.label ??
          row.errors[0] ??
          row.readings.warning ??
          PLATFORMS[host.info.os].label
        }
        warning={
          !row.snapshot &&
          (row.errors.length > 0 || row.readings.warning !== null)
        }
        critical={
          !row.snapshot &&
          (row.errors.length > 0 || row.readings.pressure === 2)
        }
      />
      <Animated.View testID="host-readings" style={opacity}>
        <RowContext readings={row.readings} cpu={row.cpu} ticks={row.ticks} />
      </Animated.View>
    </PressableCard>
  );
}

/** `lastReadingMs` is set while a reconnecting host's last reading ages on screen. */
type Connection = { label: string; tone: Tone; lastReadingMs?: number | null };

function rowConnection(
  local: boolean,
  remote: PhoneRemoteHostStatus | null,
  needsPairing: boolean,
  stale: boolean,
  holding: boolean,
  paused: boolean,
  pendingRemote: boolean,
  idle: boolean,
  lastReadingMs: number | null
): Connection {
  if (needsPairing) return { label: "Needs pairing", tone: "warning" };
  if (paused) return { label: "Paused", tone: "muted" };
  if (idle) return { label: "Display asleep", tone: "muted" };
  const summary = hostStatusSummary(remote, { nowMs: Date.now() });
  const reconnecting: Connection = {
    label: reconnectingLabel(remote, lastReadingMs),
    tone: "muted",
    lastReadingMs,
  };
  if ((holding && remote) || (stale && (local || (remote && !summary.kind))))
    return reconnecting;
  if (local) return { label: "Live", tone: "live" };
  if (pendingRemote) return { label: "Loading status…", tone: "muted" };
  const retrying =
    !stale &&
    remote?.state === "connecting" &&
    remote.attempt > 0 &&
    !remote.waiting_for_network;
  const dialing =
    remote?.state === "connecting" && remote.dialing && !summary.kind;
  return retrying || dialing ? reconnecting : summary;
}

function readError(error: unknown, what: string, visible: boolean) {
  return !visible || error === null
    ? null
    : `${what} unavailable. ${failureReason(error, "Pull down to reload.")}`;
}

function HostRowHeader({
  name,
  icon,
  connection,
  detail,
  warning,
  critical,
}: {
  name: string;
  icon: IconName;
  connection: Connection;
  detail: string;
  warning: boolean;
  critical: boolean;
}) {
  const colors = useThemeColors();
  const { fontScale } = useWindowDimensions();
  const stacked = fontScale >= LARGE_TYPE_SCALE;
  return (
    <View className="gap-1">
      <View
        className={
          stacked
            ? "gap-1"
            : "min-h-5 flex-row items-center justify-between gap-2"
        }
      >
        <View className="shrink flex-row items-center gap-2">
          <Icon
            name={icon}
            size={16 * fontScale}
            color={colors["muted-foreground"]}
          />
          <Text variant="cardTitle" className="shrink" numberOfLines={1}>
            {name}
          </Text>
        </View>
        <View
          className={
            stacked
              ? "flex-row items-center gap-1"
              : "max-w-[60%] shrink flex-row items-center gap-1"
          }
        >
          {warning && <StatusIcon kind={critical ? "critical" : "warning"} />}
          <Text
            variant="caption"
            className="shrink"
            numberOfLines={1}
            tone={critical ? "destructive" : warning ? "warning" : "muted"}
          >
            {detail}
          </Text>
        </View>
      </View>
      <Status {...connection} />
    </View>
  );
}

function Status({ label, tone, lastReadingMs = null }: Connection) {
  const { fontScale } = useWindowDimensions();
  const text = useLabelWithAge(label, lastReadingMs);
  return (
    <View className="min-h-5 flex-row items-center gap-1.5">
      {label === "Paused" && <Icon name="pause.fill" size={12} />}
      {tone === "live" && <View className="size-1.5 rounded-full bg-live" />}
      {tone === "warning" && <StatusIcon kind="warning" />}
      <Text
        variant="caption"
        numberOfLines={fontScale >= LARGE_TYPE_SCALE ? undefined : 1}
        tone={tone === "warning" ? "warning" : undefined}
        tabular
        className="shrink"
      >
        {text}
      </Text>
    </View>
  );
}
