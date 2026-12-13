import { Card, HeatMatrix, Legend, StreamArea } from "@statglass/widgets";
import { type ReactNode, useState, useRef, useEffect } from "react";
import { Screen } from "./chrome";
import {
  CORE_BUCKETS,
  type DemoHost,
  type HostSeries,
  LIVE_LENGTH,
} from "./phone-data";

const RANGES = [
  {
    key: "15m",
    label: "15m",
    xTicks: ["−15m", "−12m", "−9m", "−6m", "−3m", "now"],
  },
  { key: "1h", label: "1h", xTicks: ["−60m", "−45m", "−30m", "−15m", "now"] },
] as const;
export type RangeKey = (typeof RANGES)[number]["key"];

const LABEL = "text-[13px] leading-4 font-normal text-muted-foreground";

/**
 * UIKit's segmented control: a thumb that slides to the chosen segment.
 * Exposed as a pair of toggle buttons, so it works with Tab and Space.
 */
function Segmented({
  value,
  onChange,
}: {
  value: RangeKey;
  onChange: (next: RangeKey) => void;
}) {
  const index = RANGES.findIndex((r) => r.key === value);
  return (
    <div
      role="group"
      aria-label="Chart range"
      className="relative grid grid-cols-2 rounded-[10px] bg-white/[0.07] p-0.5"
    >
      <span
        aria-hidden="true"
        className="absolute inset-y-0.5 left-0.5 w-[calc(50%-2px)] rounded-[8px] bg-white/[0.14] shadow-[0_1px_3px_rgb(0_0_0/0.3)] transition-transform duration-(--motion-fast) ease-(--ease-out)"
        style={{ transform: `translateX(${index * 100}%)` }}
      />
      {RANGES.map((range) => (
        <button
          key={range.key}
          type="button"
          aria-pressed={range.key === value}
          onClick={() => onChange(range.key)}
          className={`relative h-14 text-[13px] ${range.key === value ? "font-semibold text-foreground" : "font-normal text-secondary-foreground"}`}
        >
          {range.label}
        </button>
      ))}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className={LABEL}>{label}</dt>
      <dd className="figures text-[15px] leading-5">{value}</dd>
    </div>
  );
}

const mean = (v: readonly number[]) =>
  v.reduce((a, b) => a + b, 0) / Math.max(1, v.length);

/** The CPU module page: a range switch, the total, its chart and every core. */
export function CpuScreen({
  range,
  setRange,
  host,
  data,
  back,
}: {
  range: RangeKey;
  setRange: (range: RangeKey) => void;
  host: DemoHost;
  data: HostSeries;
  back: ReactNode;
}) {
  const [selection, select] = useState<{
    values: number[];
    end: number;
    index: number;
    pinned: boolean;
  }>();
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const clearTimer = () => clearTimeout(timer.current);
  useEffect(() => clearTimer, []);
  const start = useRef<number | null>(null);
  const live = range === "15m" ? data.cpu.slice(-LIVE_LENGTH) : data.cpuHour;
  const step = range === "15m" ? 1 : 10;
  const end = Math.floor(data.ticks / step) * step;
  const values = selection?.values ?? live;
  const index = selection?.index ?? values.length - 1;
  const at = (selection?.end ?? end) - (values.length - 1 - index) * step;
  const time = new Date((9 * 3600 + 41 * 60 + at) * 1000)
    .toISOString()
    .slice(11, 19);
  const readout = `${selection?.pinned ? "Pinned " : ""}${time} · ${values[index]?.toFixed(1)}% · ${step}s`;
  const inspect = (position: number, pinned = false) =>
    select((old) => ({
      values: old?.values ?? live,
      end: old?.end ?? end,
      index: Math.max(0, Math.min(values.length - 1, position)),
      pinned: pinned || !!old?.pinned,
    }));
  const clear = () => {
    clearTimer();
    start.current = null;
    select(undefined);
  };
  const release = () => {
    clearTimer();
    start.current = null;
    select((old) => (old?.pinned ? old : undefined));
  };
  const now = data.cpu.at(-1) ?? 0;
  const cores = host.cores;
  const coreSummary =
    cores.e > 0 ? `${cores.p}P + ${cores.e}E` : `${cores.p} cores`;
  const load = (now / 100) * (cores.p + cores.e) * 0.3;
  const rows = data.coreHour.map((buckets, i) => {
    const efficiency = i >= cores.p;
    const label = efficiency ? `E${i - cores.p}` : cores.e ? `P${i}` : `${i}`;
    return {
      id: label,
      label,
      group: efficiency ? "e" : "p",
      now: data.cores[i] ?? null,
      buckets,
    };
  });
  const spec = RANGES.find((r) => r.key === range) ?? RANGES[0];
  return (
    <Screen
      title="CPU"
      subtitle={`${host.chip} · ${coreSummary}`}
      largeTitle={false}
      left={back}
    >
      <div className="flex flex-col gap-4 pt-2">
        <Segmented
          value={range}
          onChange={(key) => {
            clear();
            setRange(key);
          }}
        />
        <div>
          <p className={LABEL}>Total · Live</p>
          <p className="figures-display text-[34px] leading-[40px]">
            {Math.round(now)}%
          </p>
        </div>
        <dl className="grid grid-cols-4 gap-x-3 gap-y-2">
          <Stat label="User" value={`${(now * 0.7).toFixed(1)}%`} />
          <Stat label="System" value={`${(now * 0.3).toFixed(1)}%`} />
          <Stat label="Idle" value={`${(100 - now).toFixed(1)}%`} />
          <Stat label="Load avg" value={load.toFixed(2)} />
        </dl>
        <dl className="flex gap-8">
          <Stat
            label={`Avg · ${range}`}
            value={`${mean(values).toFixed(1)}%`}
          />
          <Stat
            label={`Peak · ${range}`}
            value={`${Math.round(Math.max(...values))}%`}
          />
        </dl>
        <Card
          accent="cpu"
          variant="chart"
          ariaLabel="CPU total"
          className="flex flex-col gap-2 p-3"
        >
          <Legend items={[{ label: "Total", step: 1 }]} />
          <div className="relative">
            <StreamArea
              series={[{ key: "total", values, step: 1 }]}
              tEndMs={(selection?.end ?? end) * 1000}
              intervalMs={range === "15m" ? 1000 : 10_000}
              yMax={100}
              accent="cpu"
              height={150}
              gridlines={[50]}
              yTicks={[
                { value: 100, label: "100%" },
                { value: 50, label: "50%" },
                { value: 0, label: "0%" },
              ]}
              xTicks={spec.xTicks}
              ariaLabel={`CPU total, last ${range === "15m" ? "15 minutes" : "hour"}`}
            />
            <div
              role="slider"
              tabIndex={0}
              aria-label="Inspect CPU"
              aria-valuemin={0}
              aria-valuemax={values.length - 1}
              aria-valuenow={index}
              aria-valuetext={readout}
              className="absolute top-0 right-0 left-8 h-[150px] cursor-crosshair touch-pan-y outline-none focus-visible:ring-2 focus-visible:ring-ring"
              onContextMenu={(e) => e.preventDefault()}
              onPointerDown={(e) => {
                if (e.button !== 0 || !e.isPrimary) return;
                const rect = e.currentTarget.getBoundingClientRect();
                const i = Math.round(
                  ((e.clientX - rect.left) / rect.width) * (values.length - 1)
                );
                e.currentTarget.setPointerCapture?.(e.pointerId);
                start.current = e.clientX;
                inspect(i);
                timer.current = setTimeout(() => inspect(i, true), 400);
              }}
              onPointerMove={(e) => {
                if (start.current === null) return;
                if (Math.abs(start.current - e.clientX) > 6) clearTimer();
                const rect = e.currentTarget.getBoundingClientRect();
                inspect(
                  Math.round(
                    ((e.clientX - rect.left) / rect.width) * (values.length - 1)
                  )
                );
              }}
              onPointerCancel={release}
              onPointerUp={release}
              onLostPointerCapture={release}
              onBlur={release}
              onKeyDown={(e) => {
                switch (e.key) {
                  case "ArrowLeft":
                  case "ArrowDown":
                    inspect(index - 1);
                    break;
                  case "ArrowRight":
                  case "ArrowUp":
                    inspect(index + 1);
                    break;
                  case "Home":
                    inspect(0);
                    break;
                  case "End":
                    inspect(values.length - 1);
                    break;
                  case "Enter":
                  case " ":
                    if (selection?.pinned) clear();
                    else inspect(index, true);
                    break;
                  case "Escape":
                    clear();
                    break;
                  default:
                    return;
                }
                e.preventDefault();
              }}
            >
              {selection && (
                <span
                  aria-hidden="true"
                  className="absolute inset-y-0 w-px bg-foreground"
                  style={{ left: `${(index / (values.length - 1)) * 100}%` }}
                />
              )}
            </div>
          </div>
          <div className="figures flex min-h-14 items-center justify-between text-[14px]">
            {selection ? readout : "Drag to inspect · Hold to pin"}
            {selection?.pinned && (
              <button
                type="button"
                className="min-h-14 px-2 text-link"
                onClick={clear}
              >
                Clear pin
              </button>
            )}
          </div>
        </Card>
        <Card
          accent="cpu"
          variant="chart"
          origin="tr"
          ariaLabel="Per-core load, last hour"
          className="flex flex-col gap-2 p-3"
        >
          <p className="text-[15px] leading-5 font-semibold">
            Per-core load, last hour
          </p>
          <HeatMatrix
            rows={rows}
            scale={{ min: 0, max: 100 }}
            formatNow={(v) => `${Math.round(v)}%`}
            labelWidth={28}
            bucketMs={3_600_000 / CORE_BUCKETS}
            windowMs={3_600_000}
            accent="cpu"
            ariaLabel="Per-core load over the last hour"
          />
        </Card>
      </div>
    </Screen>
  );
}
