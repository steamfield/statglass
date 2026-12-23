import {
  ALERT_LIMITS,
  type AlertRule,
  type Event,
  type SettingsPatch,
  type SettingsSnapshot,
} from "@core/generated/types";
import { MOCK_HOST_ID, type ScenarioName } from "@core/mock/fixtures";
import { createMockTransport, type MockTransport } from "@core/mock-transport";
import { HOUR_MS, MINUTE_MS } from "@core/time-grid";
import type { CommandResult } from "@core/transport";
import { act, screen, waitFor, within } from "@testing-library/react";
import {
  captureLiveStore,
  expectIdleAcrossTicks,
  tickingTransport,
} from "@tests/live-frames";
import { renderWithProviders } from "@tests/test-utils";
import { Profiler } from "react";
import { vi } from "vitest";
import { customRule, seedRulesPanel } from "./alert-test-fixtures";
import { RulesPanel } from "./rules-panel";

/** The `alerts` scenario's seeded memory pressure alert fires this rule. */
const PRESSURE_ID = "c0ffee00-0000-4000-8000-0000000000a1";
const CPU_ID = "c0ffee00-0000-4000-8000-0000000000c1";
const BATTERY_ID = "c0ffee00-0000-4000-8000-0000000000d1";

/** Named apart from its sentence, "Memory pressure above 80% for 2 min". */
const PRESSURE = customRule("mem.pressure", PRESSURE_ID, {
  name: "Pressure watch",
});
/** Named by its own sentence. */
const CPU = customRule("cpu.total", CPU_ID, {
  name: "CPU usage above 90% for 5 min",
});
const BATTERY = customRule("battery.charge", BATTERY_ID, {
  name: "Low battery",
});

async function savedAlerts(transport: MockTransport) {
  return (await transport.getSettings()).settings.alerts;
}

function rulesRegion() {
  return screen.getByRole("region", { name: "Rules" });
}

async function alertEvent(
  transport: MockTransport,
  ruleId: string
): Promise<Event> {
  const answer = await transport.queryEvents(
    MOCK_HOST_ID,
    0,
    Number.MAX_SAFE_INTEGER
  );
  if (answer.status === "error") throw new Error(JSON.stringify(answer.error));
  const event = answer.data.find(
    (e) => e.detail.kind === "alert" && e.detail.rule_id === ruleId
  );
  if (!event) throw new Error(`no seeded alert for rule ${ruleId}`);
  return event;
}

describe("Rules panel", () => {
  it("lists the built-in rules first and writes their switches", async () => {
    const transport = await seedRulesPanel([PRESSURE]);
    const { user } = renderWithProviders(<RulesPanel onEdit={vi.fn()} />, {
      transport,
    });
    await screen.findByRole("switch", { name: "Pressure watch" });
    const region = within(rulesRegion());
    expect(region.getAllByRole("switch")).toEqual(
      [
        "A process above 200% CPU for 5 minutes",
        "Thermal state Serious or worse",
        "Pressure watch",
      ].map((name) => region.getByRole("switch", { name }))
    );
    expect(
      screen.queryByRole("button", { name: /^Edit (A process|Thermal)/ })
    ).toBeNull();

    await user.click(
      screen.getByRole("switch", {
        name: "A process above 200% CPU for 5 minutes",
      })
    );
    await waitFor(async () =>
      expect((await savedAlerts(transport))?.hot_process).toBe(true)
    );
    await user.click(
      screen.getByRole("switch", { name: "Thermal state Serious or worse" })
    );
    await waitFor(async () =>
      expect((await savedAlerts(transport))?.thermal_serious).toBe(true)
    );
    expect(
      transport.calls
        .filter((call) => call.command === "update_settings")
        .slice(1)
        .map((call) => call.args[0])
    ).toEqual([
      { alerts: { hot_process: true } },
      { alerts: { thermal_serious: true } },
    ]);
  });

  it("labels a custom rule by its name, adding the sentence only when they differ", async () => {
    const transport = await seedRulesPanel([PRESSURE, CPU]);
    renderWithProviders(<RulesPanel onEdit={vi.fn()} />, { transport });
    const region = await screen.findByRole("region", { name: "Rules" });
    await within(region).findByText("Pressure watch");
    expect(
      await within(region).findByText(/Memory pressure above 80% for 2 min/)
    ).toBeInTheDocument();
    await within(region).findByText(/Last fired 1 h ago/);
    // Named by its sentence: the sentence shows once, as the label.
    expect(
      within(region).getAllByText(/CPU usage above 90% for 5 min/)
    ).toHaveLength(1);
    expect(within(region).getAllByText(/Never fired/)).toHaveLength(2);
  });

  it("opens the Timeline on a window around the rule's last alert", async () => {
    const transport = await seedRulesPanel([PRESSURE]);
    const fired = await alertEvent(transport, PRESSURE_ID);
    const { user, router } = renderWithProviders(
      <RulesPanel onEdit={vi.fn()} />,
      { transport, route: "/dashboard/alerts" }
    );
    await user.click(await screen.findByText(/Last fired 1 h ago/));
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/dashboard/timeline")
    );
    const window = (await transport.getSettings()).settings.general
      .chart_window;
    if (!window || typeof window === "string" || !("absolute" in window)) {
      throw new Error("expected an absolute chart window");
    }
    expect(window.absolute.from_ms).toBeLessThanOrEqual(fired.ts_ms);
    expect(window.absolute.to_ms).toBeGreaterThanOrEqual(fired.ts_ms);
  });

  it("says a rule on a metric this Mac lacks is not measured, keeping its switch", async () => {
    const transport = await seedRulesPanel([PRESSURE, BATTERY], ["no-battery"]);
    renderWithProviders(<RulesPanel onEdit={vi.fn()} />, { transport });
    await waitFor(() => {
      expect(screen.getAllByText(/Not measured on this Mac/)).toHaveLength(1);
      expect(screen.getAllByText(/Never fired/)).toHaveLength(2);
    });
    expect(screen.getByRole("switch", { name: "Low battery" })).toBeChecked();
  });

  it("switches one custom rule by writing the whole list", async () => {
    const transport = await seedRulesPanel([PRESSURE, CPU]);
    const { user } = renderWithProviders(<RulesPanel onEdit={vi.fn()} />, {
      transport,
    });
    await user.click(
      await screen.findByRole("switch", {
        name: "CPU usage above 90% for 5 min",
      })
    );
    await waitFor(async () =>
      expect((await savedAlerts(transport))?.rules).toEqual([
        PRESSURE,
        { ...CPU, enabled: false },
      ])
    );
    expect(
      transport.calls
        .filter((call) => call.command === "update_settings")
        .slice(1)
        .map((call) => call.args[0])
    ).toEqual([{ alerts: { rules: [PRESSURE, { ...CPU, enabled: false }] } }]);
  });

  it("hands the rule to the editor from its Edit button", async () => {
    const transport = await seedRulesPanel([PRESSURE, CPU]);
    const onEdit = vi.fn<(rule: AlertRule) => void>();
    const { user } = renderWithProviders(<RulesPanel onEdit={onEdit} />, {
      transport,
    });
    await user.click(
      await screen.findByRole("button", { name: "Edit Pressure watch" })
    );
    expect(onEdit.mock.calls).toEqual([[PRESSURE]]);
  });

  it("does not re-render on a live tick", async () => {
    const transport = await seedRulesPanel(
      [PRESSURE, CPU],
      ["alerts"],
      tickingTransport({ scenarios: ["alerts"] })
    );
    let renders = 0;
    const live = captureLiveStore();
    renderWithProviders(
      <>
        <live.Capture />
        <Profiler
          id="rules"
          onRender={() => {
            renders += 1;
          }}
        >
          <RulesPanel onEdit={vi.fn()} />
        </Profiler>
      </>,
      { transport }
    );
    await screen.findByText(/Last fired 1 h ago/);
    await screen.findAllByText(/Never fired/);
    // Drain subscription, settings and query startup before counting.
    await act(async () => {});
    await expectIdleAcrossTicks(transport, live, () => renders);
  });
});

const BUSY_MAC = customRule("cpu.total", CPU_ID, { name: "Busy Mac" });

/** The sub line whose whole text (link included) matches `text`. */
function subLine(text: RegExp) {
  return screen.getByText(
    (_, el) => el?.tagName === "SPAN" && text.test(el.textContent ?? "")
  );
}

/** Holds every settings write until `release` is called. */
function holdWrites(transport: MockTransport) {
  const write = transport.updateSettings.bind(transport);
  const held: (() => void)[] = [];
  transport.updateSettings = (patch: SettingsPatch) =>
    new Promise<CommandResult<SettingsSnapshot>>((resolve) => {
      held.push(() => void write(patch).then(resolve));
    });
  return () => {
    for (const run of held.splice(0)) run();
  };
}

describe("Rules panel edges", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("gives the built-in rows their description and last-fired line", async () => {
    const transport = await seedRulesPanel([]);
    renderWithProviders(<RulesPanel onEdit={vi.fn()} />, { transport });
    await waitFor(() =>
      expect(
        subLine(
          /^Any one process, for the whole 5 minutes · Last fired \d+ h ago$/
        )
      ).toBeInTheDocument()
    );
    expect(
      subLine(/^macOS is slowing the Mac down to cool it · Never fired$/)
    ).toBeInTheDocument();
  });

  it("names the Alerts are on notification in its note", async () => {
    const transport = await seedRulesPanel([]);
    renderWithProviders(<RulesPanel onEdit={vi.fn()} />, { transport });
    expect(
      await screen.findByText(/sends an “Alerts are on” notification/)
    ).toBeInTheDocument();
  });

  it("moves the last-fired time on as the minutes pass", async () => {
    vi.useFakeTimers({
      now: new Date(2026, 9, 5, 14, 20),
      toFake: ["Date", "setInterval", "clearInterval"],
    });
    const transport = await seedRulesPanel([PRESSURE]);
    renderWithProviders(<RulesPanel onEdit={vi.fn()} />, { transport });
    await screen.findByText("Last fired 1 h ago");
    act(() => {
      vi.advanceTimersByTime(60 * MINUTE_MS);
    });
    expect(await screen.findByText("Last fired 2 h ago")).toBeInTheDocument();
  });

  it("locks every switch and Edit button while a rules write is pending", async () => {
    const transport = await seedRulesPanel([PRESSURE, BUSY_MAC]);
    const release = holdWrites(transport);
    const { user } = renderWithProviders(<RulesPanel onEdit={vi.fn()} />, {
      transport,
    });
    await user.click(await screen.findByRole("switch", { name: "Busy Mac" }));
    const locked = [
      ...screen.getAllByRole("switch"),
      ...screen.getAllByRole("button", { name: /^Edit / }),
    ];
    expect(locked).toHaveLength(6);
    for (const control of locked) expect(control).toBeDisabled();
    // A second click while the first write is out does nothing.
    await user.click(screen.getByRole("switch", { name: "Pressure watch" }));
    release();
    await waitFor(() =>
      expect(
        screen.getByRole("switch", { name: "Pressure watch" })
      ).toBeEnabled()
    );
    expect((await transport.getSettings()).settings.alerts?.rules).toEqual([
      PRESSURE,
      { ...BUSY_MAC, enabled: false },
    ]);
  });

  it("shows no last-fired line when the alerts could not be read", async () => {
    const transport = await seedRulesPanel([PRESSURE]);
    transport.queryEvents = async () => ({
      status: "error",
      error: { kind: "store_busy", message: "history.sqlite is locked" },
    });
    renderWithProviders(<RulesPanel onEdit={vi.fn()} />, { transport });
    await waitFor(() =>
      expect(
        subLine(/^Any one process, for the whole 5 minutes$/)
      ).toBeInTheDocument()
    );
    expect(
      subLine(/^Memory pressure above 80% for 2 min$/)
    ).toBeInTheDocument();
    expect(screen.queryByText(/Never fired|Last fired/)).toBeNull();
  });

  it("writes the last-fired time as plain text when its history is gone", async () => {
    const transport = await seedRulesPanel([PRESSURE]);
    const health = await transport.historyHealth(MOCK_HOST_ID);
    if (health.status === "error") {
      throw new Error(JSON.stringify(health.error));
    }
    transport.setHistoryHealth({
      ...health.data,
      trimmed_before_ms: Date.now() - 30 * MINUTE_MS,
    });
    renderWithProviders(<RulesPanel onEdit={vi.fn()} />, { transport });
    await waitFor(() =>
      expect(
        subLine(/^Memory pressure above 80% for 2 min · Last fired 1 h ago$/)
      ).toBeInTheDocument()
    );
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: /Last fired/ })).toBeNull()
    );
  });
});

const HOST_RULE = "A saved host is offline for 5 minutes";
const HOST_SUB = "Checked while this Mac is awake and online";

function transportWith(scenarios: ScenarioName[]): MockTransport {
  return createMockTransport({ scenarios, autoTick: false });
}

describe("Rules panel host-offline row", () => {
  it("is left out while no remote host is saved", async () => {
    const transport = transportWith([]);
    // Known once the host list has answered, empty.
    const list = transport.listRemoteHosts.bind(transport);
    let listed = false;
    transport.listRemoteHosts = async () => {
      const hosts = await list();
      listed = true;
      return hosts;
    };
    renderWithProviders(<RulesPanel onEdit={vi.fn()} />, { transport });
    const region = await screen.findByRole("region", { name: "Rules" });
    await within(region).findByRole("switch", {
      name: "Thermal state Serious or worse",
    });
    await waitFor(() => expect(listed).toBe(true));
    await act(async () => {});
    expect(within(region).getAllByRole("switch")).toHaveLength(2);
    expect(screen.queryByRole("switch", { name: HOST_RULE })).toBeNull();
  });

  it("follows the other built-in rows once a host is saved and writes its switch", async () => {
    const transport = transportWith(["multi-host"]);
    const { user } = renderWithProviders(<RulesPanel onEdit={vi.fn()} />, {
      transport,
    });
    const host = await screen.findByRole("switch", { name: HOST_RULE });
    const region = within(screen.getByRole("region", { name: "Rules" }));
    expect(
      region.getAllByRole("switch").map((s) => s.getAttribute("aria-label"))
    ).toEqual([
      "A process above 200% CPU for 5 minutes",
      "Thermal state Serious or worse",
      HOST_RULE,
    ]);
    expect(host).not.toBeChecked();
    await waitFor(() =>
      expect(subLine(new RegExp(`^${HOST_SUB} · Never fired$`))).toBeVisible()
    );
    await user.click(host);
    await waitFor(async () =>
      expect(
        (await transport.getSettings()).settings.alerts?.host_offline
      ).toBe(true)
    );
    expect(
      transport.calls
        .filter((c) => c.command === "update_settings")
        .map((c) => c.args[0])
    ).toEqual([{ alerts: { host_offline: true } }]);
  });

  it("links its last firing to the offline alert, not the later recovery", async () => {
    const transport = transportWith(["multi-host"]);
    const now = Date.now();
    const host = { host: "remote-studio", name: "Studio Mac" };
    const since = now - 3 * HOUR_MS - 5 * MINUTE_MS;
    const rule = {
      kind: "alert",
      rule_id: ALERT_LIMITS.host_offline_id,
      rule_name: "Saved host offline",
    } as const;
    const offline: Event = {
      ts_ms: now - 3 * HOUR_MS,
      start_ms: since,
      processes: [],
      detail: { ...rule, cause: { type: "host_offline", ...host } },
    };
    const back: Event = {
      ts_ms: now - HOUR_MS,
      start_ms: since,
      processes: [],
      detail: {
        ...rule,
        cause: { type: "host_back", ...host, offline_secs: 7500 },
      },
    };
    transport.queryEvents = async (_host, fromMs, toMs) => ({
      status: "ok",
      data: [offline, back].filter((e) => e.ts_ms >= fromMs && e.ts_ms < toMs),
    });
    const { user, router } = renderWithProviders(
      <RulesPanel onEdit={vi.fn()} />,
      { transport, route: "/dashboard/alerts" }
    );
    await screen.findByRole("switch", { name: HOST_RULE });
    await waitFor(() =>
      expect(
        subLine(new RegExp(`^${HOST_SUB} · Last fired 3 h ago$`))
      ).toBeVisible()
    );
    await user.click(
      screen.getByRole("button", { name: "Last fired 3 h ago" })
    );
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/dashboard/timeline")
    );
    const window = (await transport.getSettings()).settings.general
      .chart_window;
    if (typeof window !== "object" || !("absolute" in window)) {
      throw new Error(`expected an absolute range, got ${String(window)}`);
    }
    expect(window.absolute.from_ms).toBeLessThanOrEqual(offline.start_ms);
    expect(window.absolute.to_ms).toBeGreaterThan(offline.ts_ms);
    expect(window.absolute.to_ms).toBeLessThan(back.ts_ms);
  });
});
