import { matchText } from "@core/app-search";
import {
  DOCKER_MAX_RANGE_MS,
  type DockerContainer,
  type DockerEvent,
  type DockerHistoryPage,
  type DockerSettings,
  type DockerSnapshot,
} from "@core/generated/types";
import type { Transport } from "@core/transport";
import { comparison } from "./docker-comparison";
import { currentCoverage } from "./docker-coverage";
import {
  aggregateContainers,
  engine,
  mockContainer,
  mockDockerSnapshot,
  projectAggregates,
} from "./docker-fixtures";
import { maskUncovered, mockHistoryPoints } from "./docker-history";
import { MockDockerLogs } from "./docker-logs";
import {
  launchedSnapshot,
  launchingSnapshot,
  MOCK_LAUNCH_DELAY_MS,
  MOCK_RUNTIMES,
  retainedContainers,
  scenarioSnapshot,
} from "./docker-scenarios";
import { createMockDockerStorage } from "./docker-storage";
import type { ScenarioName } from "./fixtures";

export { mockCoverage } from "./docker-coverage";
export {
  MOCK_DOCKER_ENGINE,
  mockContainer,
  mockDockerSnapshot,
} from "./docker-fixtures";
export { mockHistoryPoints } from "./docker-history";

import { fail, invalid, ok, rangeError } from "./protocol";

/** Rust's check on a Docker history, events or comparison range. */
const badRange = (request: { from_ms: number; to_ms: number }) =>
  rangeError(request.from_ms, request.to_ms, DOCKER_MAX_RANGE_MS);
export function createMockDocker(
  scenarios: readonly ScenarioName[],
  now: () => number,
  onSettings?: (settings: DockerSettings) => void
) {
  return new MockDocker(scenarios, now, onSettings);
}
class MockDocker {
  private snapshot: DockerSnapshot;
  private retained: DockerContainer[];
  private count: number;
  private startedAt: number;
  private visible = true;
  private launchTimer: ReturnType<typeof setTimeout> | null = null;
  private listeners = new Set<(s: DockerSnapshot) => void>();
  private logs: MockDockerLogs;
  private storage: ReturnType<typeof createMockDockerStorage>;
  constructor(
    private readonly scenarios: readonly ScenarioName[],
    private readonly now: () => number,
    private readonly onSettings: ((s: DockerSettings) => void) | undefined
  ) {
    const fixture = scenarios.find((s) =>
      /^docker-(0|1|11|32|128|200)$/.test(s)
    );
    this.count = fixture ? Number(fixture.slice(7)) : 32;
    this.startedAt = now();
    const initial = mockDockerSnapshot(this.count, now());
    const hasHistory = scenarios.some((s) => s.startsWith("docker-"));
    this.retained = hasHistory ? retainedContainers(initial, now) : [];
    this.snapshot = scenarioSnapshot(
      initial,
      scenarios,
      hasHistory && !scenarios.includes("docker-retained"),
      now
    );
    this.logs = new MockDockerLogs(now, () => this.snapshot.generation);
    this.storage = this.createStorage();
  }
  private emit = () => {
    // Rust re-derives the current-state records on every publish.
    this.snapshot = {
      ...this.snapshot,
      now_ms: this.now(),
      current_coverage: currentCoverage(this.snapshot),
    };
    if (this.visible) for (const cb of this.listeners) cb(this.snapshot);
  };
  private stopContainer = (id: string) => {
    this.snapshot = {
      ...this.snapshot,
      containers: this.snapshot.containers.map((row) =>
        row.id === id
          ? {
              ...row,
              lifecycle: "exited",
              metrics: {
                ...row.metrics,
                cpu_pct: null,
                working_set_bytes: null,
              },
            }
          : row
      ),
    };
    this.snapshot.aggregate = aggregateContainers(
      this.snapshot.containers,
      this.now(),
      this.snapshot.interval_ms
    );
    this.snapshot.project_aggregates = projectAggregates(
      this.snapshot.containers,
      this.now(),
      this.snapshot.interval_ms
    );
    this.emit();
  };
  private removeContainer = (id: string) => {
    this.snapshot = {
      ...this.snapshot,
      containers: this.snapshot.containers.filter((row) => row.id !== id),
    };
    this.snapshot.aggregate = aggregateContainers(
      this.snapshot.containers,
      this.now(),
      this.snapshot.interval_ms
    );
    this.snapshot.project_aggregates = projectAggregates(
      this.snapshot.containers,
      this.now(),
      this.snapshot.interval_ms
    );
    this.emit();
  };
  private restartContainer = (id: string) => {
    this.snapshot = {
      ...this.snapshot,
      containers: this.snapshot.containers.map((row, index) =>
        row.id === id
          ? {
              ...row,
              lifecycle: "running",
              metrics: mockContainer(index, this.now()).metrics,
            }
          : row
      ),
    };
    this.snapshot.aggregate = aggregateContainers(
      this.snapshot.containers,
      this.now(),
      this.snapshot.interval_ms
    );
    this.snapshot.project_aggregates = projectAggregates(
      this.snapshot.containers,
      this.now(),
      this.snapshot.interval_ms
    );
    this.emit();
  };
  private createStorage() {
    return createMockDockerStorage(
      this.now,
      () => this.snapshot,
      this.stopContainer,
      this.removeContainer,
      this.restartContainer,
      this.scenarios.includes("docker-stop-failed")
    );
  }
  readonly dockerRetained: Transport["dockerRetained"] = async (request) => {
    const matches = this.retained.filter(
      (row) =>
        (!request.engine_id || row.engine_id === request.engine_id) &&
        matchText(request.search, row.name, row.image, row.project)
    );
    const limit = Math.min(100, Math.max(1, request.limit));
    return ok({
      engines: [...new Set(this.retained.map((row) => row.engine_id))].map(
        (id) => ({ id, runtime: id === engine.id ? "OrbStack" : "Colima" })
      ),
      containers: matches.slice(request.offset, request.offset + limit),
      total: matches.length,
      next_offset:
        request.offset + limit < matches.length ? request.offset + limit : null,
    });
  };
  readonly dockerDiscover: Transport["dockerDiscover"] = async () => {
    return ok([
      engine,
      {
        ...engine,
        id: "mock-colima",
        runtime: "Colima",
        context: "colima",
        socket: "/Users/mock/.colima/default/docker.sock",
        preferred: false,
        reachable: false,
        error: "Socket is not available",
      },
    ]);
  };
  readonly dockerSnapshot: Transport["dockerSnapshot"] = async () => {
    return ok(this.snapshot);
  };
  readonly dockerConfigure: Transport["dockerConfigure"] = async (
    settings: DockerSettings
  ) => {
    if (
      settings.enabled === this.snapshot.settings.enabled &&
      settings.selected_engine === this.snapshot.settings.selected_engine
    ) {
      this.snapshot = { ...this.snapshot, settings };
      this.onSettings?.(settings);
      this.emit();
      return ok(this.snapshot);
    }
    this.snapshot = {
      ...this.snapshot,
      settings,
      generation: this.snapshot.generation + 1,
      status: settings.enabled ? "connected" : "disabled",
      engine: settings.enabled ? engine : null,
      containers: settings.enabled
        ? mockDockerSnapshot(this.count, this.now()).containers
        : [],
    };
    for (const row of this.snapshot.containers) {
      const index = this.retained.findIndex(
        (previous) =>
          previous.id === row.id && previous.engine_id === row.engine_id
      );
      if (index === -1) this.retained.push(row);
      else this.retained[index] = row;
    }
    this.snapshot.aggregate = aggregateContainers(
      this.snapshot.containers,
      this.now(),
      this.snapshot.interval_ms
    );
    this.snapshot.project_aggregates = projectAggregates(
      this.snapshot.containers,
      this.now(),
      this.snapshot.interval_ms
    );
    this.onSettings?.(settings);
    this.emit();
    return ok(this.snapshot);
  };
  readonly dockerSubscribe: Transport["dockerSubscribe"] = async (cb) => {
    this.listeners.add(cb);
    if (this.visible) cb(this.snapshot);
    return {
      info: ok(1),
      unsubscribe: () => {
        this.listeners.delete(cb);
      },
    };
  };
  readonly dockerDetail: Transport["dockerDetail"] = async (
    engineId,
    containerId
  ) => {
    const row = this.snapshot.containers.find(
      (c) => c.id === containerId && c.engine_id === engineId
    );
    if (row) {
      this.snapshot = { ...this.snapshot, now_ms: this.now() };
      this.emit();
      return ok(row);
    }
    const saved = this.retained.find(
      (row) => row.engine_id === engineId && row.id === containerId
    );
    if (saved) return ok(saved);
    return fail({
      kind: "docker_not_found",
      message: "No retained container metadata",
    });
  };
  readonly dockerHistory: Transport["dockerHistory"] = async (request) => {
    const refused = badRange(request);
    if (refused) return invalid(refused);
    const metadata = this.retained.filter(
      (row) =>
        row.engine_id === request.engine_id &&
        (!request.container_id || row.id === request.container_id)
    );
    // Rust answers with the engine's live coverage and masks points by it.
    const coverage = this.snapshot.coverage.filter(
      (g) =>
        g.start_ms < request.to_ms && (g.end_ms ?? Infinity) > request.from_ms
    );
    const page: DockerHistoryPage = {
      generation: this.snapshot.generation,
      coverage,
      coverage_total: coverage.length,
      metadata,
      persistence: this.snapshot.persistence,
      points: metadata[0]
        ? maskUncovered(
            mockHistoryPoints(request, metadata[0]),
            coverage,
            request.container_id,
            request.to_ms
          )
        : [],
    };
    return ok(page);
  };
  readonly dockerEvents: Transport["dockerEvents"] = async (request) => {
    const refused = badRange(request);
    if (refused) return invalid(refused);
    const events: DockerEvent[] = ["start", "oom", "die", "restart"].map(
      (action, i) => ({
        id: `docker-event-${i}`,
        engine_id: request.engine_id,
        container_id: request.container_id ?? "container-0",
        time_ms: request.to_ms - (4 - i) * 30_000,
        time_ns: `${request.to_ms - (4 - i) * 30_000}000000`,
        action,
        attributes: {},
        name: "worker",
        exit_code: action === "die" ? "137" : null,
      })
    );
    return ok({
      events: events.filter((e) => e.time_ms >= request.from_ms),
      next_id: null,
      coverage: [],
    });
  };
  readonly dockerResume: Transport["dockerResume"] = async () => {
    this.storage.resume();
    this.snapshot = { ...this.snapshot, status: "connected", message: null };
    this.emit();
    return ok(this.snapshot);
  };
  /** Opens an installed runtime: a fast-retry window, then the engine answers. */
  readonly dockerLaunchRuntime: Transport["dockerLaunchRuntime"] = async (
    kind
  ) => {
    const installed = this.snapshot.availability?.runtimes.some(
      (runtime) => runtime.kind === kind && runtime.launchable
    );
    if (!installed)
      return fail({
        kind: "docker",
        message: `${MOCK_RUNTIMES[kind].name} isn’t installed on this Mac.`,
      });
    this.snapshot = launchingSnapshot(this.snapshot, this.now());
    this.emit();
    if (this.launchTimer) clearTimeout(this.launchTimer);
    this.launchTimer = setTimeout(() => {
      this.launchTimer = null;
      const { containers } = mockDockerSnapshot(this.count, this.now());
      this.snapshot = launchedSnapshot(this.snapshot, containers, this.now());
      this.emit();
    }, MOCK_LAUNCH_DELAY_MS);
    return ok(this.snapshot);
  };
  readonly dockerLogs: Transport["dockerLogs"] = (...args) =>
    this.logs.subscribe(...args);
  readonly dockerComparison: Transport["dockerComparison"] = async (request) =>
    comparison(
      request,
      this.retained,
      this.snapshot,
      this.scenarios,
      this.now,
      this.startedAt
    );
  get methods() {
    return {
      dockerRetained: this.dockerRetained,
      dockerDiscover: this.dockerDiscover,
      dockerSnapshot: this.dockerSnapshot,
      dockerConfigure: this.dockerConfigure,
      dockerSubscribe: this.dockerSubscribe,
      dockerDetail: this.dockerDetail,
      dockerHistory: this.dockerHistory,
      dockerComparison: this.dockerComparison,
      dockerEvents: this.dockerEvents,
      dockerLogs: this.dockerLogs,
      dockerResume: this.dockerResume,
      dockerLaunchRuntime: this.dockerLaunchRuntime,
      ...this.storage.methods,
    };
  }
  resetHistory() {
    this.retained = [];
    this.snapshot = {
      ...this.snapshot,
      generation: this.snapshot.generation + 1,
      containers: [],
      coverage: [],
      aggregate: aggregateContainers([], this.now()),
      project_aggregates: [],
    };
    this.emit();
  }
  setVisible(value: boolean) {
    this.visible = value;
    if (this.visible) this.emit();
    else {
      this.logs.clear();
    }
  }
  private tickCpu(row: DockerContainer, index: number): number | null {
    if (row.metrics.cpu_pct === null) return null;
    if (
      this.scenarios.includes("docker-rerank") &&
      this.now() - this.startedAt >= 15_000 &&
      row.id === "container-4"
    )
      return 450;
    const base =
      this.count === 11
        ? ([160, 70, 4, 3, 3][index] ?? 0)
        : index === 0
          ? 140
          : 65 / (index + 1);
    return base + Math.sin(this.now() / 1000 + index);
  }
  tick() {
    if (
      this.snapshot.settings.enabled &&
      this.snapshot.status === "connected"
    ) {
      const containers = this.snapshot.containers.map((row, index) => ({
        ...row,
        observed_ms: this.now(),
        metrics: {
          ...row.metrics,
          cpu_pct: this.tickCpu(row, index),
        },
      }));
      this.snapshot = {
        ...this.snapshot,
        containers,
        aggregate: aggregateContainers(
          containers,
          this.now(),
          this.snapshot.interval_ms
        ),
        project_aggregates: projectAggregates(
          containers,
          this.now(),
          this.snapshot.interval_ms
        ),
        observed_ms: this.now(),
        now_ms: this.now(),
      };
      this.emit();
    }
  }
  dispose() {
    if (this.launchTimer) clearTimeout(this.launchTimer);
    this.storage.dispose();
    this.listeners.clear();
    this.logs.clear();
  }
}
