/** The hosts list's connection status, readings and row action. */
import type { HostRecord, OsKind } from "@core/generated/types";
import {
  hostStatusSummary,
  type PhoneRemoteHostStatus,
  type Tone,
} from "@core/phone-connection";
import { failureReason } from "@core/remote-errors";
import { useWindowDimensions, View } from "react-native";
import Animated, {
  useAnimatedStyle,
  withTiming,
} from "react-native-reanimated";
import { StatusWarning } from "@/connection/status-warning";
import { useDisplayUnits } from "@/data/display-units";
import { useHostSparkline } from "@/data/host-sparkline";
import {
  useClearOfflineHostReadings,
  useHostStatus,
  useHostVitals,
} from "@/data/hosts";
import { PressableCard } from "@/ui/card";
import { Icon, type IconName } from "@/ui/icons";
import { useMotion } from "@/ui/motion";
import { Text } from "@/ui/text";
import { useThemeColors } from "@/ui/theme-colors";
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
  const vitals = useHostVitals(host.id, connected);
  const units = useDisplayUnits();
  useClearOfflineHostReadings(host.id, connected);
  const stale = connected && charts.stale;
  const connection = rowConnection(
    host.is_local,
    remote,
    needsPairing,
    stale,
    connected && charts.paused,
    status.isPending
  );
  const readings = rowReadings(
    vitals.data ?? null,
    charts.latest,
    host.info.mem_total_bytes > 0,
    connected,
    units
  );
  const errors = [
    !needsPairing && !host.is_local && status.isError
      ? failureReason(status.error, "Pull down to reload.")
      : null,
    readError(vitals.error, "Vitals", connected),
    readError(charts.error, "History", connected),
    readError(charts.summaryError, "Live summaries", connected),
  ].filter((error) => error !== null);
  const cpu = connected ? charts.cpu : null;
  // As the Mac card swaps its metrics for the reconnect panel whenever a remote
  // isn't live, a row that can't be read collapses to its status line. While the
  // first status read is out the blank readings stay, so the row doesn't jump.
  const pendingRemote = !needsPairing && !host.is_local && status.isPending;
  const collapsed = !connected && !pendingRemote;
  return {
    connection,
    stale,
    readings,
    errors,
    cpu,
    ticks: charts.cpuTicks,
    collapsed,
  };
}

function rowLabel(
  host: HostRecord,
  { connection, readings, errors, cpu, collapsed }: ReturnType<typeof useRow>
) {
  const measurements = collapsed
    ? []
    : [
        readings.diskWarning,
        `CPU ${readings.cpu}`,
        `Memory ${readings.memory}`,
        ...readings.vitals.map(({ label, value, secondary }) =>
          [label, value, secondary].filter(Boolean).join(" ")
        ),
        cpu?.loading ? null : cpu?.ariaLabel,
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

  // The wrapper animates the stale fade while the card handles pressed opacity.
  return (
    <Animated.View style={opacity}>
      <PressableCard
        accessible
        accessibilityLabel={rowLabel(host, row)}
        onPress={onOpen}
        className="gap-2"
      >
        <HostRowHeader
          name={host.display_name}
          icon={PLATFORMS[host.info.os].icon}
          connection={row.connection}
          diskWarning={row.readings.diskWarning}
        />
        {!row.collapsed && (
          <RowContext readings={row.readings} cpu={row.cpu} ticks={row.ticks} />
        )}
        {row.errors.map((error) => (
          <Text key={error} variant="caption" tone="destructive">
            {error}
          </Text>
        ))}
      </PressableCard>
    </Animated.View>
  );
}

type Connection = { label: string; tone: Tone };

function rowConnection(
  local: boolean,
  remote: PhoneRemoteHostStatus | null,
  needsPairing: boolean,
  stale: boolean,
  paused: boolean,
  pendingRemote: boolean
): Connection {
  if (needsPairing) return { label: "Needs pairing", tone: "warning" };
  if (paused) return { label: "Paused", tone: "muted" };
  if (stale) return { label: "Stale", tone: "muted" };
  if (local) return { label: "Live", tone: "live" };
  if (pendingRemote) return { label: "Loading status…", tone: "muted" };
  // The Mac's Hosts card words for automatic connections being off.
  if (remote?.state === "disabled")
    return { label: "Connection off", tone: "muted" };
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
  diskWarning,
}: {
  name: string;
  icon: IconName;
  connection: Connection;
  diskWarning: string | null;
}) {
  const colors = useThemeColors();
  const { fontScale } = useWindowDimensions();
  return (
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
      {diskWarning && <Status tone="warning" label={diskWarning} />}
    </View>
  );
}

function Status({ label, tone }: Connection) {
  return (
    <View className="max-w-full flex-row items-center gap-1.5">
      {tone === "live" && <View className="size-1.5 rounded-full bg-live" />}
      {tone === "warning" && <StatusWarning />}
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
