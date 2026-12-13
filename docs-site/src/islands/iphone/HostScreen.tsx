import {
  type Accent,
  Card,
  InlineBar,
  MeterTrack,
  MirrorBars,
  StackBar,
  StatusDot,
  StreamArea,
} from "@statglass/widgets";
import { type ReactNode, useId, useState } from "react";
import { MovableList } from "./MovableList";
import { Chevron, Screen } from "./chrome";
import {
  type DemoHost,
  formatRate,
  type HostSeries,
  percentCeiling,
  rateCeiling,
  rateBuckets,
  RATE_BUCKET_SECONDS,
} from "./phone-data";
import styles from "./phone.module.css";

const LABEL = "text-[13px] leading-4 font-normal text-muted-foreground";

interface ModuleProps {
  accent: Accent;
  title: string;
  value: string;
  unit?: string;
  open: boolean;
  onToggle: () => void;
  /** Opens the module's page; the whole card is then the button. */
  onOpen?: () => void;
  children: ReactNode;
}

/**
 * The phone's module card: accent swatch, title and headline value, with a
 * chevron that folds the body away. The desktop popover's card puts its
 * toggle on the left; the phone's sits by the value, under the thumb.
 */
function ModuleCard({
  accent,
  title,
  value,
  unit,
  open,
  onToggle,
  onOpen,
  children,
}: ModuleProps) {
  const id = useId();
  return (
    <Card
      accent={accent}
      variant="chart"
      labelledBy={id}
      className={`${onOpen ? styles.press : ""} relative flex flex-col gap-2.5 p-3`}
    >
      <div className="flex min-h-8 items-center gap-1 pr-11">
        <span
          className="size-2.5 rounded-mark"
          style={{ background: `var(--color-${accent})` }}
          aria-hidden="true"
        />
        {onOpen ? (
          <button
            id={id}
            type="button"
            onClick={onOpen}
            className="flex-1 text-left text-[15px] leading-5 font-semibold outline-none after:absolute after:inset-0 after:rounded-card focus-visible:after:ring-2 focus-visible:after:ring-ring"
          >
            {title}
          </button>
        ) : (
          <h4 id={id} className="flex-1 text-[15px] leading-5 font-semibold">
            {title}
          </h4>
        )}
        <span className="figures-display text-right text-[16px] leading-[22px]">
          {value}
          {unit && (
            <span className="text-[13px] text-muted-foreground">{unit}</span>
          )}
        </span>
        <button
          type="button"
          aria-expanded={open}
          aria-label={`${open ? "Collapse" : "Expand"} ${title}`}
          onClick={onToggle}
          className="relative z-10 -my-3 flex size-14 items-center justify-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Chevron open={open} />
        </button>
      </div>
      {open && children}
    </Card>
  );
}

function CpuCard({
  data,
  tEndMs,
  ...card
}: Pick<ModuleProps, "open" | "onToggle" | "onOpen"> & {
  data: HostSeries;
  tEndMs: number;
}) {
  const cpu = data.cpu;
  const now = cpu.at(-1) ?? 0;
  const yMax = percentCeiling(cpu);
  return (
    <ModuleCard
      accent="cpu"
      title="CPU"
      value={`${Math.round(now)}%`}
      {...card}
    >
      <StreamArea
        series={[{ key: "cpu", values: cpu, step: 1 }]}
        tEndMs={tEndMs}
        intervalMs={1000}
        yMax={yMax}
        accent="cpu"
        height={64}
        ceilingLabel={`${yMax}%`}
        xTicks={["−15m", "−8m", "now"]}
        ariaLabel={`CPU, last 15 minutes, now ${Math.round(now)}%`}
      />
      <div className="flex flex-col gap-1.5">
        <InlineBar
          label="User"
          value={`${(now * 0.7).toFixed(1)}%`}
          fraction={(now * 0.7) / 100}
          layout="row"
        />
        <InlineBar
          label="System"
          value={`${(now * 0.3).toFixed(1)}%`}
          fraction={(now * 0.3) / 100}
          rampStep={2}
          layout="row"
        />
      </div>
    </ModuleCard>
  );
}

function MemoryCard({
  host,
  data,
  ...card
}: Pick<ModuleProps, "open" | "onToggle"> & {
  host: DemoHost;
  data: HostSeries;
}) {
  const used = ((data.memory.at(-1) ?? 0) / 100) * host.memoryGb;
  const gb = (v: number) => `${v.toFixed(1)} GB`;
  const parts = [
    { key: "wired", label: "Wired", share: 0.24, step: 1 },
    { key: "app", label: "App", share: 0.62, step: 2 },
    { key: "compressed", label: "Compressed", share: 0.14, step: 3 },
  ] as const;
  const pressure = host.kind === "mac" ? 24 : 0.2;
  return (
    <ModuleCard
      accent="mem"
      title="Memory"
      value={used.toFixed(1)}
      unit={` / ${host.memoryGb} GB`}
      {...card}
    >
      <div className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between">
          <span className={LABEL}>
            {host.kind === "mac" ? "Pressure · normal" : "Memory stall"}
          </span>
          <span className="figures text-[13px]">{pressure}%</span>
        </div>
        <MeterTrack
          fraction={pressure / 100}
          fill="var(--color-mem)"
          height="h-1.5"
        />
      </div>
      <StackBar
        segments={[
          ...parts.map((p) => ({
            key: p.key,
            label: p.label,
            value: gb(used * p.share),
            fraction: (used * p.share) / host.memoryGb,
            step: p.step,
          })),
          {
            key: "free",
            label: "Free",
            value: gb(host.memoryGb - used),
            fraction: (host.memoryGb - used) / host.memoryGb,
            step: "track" as const,
          },
        ]}
        showLegend
        legendColumns={1}
      />
    </ModuleCard>
  );
}

function GpuCard({
  data,
  tEndMs,
  ...card
}: Pick<ModuleProps, "open" | "onToggle"> & {
  data: HostSeries;
  tEndMs: number;
}) {
  const gpu = data.gpu;
  const now = gpu.at(-1) ?? 0;
  const stats = [
    ["Freq", `${(0.4 + now / 70).toFixed(1)} GHz`],
    ["Power", `${(0.3 + now / 12).toFixed(1)} W`],
    ["Render", `${Math.round(now * 0.9)}%`],
  ];
  return (
    <ModuleCard
      accent="gpu"
      title="GPU"
      value={`${Math.round(now)}%`}
      {...card}
    >
      <StreamArea
        series={[{ key: "gpu", values: gpu, step: 1 }]}
        tEndMs={tEndMs}
        intervalMs={1000}
        yMax={100}
        accent="gpu"
        height={44}
        ceilingLabel="100%"
        xTicks={["−15m", "−8m", "now"]}
        ariaLabel={`GPU, last 15 minutes, now ${Math.round(now)}%`}
      />
      <dl className="grid grid-cols-3 gap-2">
        {stats.map(([label, value]) => (
          <div key={label}>
            <dt className={LABEL}>{label}</dt>
            <dd className="figures text-[15px]">{value}</dd>
          </div>
        ))}
      </dl>
    </ModuleCard>
  );
}

function NetworkCard({
  data,
  tEndMs,
  ...card
}: Pick<ModuleProps, "open" | "onToggle"> & {
  data: HostSeries;
  tEndMs: number;
}) {
  const up = rateBuckets(data.up);
  const down = rateBuckets(data.down);
  return (
    <ModuleCard
      accent="net"
      title="Network"
      value={`↓ ${formatRate(data.down.at(-1) ?? 0)}`}
      {...card}
    >
      <p className={LABEL}>All interfaces</p>
      <MirrorBars
        up={up}
        down={down}
        upMax={rateCeiling(up)}
        downMax={rateCeiling(down)}
        intervalMs={RATE_BUCKET_SECONDS * 1000}
        tEndMs={tEndMs}
        accent="net"
        upHeight={22}
        downHeight={34}
        ariaLabel="Network, last 15 minutes: upload above, download below"
      />
      <div className={`${LABEL} flex justify-between`}>
        <span>↑ Upload {formatRate(data.up.at(-1) ?? 0)}</span>
        <span>↓ Download {formatRate(data.down.at(-1) ?? 0)}</span>
      </div>
    </ModuleCard>
  );
}

export const MODULES = ["CPU", "Memory", "GPU", "Power & battery", "Network"];

export function HostScreen({
  host,
  hosts,
  data,
  tEndMs,
  onOpenCpu,
  back,
  onSwitch,
  modules,
  onOrder,
  closed,
  onToggle,
}: {
  host: DemoHost;
  hosts: readonly DemoHost[];
  data: HostSeries | undefined;
  tEndMs: number;
  onOpenCpu: () => void;
  back: ReactNode;
  onSwitch: (id: string) => void;
  modules: string[];
  onOrder: (order: string[]) => void;
  closed: string[];
  onToggle: (name: string) => void;
}) {
  const index = hosts.indexOf(host);
  const [switched, setSwitched] = useState(false);
  const select = (id: string) => {
    if (id === host.id) return;
    setSwitched(true);
    onSwitch(id);
  };
  const picker = (
    <label className="relative flex min-h-14 items-center gap-2 rounded-full px-3 text-[15px] focus-within:ring-2 focus-within:ring-ring">
      {index + 1} of {hosts.length}
      <Chevron open={false} />
      <select
        aria-label="Switch machine"
        value={host.id}
        onChange={(e) => select(e.target.value)}
        className="absolute inset-0 w-full cursor-pointer opacity-0"
      >
        {hosts.map((h) => (
          <option key={h.id} value={h.id}>
            {h.name}
          </option>
        ))}
      </select>
    </label>
  );
  const card = (name: string) => ({
    open: !closed.includes(name),
    onToggle: () => onToggle(name),
  });
  const cards: Record<string, ReactNode> = {};
  if (data) {
    cards.CPU = (
      <CpuCard
        data={data}
        tEndMs={tEndMs}
        onOpen={onOpenCpu}
        {...card("CPU")}
      />
    );
    cards.Memory = <MemoryCard host={host} data={data} {...card("Memory")} />;
    if (host.gpu)
      cards.GPU = <GpuCard data={data} tEndMs={tEndMs} {...card("GPU")} />;
    if (host.kind === "mac") {
      const power =
        4 + (data.cpu.at(-1) ?? 0) * 0.2 + (data.gpu.at(-1) ?? 0) * 0.08;
      cards["Power & battery"] = (
        <ModuleCard
          accent="power"
          title="Power & battery"
          value={`${power.toFixed(1)} W`}
          unit=" · 87%"
          {...card("Power & battery")}
        >
          <InlineBar label="Battery" value="87%" fraction={0.87} layout="row" />
        </ModuleCard>
      );
    }
    cards.Network = (
      <NetworkCard data={data} tEndMs={tEndMs} {...card("Network")} />
    );
  }
  return (
    <Screen
      title={host.name}
      left={back}
      right={picker}
      scrollKey={host.id}
      onPage={(step) => {
        const next = hosts[index + step];
        if (next) select(next.id);
      }}
    >
      {data ? (
        <>
          <p className="mb-3 flex items-center gap-1.5 text-[14px] text-secondary-foreground">
            <StatusDot state="live" /> Live · 1s
            <span className="ml-auto text-muted-foreground">
              {switched ? "Hold a card to move it" : "Swipe to switch machines"}
            </span>
          </p>
          <MovableList
            key={host.id}
            rows={modules
              .filter((name) => cards[name])
              .map((name) => ({ id: name, name, body: cards[name] }))}
            onOrder={(ids) => {
              let i = 0;
              onOrder(
                modules.map((name) => (cards[name] ? (ids[i++] ?? name) : name))
              );
            }}
            modules
          />
        </>
      ) : (
        <p className="text-secondary-foreground">Connection off</p>
      )}
    </Screen>
  );
}
