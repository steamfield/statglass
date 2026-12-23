import { ruleSummary } from "@core/alerts";
import {
  ALERT_LIMITS,
  ALERT_METRICS,
  type AlertRule,
  type UnitSettings,
} from "@core/generated/types";
import type { MockTransport } from "@core/mock-transport";
import { settingsErrorText } from "@core/settings-patch";
import { act, screen, waitFor, within } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import { renderWithProviders } from "@tests/test-utils";
import { useState } from "react";
import {
  LayoutReady,
  RULE_ID,
  type RuleSetup,
  ruleOn,
  seedRuleDialog,
} from "./alert-test-fixtures";
import { RuleDialog, type RuleDraft } from "./rule-dialog";

const NEW_ID = "c0ffee00-0000-4000-8000-0000000000e1";
const SAVED_ID = "c0ffee00-0000-4000-8000-0000000000e2";
const MOCK_UNITS: UnitSettings = {
  temperature: "celsius",
  network: "bytes_per_sec",
  memory: "decimal",
};

function thresholdOf(rule: AlertRule | undefined) {
  if (!rule || !("threshold" in rule.when) || !rule.when.threshold) {
    throw new Error("expected a threshold rule");
  }
  return rule.when.threshold;
}

/** A saved rule named apart from its sentence. */
const SAVED: AlertRule = {
  ...ruleOn("mem.pressure", SAVED_ID),
  name: "Pressure watch",
};

/** The dialog as the route holds it: closing clears the draft. */
function Harness({ initial }: { initial: RuleDraft }) {
  const [draft, setDraft] = useState<RuleDraft | null>(initial);
  return (
    <>
      <LayoutReady />
      <RuleDialog draft={draft} onClose={() => setDraft(null)} />
    </>
  );
}

async function open(draft: RuleDraft, setup: RuleSetup = {}) {
  const transport = await seedRuleDialog(setup);
  const view = renderWithProviders(<Harness initial={draft} />, { transport });
  await screen.findByText("layout");
  const dialog = await screen.findByRole("dialog", {
    name: draft.isNew ? "New rule" : "Edit rule",
  });
  const settingsCalls = () =>
    transport.calls.filter((call) => call.command === "update_settings").length;
  return { ...view, transport, dialog, writesBefore: settingsCalls() };
}

async function choose(user: UserEvent, field: string, option: string) {
  await user.click(screen.getByRole("combobox", { name: field }));
  await user.click(await screen.findByRole("option", { name: option }));
}

async function optionsOf(user: UserEvent, field: string) {
  await user.click(screen.getByRole("combobox", { name: field }));
  const names = (await screen.findAllByRole("option")).map(
    (o) => o.textContent
  );
  await user.keyboard("{Escape}");
  return names;
}

async function storedRules(transport: MockTransport) {
  return (await transport.getSettings()).settings.alerts?.rules ?? [];
}

function writes(transport: MockTransport) {
  return transport.calls.filter((call) => call.command === "update_settings");
}

const threshold = () => screen.getByRole("textbox", { name: "Threshold" });
const name = () => screen.getByRole("textbox", { name: "Name" });

describe("Rule dialog", () => {
  it("offers only the metrics this Mac measures", async () => {
    const { user } = await open(
      { rule: ruleOn("cpu.total", NEW_ID), isNew: true },
      { scenarios: ["no-battery"] }
    );
    expect(await optionsOf(user, "Metric")).toEqual(
      ALERT_METRICS.filter(
        (m) => m.metric !== "battery.charge" && m.metric !== "mem.psi"
      ).map((m) => m.label)
    );
  });

  it("fills a chosen metric's comparison, threshold, duration and name", async () => {
    const { user } = await open({
      rule: ruleOn("cpu.total", NEW_ID),
      isNew: true,
    });
    expect(name()).toHaveValue("CPU usage above 90% for 5 min");
    await choose(user, "Metric", "Battery charge");
    expect(screen.getByRole("radio", { name: "below" })).toBeChecked();
    expect(threshold()).toHaveValue("20");
    expect(screen.getByRole("combobox", { name: "For" })).toHaveTextContent(
      "Right away"
    );
    expect(name()).toHaveValue(
      ruleSummary(ruleOn("battery.charge", NEW_ID), MOCK_UNITS)
    );
  });

  it("keeps a typed name through a metric change", async () => {
    const { user } = await open({
      rule: ruleOn("cpu.total", NEW_ID),
      isNew: true,
    });
    await user.clear(name());
    await user.type(name(), "Busy Mac");
    await choose(user, "Metric", "Memory pressure");
    expect(name()).toHaveValue("Busy Mac");
    expect(threshold()).toHaveValue("80");
  });

  it("offers Any then each series for a labelled metric, disks starting on /", async () => {
    const { user } = await open({
      rule: ruleOn("cpu.total", NEW_ID),
      isNew: true,
    });
    expect(screen.queryByRole("combobox", { name: "Watch" })).toBeNull();
    await choose(user, "Metric", "Free disk space");
    expect(screen.getByRole("combobox", { name: "Watch" })).toHaveTextContent(
      "/"
    );
    expect(await optionsOf(user, "Watch")).toEqual([
      "Any",
      "/System/Volumes/Data",
      "/",
    ]);
    await choose(user, "Metric", "Fan speed");
    expect(await optionsOf(user, "Watch")).toEqual(["Any", "Fan 1", "Fan 2"]);
  });

  it.each([
    {
      metric: "thermal.hottest",
      units: { temperature: "fahrenheit" } as const,
      shown: "203",
      unit: "°F",
      typed: "200",
      stored: ((200 - 32) * 5) / 9,
    },
    {
      metric: "mem.swap_used",
      units: { memory: "binary" } as const,
      shown: "3.72529",
      unit: "GiB",
      typed: "2",
      stored: 2 * 2 ** 30,
    },
  ])("shows and stores a $metric threshold in $unit", async (c) => {
    const { user, transport } = await open(
      { rule: ruleOn(c.metric, NEW_ID), isNew: true },
      { units: c.units }
    );
    expect(threshold()).toHaveValue(c.shown);
    expect(
      within(screen.getByRole("dialog")).getByText(c.unit)
    ).toBeInTheDocument();
    await user.clear(threshold());
    await user.type(threshold(), c.typed);
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(async () =>
      expect(await storedRules(transport)).toHaveLength(1)
    );
    const value = thresholdOf((await storedRules(transport))[0]).value ?? 0;
    expect(Math.abs(value - c.stored) / c.stored).toBeLessThan(1e-6);
  });

  it("shows what blocks saving inline and disables Save", async () => {
    const { user } = await open({
      rule: ruleOn("cpu.total", NEW_ID),
      isNew: true,
    });
    const save = () => screen.getByRole("button", { name: "Save" });
    expect(save()).toBeEnabled();
    await user.clear(threshold());
    expect(screen.getByText("Enter a number")).toBeVisible();
    expect(save()).toBeDisabled();
    await user.type(threshold(), "150");
    expect(screen.getByText("Between 1 and 100%")).toBeVisible();
    expect(save()).toBeDisabled();
    await user.clear(threshold());
    await user.type(threshold(), "95");
    await user.clear(name());
    expect(screen.getByText("Give the rule a name")).toBeVisible();
    expect(save()).toBeDisabled();
  });

  it("appends a new rule in one patch and closes", async () => {
    const { user, transport, writesBefore } = await open(
      { rule: ruleOn("cpu.total", NEW_ID), isNew: true },
      { rules: [SAVED] }
    );
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(await storedRules(transport)).toEqual([
      SAVED,
      {
        ...ruleOn("cpu.total", NEW_ID),
        name: "CPU usage above 90% for 5 min",
      },
    ]);
    expect(writes(transport)).toHaveLength(writesBefore + 1);
  });

  it("replaces an edited rule in one patch and closes", async () => {
    const other = { ...ruleOn("cpu.total", NEW_ID), name: "Busy Mac" };
    const { user, transport, writesBefore } = await open(
      { rule: SAVED, isNew: false },
      { rules: [SAVED, other] }
    );
    await user.clear(threshold());
    await user.type(threshold(), "85");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const rules = await storedRules(transport);
    expect(rules).toEqual([
      {
        ...SAVED,
        when: {
          threshold: { ...thresholdOf(SAVED), value: 85 },
        },
      },
      other,
    ]);
    expect(writes(transport)).toHaveLength(writesBefore + 1);
  });

  it.each([
    {
      answer: "invalid_settings",
      setup: {
        rules: Array.from({ length: ALERT_LIMITS.max_custom }, (_, i) => ({
          ...ruleOn(
            "cpu.total",
            `c0ffee00-0000-4000-8000-${String(i).padStart(12, "0")}`
          ),
          name: `Rule ${i + 1}`,
        })),
      },
      error: {
        kind: "invalid_settings",
        message: ALERT_LIMITS.messages.too_many,
      },
    },
    {
      answer: "settings_not_saved",
      setup: { settingsNotSaved: true },
      error: { kind: "settings_not_saved", message: "disk full" },
    },
  ])("keeps the form open with the reason on $answer", async (c) => {
    const { user } = await open(
      { rule: ruleOn("cpu.total", NEW_ID), isNew: true },
      c.setup
    );
    await user.clear(threshold());
    await user.type(threshold(), "85");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText(settingsErrorText(c.error))).toBeVisible();
    expect(screen.getByRole("dialog", { name: "New rule" })).toBeVisible();
    expect(threshold()).toHaveValue("85");
  });

  it("deletes an existing rule and closes; a new rule has no Delete", async () => {
    const first = await open(
      { rule: ruleOn("cpu.total", NEW_ID), isNew: true },
      { rules: [SAVED] }
    );
    expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();
    first.unmount();

    const { user, transport } = await open(
      { rule: SAVED, isNew: false },
      { rules: [SAVED] }
    );
    await user.click(screen.getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(await storedRules(transport)).toEqual([]);
  });

  it.each([
    [
      "Cancel",
      (user: UserEvent) =>
        user.click(screen.getByRole("button", { name: "Cancel" })),
    ],
    ["Escape", (user: UserEvent) => user.keyboard("{Escape}")],
  ])("writes nothing on %s", async (_how, dismiss) => {
    const { user, transport, writesBefore } = await open(
      { rule: SAVED, isNew: false },
      { rules: [SAVED] }
    );
    await user.clear(threshold());
    await user.type(threshold(), "85");
    await dismiss(user);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(writes(transport)).toHaveLength(writesBefore);
    expect(await storedRules(transport)).toEqual([SAVED]);
  });

  it("shows the watched series' value now and keeps the form through ticks", async () => {
    const { user, transport } = await open({
      rule: ruleOn("cpu.total", NEW_ID),
      isNew: true,
    });
    await user.clear(threshold());
    await user.type(threshold(), "77");
    const now = () => screen.getByText(/^Now \d+%$/).textContent;
    const first = now();
    let changed = false;
    for (let tick = 0; tick < 10 && !changed; tick++) {
      await act(async () => transport.tick());
      changed = now() !== first;
    }
    expect(changed).toBe(true);
    expect(threshold()).toHaveValue("77");
  });
});

function thresholdValue(rule: AlertRule | undefined): number {
  return thresholdOf(rule).value ?? Number.NaN;
}

function withLabels(rule: AlertRule, labels: [string, string][]): AlertRule {
  if (!("threshold" in rule.when) || !rule.when.threshold) return rule;
  const { series, ...rest } = rule.when.threshold;
  return {
    ...rule,
    when: { threshold: { ...rest, series: { ...series, labels } } },
  };
}

async function settle(
  transport: MockTransport,
  patch: Parameters<MockTransport["updateSettings"]>[0]
) {
  const saved = await transport.updateSettings(patch);
  if (saved.status === "error") throw new Error(JSON.stringify(saved.error));
}

async function openSaved(rule: AlertRule, stored: AlertRule[] = [rule]) {
  const transport = await seedRuleDialog({ rules: stored });
  const view = renderWithProviders(
    <Harness initial={{ rule, isNew: false }} />,
    { transport }
  );
  await screen.findByText("layout");
  await screen.findByRole("dialog", { name: "Edit rule" });
  return { ...view, transport };
}

async function setThreshold(user: UserEvent, text: string) {
  await user.clear(threshold());
  await user.type(threshold(), text);
}

async function saveAndClose(user: UserEvent) {
  await user.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
}

describe("Rule dialog edges", () => {
  it("rebuilds the form in the new unit when units change while it is open", async () => {
    const hottest = ruleOn("thermal.hottest");
    const { user, transport } = await openSaved(hottest);
    expect(threshold()).toHaveValue("95");
    await act(() =>
      settle(transport, { units: { temperature: "fahrenheit" } })
    );
    await waitFor(() => expect(threshold()).toHaveValue("203"));
    expect(within(screen.getByRole("dialog")).getByText("°F")).toBeVisible();
    await saveAndClose(user);
    const value = thresholdValue((await storedRules(transport))[0]);
    expect(Math.abs(value - 95)).toBeLessThan(1e-4);
  });

  it("keeps an edited rule that another window deleted", async () => {
    const pressure = ruleOn("mem.pressure");
    const { user, transport } = await openSaved(pressure);
    await act(() => settle(transport, { alerts: { rules: [] } }));
    await setThreshold(user, "85");
    await saveAndClose(user);
    const rules = await storedRules(transport);
    expect(rules.map((r) => r.id)).toEqual([RULE_ID]);
    expect(thresholdValue(rules[0])).toBe(85);
  });

  it("takes enabled from the stored rule, not from when the dialog opened", async () => {
    const pressure = ruleOn("mem.pressure");
    const { user, transport } = await openSaved(pressure);
    await act(() =>
      settle(transport, {
        alerts: { rules: [{ ...pressure, enabled: false }] },
      })
    );
    await setThreshold(user, "85");
    await saveAndClose(user);
    expect((await storedRules(transport))[0]?.enabled).toBe(false);
  });

  it.each([
    [
      "Cancel",
      (user: UserEvent) =>
        user.click(screen.getByRole("button", { name: "Cancel" })),
    ],
    ["Escape", (user: UserEvent) => user.keyboard("{Escape}")],
    [
      "the close button",
      (user: UserEvent) =>
        user.click(screen.getByRole("button", { name: "Close" })),
    ],
  ])("closes with %s while a save never answers", async (_how, dismiss) => {
    const pressure = ruleOn("mem.pressure");
    const { user, transport } = await openSaved(pressure);
    transport.updateSettings = () => new Promise(() => undefined);
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(screen.getByRole("button", { name: "Saving…" })).toBeDisabled();
    await dismiss(user);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("shows a watched series that is no longer live", async () => {
    const fan = withLabels(ruleOn("fan.rpm"), [["fan", "2"]]);
    const { user } = await openSaved(fan);
    const watch = screen.getByRole("combobox", { name: "Watch" });
    expect(watch).toHaveTextContent("Fan 3");
    await user.click(watch);
    const options = (await screen.findAllByRole("option")).map(
      (o) => o.textContent
    );
    expect(options).toEqual(["Any", "Fan 1", "Fan 2", "Fan 3"]);
  });

  it("reads a comma as the decimal separator", async () => {
    const { user, transport } = await openSaved(ruleOn("mem.pressure"));
    await setThreshold(user, "80,5");
    await saveAndClose(user);
    expect(thresholdValue((await storedRules(transport))[0])).toBe(80.5);
  });

  it.each(["1,000", "1,000.5", "0,125"])(
    "refuses %s, which may hold a thousands separator",
    async (typed) => {
      const { user } = await openSaved(ruleOn("fan.rpm"));
      await setThreshold(user, typed);
      expect(
        screen.getByText("Enter a number without thousands separators")
      ).toBeVisible();
      expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    }
  );

  it("prints the range in the metric's own format", async () => {
    const { user } = await openSaved(ruleOn("fan.rpm"));
    await setThreshold(user, "100");
    expect(screen.getByText("Between 500 and 20,000 rpm")).toBeVisible();
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
  });

  it("clears a save error when the form is edited", async () => {
    const { user, transport } = await openSaved(ruleOn("mem.pressure"));
    transport.updateSettings = async () => ({
      status: "error",
      error: { kind: "settings_not_saved", message: "disk full" },
    });
    await user.click(screen.getByRole("button", { name: "Save" }));
    const failure = "Couldn't save settings. Nothing changed.";
    expect(await screen.findByText(failure)).toBeVisible();
    await setThreshold(user, "85");
    expect(screen.queryByText(failure)).toBeNull();
  });
});
