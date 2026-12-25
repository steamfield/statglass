import { type LiveMsg, RING_SPAN_MS } from "@core/generated/types";
import { MINUTE_MS } from "../time-grid";
import type { LiveOptions, LiveSubscription } from "../transport";
import type { MockChannels } from "./channels";
import type { MockCommands } from "./commands";
import type {
  HistoryRow,
  LiveSub,
  MockTransport,
  MockTransportOptions,
} from "./contracts";
import type { createMockDocker } from "./docker";
import { MOCK_HOST_ID } from "./fixtures";
import type { MockPower } from "./power";
import type { MockProcesses } from "./processes";
import {
  effectiveMinPeriodMs,
  framePeriodMs,
  ok,
  pickFor,
  project,
  RECENT_MS,
} from "./protocol";
import type { MockRemotes } from "./remote";
import { staysFailing } from "./remote-network-scenarios";
import type { MockRing } from "./ring";
import { holdMs } from "./series";
export class MockStream {
  private ticks = 0;
  private nextStream = 1;
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastTimerMs: number | null = null;
  private resumeTimer: ReturnType<typeof setTimeout> | null = null;
  /** Subscriptions waiting out `latencyMs`: each timer and what ends its wait. */
  private readonly waiting = new Map<
    ReturnType<typeof setTimeout>,
    (disposed: boolean) => void
  >();
  constructor(
    private readonly options: MockTransportOptions,
    private readonly ring: MockRing,
    private readonly power: MockPower,
    private readonly channels: MockChannels,
    private readonly processes: MockProcesses,
    private readonly remote: MockRemotes,
    private readonly commands: MockCommands,
    private readonly docker: ReturnType<typeof createMockDocker>
  ) {}
  readonly tick = () => {
    this.docker.tick();
    if (this.power.status.paused || this.ring.flags.stale) return;
    this.ticks++;
    this.ring.landRefill();
    if (this.ring.flags.clockStep && this.ticks === 11)
      this.stepClock(-300_000);
    if (this.ring.flags.hiddenResume && this.ticks === 11) {
      this.setWindowVisible(false);
      this.fastForward(30 * MINUTE_MS);
      // Shown in a later task, so anything the hidden window was sent
      // renders before it is shown, as it would sit in a real webview.
      this.resumeTimer = setTimeout(() => {
        this.resumeTimer = null;
        this.setWindowVisible(true);
        // The perf gate measures long tasks from here: building the messages
        // above is Rust's work, applying them is the webview's.
        performance.mark("statglass:resume");
      }, 50);
    }
    const interval = this.power.status.interval_ms;
    const ts = this.rowMs(interval);
    // A clock that stands still (a test's) replaces the last row, with the
    // series moving on a tick.
    const standing = ts === this.lastRowMs();
    // Adaptive collectors idle unless a window is taking frames.
    this.ring.gen.trayOnly = !this.power.receiving();
    this.ring.gen.intervalMs = interval;
    const { values, held, cadences } = this.ring.gen.next(
      false,
      standing ? undefined : ts
    );
    this.ring.withBursts(ts, values);
    this.ring.withBursts(ts, held);
    this.ring.pushRow(ts, values, cadences, this.power.status.interval_ms);
    const holds = (this.ring.rows[this.ring.rows.length - 1] as HistoryRow)
      .holds;
    if (!this.power.receiving()) return;
    for (const sub of [...this.channels.live.values()]) {
      this.channels.catchUpStep(sub);
      this.channels.sendLayout(sub);
      const period = effectiveMinPeriodMs(
        sub.minPeriodMs,
        this.power.status.performance
      );
      const due =
        period === null ||
        sub.lastFrameMs === null ||
        ts - sub.lastFrameMs >= period - this.power.status.interval_ms / 2;
      if (!due) continue;
      sub.lastFrameMs = ts;
      sub.lastSentMs = ts;
      sub.sentTimeline = this.ring.timeline;
      // A thinned channel's frames are a frame period apart: no hold is
      // shorter than that period's, as Rust sends it.
      const floor = holdMs(
        framePeriodMs(
          this.power.status.interval_ms,
          effectiveMinPeriodMs(sub.minPeriodMs, this.power.status.performance)
        )
      );
      const frameHolds = project(holds, sub.pick).map((h) =>
        Math.max(h, floor)
      );
      const joined = frameHolds.join(",");
      if (sub.holdsSent !== joined) {
        sub.holdsSent = joined;
        this.channels.deliver(sub, {
          kind: "holds",
          layout_no: this.ring.layoutNo,
          holds_ms: frameHolds,
        });
      }
      this.channels.deliver(sub, {
        kind: "frame",
        ts_ms: ts,
        layout_no: this.ring.layoutNo,
        timeline: this.ring.timeline,
        values: project(values, sub.pick),
        held: project(held, sub.pick),
      });
      this.channels.sendEarlier(sub);
    }
    this.processes.sendProcesses(ts);
  };
  /**
   * The time of the row a tick takes now, on the ring's grid. Only a clock
   * step moves the ring back; within one timeline a row never goes before
   * the last.
   */
  private rowMs(interval: number): number {
    const ts = this.ring.onGrid(
      this.ring.now() + this.ring.clockOffset,
      interval
    );
    const last = this.lastRowMs();
    return last !== null && ts < last ? last + interval : ts;
  }

  /** The last row's time when it is on the current timeline, else null. */
  private lastRowMs(): number | null {
    const last = this.ring.rows[this.ring.rows.length - 1];
    return last?.timeline === this.ring.timeline ? last.ts : null;
  }

  readonly ensureTimer = () => {
    if (!this.options.autoTick || this.timer !== null) return;
    this.lastTimerMs = null;
    this.timer = setInterval(this.onTimer, this.power.status.interval_ms);
  };
  /**
   * A browser throttles a background tab's timers to one a minute, but the
   * engine this stands in for never stops sampling. A late timer fills the
   * rows it missed and sends them as a hidden window's catch-up would be, so
   * the charts come back whole instead of with a hole for the time away.
   */
  private readonly onTimer = () => {
    const now = this.ring.now();
    const interval = this.power.status.interval_ms;
    const late =
      this.lastTimerMs !== null && now - this.lastTimerMs >= 2 * interval;
    this.lastTimerMs = now;
    if (late && !this.power.status.paused && !this.ring.flags.stale) {
      this.fillRows(now + this.ring.clockOffset - interval);
      if (this.power.receiving()) this.channels.resume();
    }
    this.tick();
  };
  /**
   * Rows the engine took with no window taking frames, one interval apart
   * and ending on the ring's grid at `untilMs`, so the tick that follows
   * keeps their spacing.
   */
  private readonly fillRows = (untilMs: number) => {
    const interval = this.power.status.interval_ms;
    const until = this.ring.onGrid(untilMs, interval);
    const last = this.ring.rows[this.ring.rows.length - 1]?.ts ?? until;
    this.ring.gen.trayOnly = true;
    this.ring.gen.intervalMs = interval;
    const lowest = Math.max(last + 1, until - RING_SPAN_MS);
    const from = until - Math.floor((until - lowest) / interval) * interval;
    for (let ts = from; ts <= until; ts += interval) {
      const row = this.ring.gen.next(false, ts);
      this.ring.pushRow(
        ts,
        this.ring.withBursts(ts, row.values),
        row.cadences,
        interval
      );
    }
    this.ring.gen.trayOnly = !this.power.receiving();
  };
  readonly retime = () => {
    if (this.timer === null) return;
    clearInterval(this.timer);
    this.timer = null;
    this.ensureTimer();
  };
  readonly subscribeLive: MockTransport["subscribeLive"] = async (
    host,
    onMsg,
    opts = {}
  ) => {
    if ((this.options.latencyMs ?? 0) > 0 && (await this.disposedInLatency()))
      return this.emptySubscription(host);
    const remote = this.remote.remotes.get(host);
    if (remote) {
      this.commands.record(
        "subscribe_live",
        host,
        opts.backfillMs ?? MINUTE_MS,
        opts.series ?? null
      );
      if (
        (this.options.scenarios?.includes("host-unreachable") &&
          remote.record.config.id === "remote-unreachable") ||
        (this.options.scenarios &&
          staysFailing(this.options.scenarios, remote.record.config.id)) ||
        (this.options.scenarios?.includes("host-offline-history") &&
          remote.record.config.id === "remote-offline-history")
      ) {
        // The real remote publishes its default status before its first
        // successful handshake. There are no samples or cadence yet.
        onMsg({
          kind: "status",
          interval_ms: 0,
          frame_period_ms: 0,
          paused: false,
          display_idle: false,
          on_battery: false,
          performance: "off",
          power_source: "unknown",
          primary_iface: null,
        });
        return this.emptySubscription(host);
      }
      return remote.peer.subscribeLive(MOCK_HOST_ID, onMsg, opts);
    }
    return this.subscribeLocal(host, onMsg, opts);
  };
  /** Waits out `latencyMs`; true when the transport was disposed meanwhile. */
  private readonly disposedInLatency = () =>
    new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => {
        this.waiting.delete(timer);
        resolve(false);
      }, this.options.latencyMs);
      this.waiting.set(timer, resolve);
    });
  /** A subscription that has no history and will send nothing. */
  private readonly emptySubscription = (host: string): LiveSubscription => ({
    info: ok({
      host,
      stream: this.nextStream++,
      recent_ms: RECENT_MS,
      backfill_start_ms: null,
      backfill_rows: 0,
      earlier_start_ms: null,
      earlier_rows: 0,
    }),
    unsubscribe: () => {},
  });
  private readonly subscribeLocal = (
    host: string,
    onMsg: (msg: LiveMsg) => void,
    opts: LiveOptions
  ): LiveSubscription => {
    const backfillMs = Math.min(opts.backfillMs ?? MINUTE_MS, RING_SPAN_MS);
    this.commands.record(
      "subscribe_live",
      host,
      backfillMs,
      opts.series ?? null
    );
    const bad = this.commands.unknownHost(host);
    if (bad) return { info: bad, unsubscribe: () => {} };
    const pick = pickFor(this.ring.gen.keys, opts.series);
    const sub: LiveSub = {
      onMsg,
      stream: this.nextStream++,
      pick,
      series: project(this.ring.gen.keys, pick),
      layoutNo: null,
      minPeriodMs: opts.minPeriodMs ?? null,
      lastFrameMs: null,
      backfillMs,
      lastSentMs: null,
      sentTimeline: null,
      earlier: [],
      earlierStarted: false,
      timer: null,
      queue: [],
      queueTimer: null,
      holdsSent: null,
      statusSent: null,
    };
    this.channels.live.set(onMsg, sub);
    // A new subscription from the window ends interest tagged with another.
    this.processes.currentStream = sub.stream;
    onMsg({ kind: "caps", capabilities: this.ring.caps });
    // Rust's registry only catches up visible windows (live/registry.rs).
    const h = this.power.windowVisible ? this.channels.fresh(sub) : null;
    this.ring.watch();
    this.ensureTimer();
    const first = h?.recent[0];
    return {
      info: ok({
        host,
        stream: sub.stream,
        recent_ms: RECENT_MS,
        backfill_start_ms: first?.kind === "backfill" ? first.start_ms : null,
        backfill_rows: h?.recentRows ?? 0,
        earlier_start_ms: h?.earlierStart ?? null,
        earlier_rows: h?.earlierRows ?? 0,
      }),
      unsubscribe: () => {
        if (sub.timer !== null) clearTimeout(sub.timer);
        if (sub.queueTimer !== null) clearTimeout(sub.queueTimer);
        this.channels.live.delete(onMsg);
      },
    };
  };
  readonly stepClock: MockTransport["stepClock"] = (deltaMs) => {
    this.ring.clockOffset += deltaMs;
    this.ring.layoutNo++;
    this.ring.timeline++;
    for (const sub of this.channels.live.values()) {
      sub.earlier = [];
      if (sub.timer !== null) clearTimeout(sub.timer);
      sub.timer = null;
      sub.lastFrameMs = null;
      sub.holdsSent = null;
    }
    this.processes.lastBatchMs = null;
  };
  readonly setWindowVisible: MockTransport["setWindowVisible"] = (visible) => {
    if (this.power.windowVisible === visible) return;
    this.power.windowVisible = visible;
    this.docker.setVisible(this.power.receiving());
    // Rust's order (D-094): the tick changes before the stream resumes and
    // after it stops, so the window never gets the background's status.
    this.power.updatePower();
    if (visible) this.channels.resume();
    else this.channels.flushEarlier();
  };
  readonly setLowPowerMode: MockTransport["setLowPowerMode"] = (on) => {
    this.power.lowPowerMode = on;
    this.power.updatePower();
  };
  readonly setDisplayIdle: MockTransport["setDisplayIdle"] = (idle) => {
    if (this.power.status.display_idle === idle) return;
    const was = this.power.receiving();
    this.power.status = { ...this.power.status, display_idle: idle };
    this.docker.setVisible(this.power.receiving());
    this.channels.pushStatus();
    if (!was && this.power.receiving()) this.channels.resume();
  };
  readonly fastForward: MockTransport["fastForward"] = (ms) => {
    // Time passes with the window hidden: only the tray is open.
    this.ring.clockOffset += ms;
    this.fillRows(this.ring.now() + this.ring.clockOffset);
  };
  readonly setPaused: MockTransport["setPaused"] = async (paused) => {
    this.commands.record("set_paused", paused);
    if (this.power.status.paused === paused) return;
    this.power.status = { ...this.power.status, paused };
    this.channels.pushStatus();
  };
  dispose() {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
    if (this.resumeTimer !== null) clearTimeout(this.resumeTimer);
    this.resumeTimer = null;
    for (const [timer, resolve] of this.waiting) {
      clearTimeout(timer);
      resolve(true);
    }
    this.waiting.clear();
    this.channels.dispose();
  }

  get methods() {
    return {
      subscribeLive: this.subscribeLive,
      stepClock: this.stepClock,
      setWindowVisible: this.setWindowVisible,
      setLowPowerMode: this.setLowPowerMode,
      setDisplayIdle: this.setDisplayIdle,
      fastForward: this.fastForward,
      setPaused: this.setPaused,
      tick: this.tick,
    };
  }
}
