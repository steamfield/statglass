/** The hosts list's connection status, readings and row action. */
import type { HostRecord, OsKind } from "@core/generated/types";
import {
  hostStatusSummary,
  type PhoneRemoteHostStatus,
  type Tone,
} from "@core/phone-connection";
import { failureReason } from "@core/remote-errors";
import { useContext } from "react";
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
import { updateFigures } from "@/data/last-update";
import { usePhoneSettings } from "@/data/phone-settings";
import { emptyCpuSparkline, loadingCpuSparkline } from "@/data/sparkline-model";
import { PressableCard } from "@/ui/card";
import { Icon, type IconName } from "@/ui/icons";
import { useMotion } from "@/ui/motion";
import { Text } from "@/ui/text";
import { useThemeColors } from "@/ui/theme-colors";
import { HostDrag } from "./host-drag";
import { RowContext, rowReadings } from "./row-context";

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
  const figures = useRowFigures(host, connected, charts);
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
    connected && charts.paused,
    status.isPending,
    connected && charts.idle
  );
  // While the first status read is out the blank readings keep the row's height.
  const pendingRemote = !needsPairing && !host.is_local && status.isPending;
  return {
    ...figures,
    connection,
    errors,
    collapsed: !connected && !pendingRemote && !figures.snapshot,
  };
}

function useRowFigures(
  host: HostRecord,
  connected: boolean,
  charts: ReturnType<typeof useHostSparkline>
) {
  const vitals = useHostVitals(host.id, connected);
  const units = useDisplayUnits();
  useClearOfflineHostReadings(host.id, connected);
  const windowMs = usePhoneSettings((s) => s.chartWindowMs);
  const stale = charts.stale && (connected || charts.retained !== null);
  const snapshot =
    stale && charts.retained
      ? updateFigures(charts.retained, host.info.mem_total_bytes)
      : null;
  const current = connected && !stale && !charts.paused && !charts.idle;
  const readings = rowReadings(
    vitals.isError ? null : (vitals.data ?? null),
    charts.latest,
    current,
    units
  );
  const cpu = stale
    ? emptyCpuSparkline(windowMs)
    : connected
      ? charts.cpu
      : loadingCpuSparkline(windowMs);
  return {
    stale,
    readings: snapshot ? { ...readings, ...snapshot } : readings,
    snapshot,
    vitalsError: vitals.error,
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
    collapsed,
    stale,
    snapshot,
  }: ReturnType<typeof useRow>
) {
  const measurements = collapsed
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

  const drag = useContext(HostDrag);
  return (
    <PressableCard
      {...drag}
      accessible
      accessibilityLabel={rowLabel(host, row)}
      onPress={onOpen}
      className="gap-2"
    >
      <HostRowHeader
        name={host.display_name}
        icon={PLATFORMS[host.info.os].icon}
        connection={row.connection}
        detail={
          row.collapsed
            ? null
            : (row.snapshot?.label ??
              row.readings.warning ??
              PLATFORMS[host.info.os].label)
        }
        warning={row.readings.warning !== null}
        critical={row.readings.pressure === 2}
      />
      {!row.collapsed && (
        <Animated.View testID="host-readings" style={opacity}>
          <RowContext readings={row.readings} cpu={row.cpu} ticks={row.ticks} />
        </Animated.View>
      )}
      {row.errors.map((error) => (
        <Text key={error} variant="caption" tone="destructive">
          {error}
        </Text>
      ))}
    </PressableCard>
  );
}

type Connection = { label: string; tone: Tone };

function rowConnection(
  local: boolean,
  remote: PhoneRemoteHostStatus | null,
  needsPairing: boolean,
  stale: boolean,
  paused: boolean,
  pendingRemote: boolean,
  idle: boolean
): Connection {
  if (needsPairing) return { label: "Needs pairing", tone: "warning" };
  if (paused) return { label: "Paused", tone: "muted" };
  if (idle) return { label: "Display asleep", tone: "muted" };
  if (stale) return { label: "Reconnecting", tone: "muted" };
  if (local) return { label: "Live", tone: "live" };
  if (pendingRemote) return { label: "Loading status…", tone: "muted" };
  return hostStatusSummary(remote, { nowMs: Date.now() });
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
  detail: string | null;
  warning: boolean;
  critical: boolean;
}) {
  const colors = useThemeColors();
  const { fontScale } = useWindowDimensions();
  return (
    <View className="gap-1">
      <View className="flex-row flex-wrap items-center justify-between gap-x-2 gap-y-1">
        <View className="max-w-full shrink flex-row items-center gap-2">
          <Icon
            name={icon}
            size={16 * fontScale}
            color={colors["muted-foreground"]}
          />
          <Text variant="cardTitle" className="shrink">
            {name}
          </Text>
        </View>
        <Status {...connection} />
      </View>
      {detail && (
        <View className="min-h-5 flex-row items-center gap-1">
          {warning && <StatusIcon kind={critical ? "critical" : "warning"} />}
          <Text
            variant="caption"
            className="shrink"
            tone={critical ? "destructive" : warning ? "warning" : "muted"}
          >
            {detail}
          </Text>
        </View>
      )}
    </View>
  );
}

function Status({ label, tone }: Connection) {
  return (
    <View className="max-w-full flex-row items-center gap-1.5">
      {label === "Paused" && <Icon name="pause.fill" size={12} />}
      {tone === "live" && <View className="size-1.5 rounded-full bg-live" />}
      {tone === "warning" && <StatusIcon kind="warning" />}
      <Text
        variant="caption"
        tone={tone === "warning" ? "warning" : undefined}
        className="shrink"
      >
        {label}
      </Text>
    </View>
  );
}
