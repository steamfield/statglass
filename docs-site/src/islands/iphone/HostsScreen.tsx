import { MeterTrack, StatusDot, StreamArea } from "@statglass/widgets";
import { HostIcon, Screen } from "./chrome";
import { MovableList } from "./MovableList";
import {
  type DemoHost,
  formatRate,
  type HostSeries,
  percentCeiling,
} from "./phone-data";
import styles from "./phone.module.css";

function HostCard({
  host,
  data,
  tEndMs,
  onOpen,
}: {
  host: DemoHost;
  data: HostSeries | undefined;
  tEndMs: number;
  onOpen: () => void;
}) {
  const cpu = data?.cpu ?? [];
  const now = cpu.at(-1) ?? 0;
  const memory = Math.round(data?.memory.at(-1) ?? 0);
  const max = percentCeiling(cpu);
  const low = host.id === "build";
  const facts = [
    ["Load", ((now / 100) * (host.cores.p + host.cores.e) * 0.3).toFixed(2)],
    ["Mem pressure", host.kind === "mac" ? "Normal" : "Some 0.2%"],
    [
      "Disk",
      low ? "4 GB free" : host.kind === "mac" ? "182 GB free" : "1.2 TB free",
    ],
    [
      "Network",
      `↓ ${formatRate(data?.down.at(-1) ?? 0)} ↑ ${formatRate(data?.up.at(-1) ?? 0)}`,
    ],
  ];
  const summary = data
    ? `${host.name}, live. ` +
      [
        low ? "Low disk space" : "",
        `CPU ${Math.round(now)}%, memory ${memory}%`,
        ...facts.map((f) => f.join(" ")),
      ]
        .filter(Boolean)
        .join(", ")
    : `${host.name}, Connection off`;
  return (
    <div
      className={`${styles.press} relative flex flex-col gap-2.5 rounded-card border border-border bg-card p-3`}
    >
      <div className="flex min-h-8 items-center gap-2 pr-11">
        <HostIcon kind={host.kind} />
        <button
          type="button"
          onClick={onOpen}
          aria-label={summary}
          className="flex-1 truncate text-left text-[15px] leading-[22px] font-semibold outline-none after:absolute after:inset-0 after:rounded-card focus-visible:after:ring-2 focus-visible:after:ring-ring"
        >
          {host.name}
        </button>
        <span className="flex items-center gap-1.5 text-[13px] text-muted-foreground">
          {data ? (
            <>
              <StatusDot state="live" />
              Live
            </>
          ) : (
            "Connection off"
          )}
        </span>
      </div>
      {data && (
        <div
          aria-hidden="true"
          className="flex flex-col gap-3 text-[13px] leading-4 text-muted-foreground"
        >
          {!low && <p>{host.kind === "mac" ? "macOS" : "Linux"}</p>}
          {low && (
            <p className="flex items-center gap-1 text-warning">
              <svg
                width="16"
                height="16"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
              >
                <path d="M8 1.5 15 14H1Z M8 6v4m0 1v1" />
              </svg>
              Low disk space
            </p>
          )}
          <div className="flex flex-col gap-1">
            <p className="flex items-center gap-2">
              <span className="size-2 rounded-xs bg-cpu" /> CPU
              <strong className="figures-display ml-auto text-[18px] leading-6 text-foreground">
                {Math.round(now)}%
              </strong>
            </p>
            <StreamArea
              series={[{ key: "cpu", values: cpu, step: 1 }]}
              tEndMs={tEndMs}
              intervalMs={1000}
              yMax={max}
              accent="cpu"
              height={70}
              ceilingLabel={`${max}%`}
              xTicks={["−15m", "−8m", "now"]}
            />
            <p className="mt-2 flex items-center justify-between">
              {" "}
              Memory
              <strong className="figures text-[15px] leading-5 text-foreground">
                {memory}%
              </strong>
            </p>
            <MeterTrack
              fraction={memory / 100}
              fill="var(--color-mem)"
              height="h-1.5"
            />
          </div>
          <dl className="grid grid-cols-[2fr_3fr] gap-2">
            {facts.map(([label, value]) => (
              <div key={label}>
                <dt className={low && label === "Disk" ? "text-warning" : ""}>
                  {label}
                </dt>
                <dd className="figures text-[14px] leading-5 text-foreground">
                  {value}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      )}
    </div>
  );
}

export function HostsScreen({
  hosts,
  series,
  tEndMs,
  onOpen,
  onOrder,
}: {
  hosts: readonly DemoHost[];
  series: Record<string, HostSeries>;
  tEndMs: number;
  onOpen: (id: string) => void;
  onOrder: (ids: string[]) => void;
}) {
  return (
    <Screen
      title="Hosts"
      left={<span className="text-[15px] text-secondary-foreground">Demo</span>}
    >
      <p className="mb-3 text-[15px] text-muted-foreground">
        Touch and hold a machine to move it.
      </p>
      <MovableList
        onOrder={onOrder}
        rows={hosts.map((host) => ({
          id: host.id,
          name: host.name,
          body: (
            <HostCard
              host={host}
              data={series[host.id]}
              tEndMs={tEndMs}
              onOpen={() => onOpen(host.id)}
            />
          ),
        }))}
      />
    </Screen>
  );
}
