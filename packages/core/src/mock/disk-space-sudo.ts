/**
 * What a sudo scan (D-170) changes in the mock: what root finds on a volume,
 * and how its report is kept beside the one the login account's scan made.
 */
import { type SpaceScanStatus, SUDO_REPORT_IDS } from "@core/generated/types";
import type { Scan } from "./disk-space";
import type { MockVolume } from "./disk-space-volumes";

/** The volume as a sudo scan finds it: root reads every folder. */
export const readAsRoot = (volume: MockVolume): MockVolume => ({
  ...volume,
  denied: [],
  unreadable: { count: 0, paths: [] },
  visibility: { account: "root", denied: 0, hidden: [], sudo: "used" },
});

const IDLE: SpaceScanStatus = {
  phase: "idle",
  report_id: null,
  volume: null,
  elapsed_ms: 0,
  items: 0,
  measured_bytes: 0,
  used_bytes: 0,
  current: null,
  error: null,
};

/** Makes the scan that gets this report id. */
type MakeScan = (id: number) => Scan;

/**
 * One scanning process, as Rust's `SpaceService` is: a scan at a time, the
 * last finished report, and how the last scan ended when it left none. A scan
 * only moves on when something asks, so every reader settles it first.
 */
class ScanService {
  private running: Scan | null;
  private finished: Scan | null = null;
  private ended: Scan | null = null;

  constructor(
    private readonly now: () => number,
    private newestId: number,
    seeded: Scan | null = null
  ) {
    this.running = seeded;
  }

  start(make: MakeScan): SpaceScanStatus {
    this.newestId += 1;
    this.running = make(this.newestId);
    this.ended = null;
    return this.running.status(this.now());
  }

  isScanning(): boolean {
    this.settle();
    return this.running !== null;
  }

  cancel() {
    this.settle();
    this.running?.end("cancelled", this.now());
    this.settle();
  }

  /** Forgets every scan; ids keep counting, so none is given out twice. */
  clear() {
    this.running = null;
    this.finished = null;
    this.ended = null;
  }

  /** The last finished scan. */
  report(): Scan | null {
    this.settle();
    return this.finished;
  }

  /** The running or finished scan a report id names. */
  find(id: number): Scan | null {
    this.settle();
    return [this.running, this.finished].find((s) => s?.id === id) ?? null;
  }

  /** The id of the newest scan, 0 before the first. */
  lastId(): number {
    return this.newestId;
  }

  /** `null` when there is no scan to tell of. */
  status(): SpaceScanStatus | null {
    this.settle();
    if (!this.running && this.ended)
      return {
        ...IDLE,
        phase: this.ended.phase,
        volume: this.ended.plan.volume.mount,
        error: this.ended.error,
      };
    return (this.running ?? this.finished)?.status(this.now()) ?? null;
  }

  private settle() {
    this.running?.settle(this.now());
    if (!this.running || this.running.phase === "scanning") return;
    if (this.running.phase === "done") {
      this.running.compare(this.finished);
      this.finished = this.running;
    } else this.ended = this.running;
    this.running = null;
  }
}

/**
 * A host's scans, as Rust's remote source sees them: the account's own, and
 * the sudo ones shown first until an ordinary scan or the session's end drops
 * them. The two never share a report id, so an id finds its own scan.
 */
export class HostScans {
  /** The login account's scans. This Mac has no others. */
  readonly own: ScanService;
  private readonly sudo: ScanService;

  constructor(now: () => number, seeded: Scan | null) {
    this.own = new ScanService(now, seeded?.id ?? 0, seeded);
    this.sudo = new ScanService(now, SUDO_REPORT_IDS - 1);
  }

  /** Drops the sudo report. An ordinary start does, even one then refused. */
  endSudo() {
    this.sudo.clear();
  }

  start(make: MakeScan): SpaceScanStatus {
    return this.own.start(make);
  }

  startSudo(make: MakeScan): SpaceScanStatus {
    return this.sudo.start(make);
  }

  isScanning(): boolean {
    return this.own.isScanning() || this.sudo.isScanning();
  }

  cancel() {
    this.own.cancel();
    this.sudo.cancel();
  }

  clear() {
    this.own.clear();
    this.sudo.clear();
  }

  status(): SpaceScanStatus {
    return this.sudo.status() ?? this.own.status() ?? IDLE;
  }

  report(): Scan | null {
    return this.sudo.report() ?? this.own.report();
  }

  find(id: number): Scan | null {
    return this.sudo.find(id) ?? this.own.find(id);
  }
}
