import { availableMetrics, newRule } from "@core/alerts";
import type {
  AlertRule,
  DeliveryOutcome,
  Destination,
  UnitSettings,
} from "@core/generated/types";
import type { ScenarioName } from "@core/mock/fixtures";
import { createMockTransport, type MockTransport } from "@core/mock-transport";
import type { CommandResult } from "@core/transport";
import { useHost } from "~/stores/host-store";

export const RULE_ID = "c0ffee00-0000-4000-8000-0000000000f1";

export function ruleOn(metricId: string, id = RULE_ID): AlertRule {
  const metric = availableMetrics([metricId])[0];
  if (!metric) throw new Error(`${metricId} is not an alertable metric`);
  const rule = newRule(metric, id);
  return id === RULE_ID ? { ...rule, name: "Watch this" } : rule;
}

export function customRule(
  metricId: string,
  id: string,
  change: Partial<AlertRule>
): AlertRule {
  return { ...ruleOn(metricId, id), ...change };
}

export interface RuleSetup {
  rules?: AlertRule[];
  units?: Partial<UnitSettings>;
  scenarios?: ScenarioName[];
  settingsNotSaved?: boolean;
}

export async function seedRuleDialog({
  rules = [],
  units,
  scenarios = [],
  settingsNotSaved = false,
}: RuleSetup): Promise<MockTransport> {
  const transport = createMockTransport({ scenarios, autoTick: false });
  if (rules.length > 0 || units) {
    const saved = await transport.updateSettings({
      alerts: { rules },
      ...(units ? { units } : {}),
    });
    if (saved.status === "error") {
      throw new Error(
        `seeding settings failed: ${JSON.stringify(saved.error)}`
      );
    }
  }
  if (settingsNotSaved) {
    transport.updateSettings = async () => ({
      status: "error",
      error: { kind: "settings_not_saved", message: "disk full" },
    });
  }
  return transport;
}

export function LayoutReady() {
  return useHost((s) => s.layoutNo) === null ? null : <span>layout</span>;
}

export async function seedRulesPanel(
  rules: AlertRule[],
  scenarios: ScenarioName[] = ["alerts"],
  transport = createMockTransport({ scenarios, autoTick: false })
): Promise<MockTransport> {
  const saved = await transport.updateSettings({ alerts: { rules } });
  if (saved.status === "error") {
    throw new Error(`seeding rules failed: ${JSON.stringify(saved.error)}`);
  }
  return transport;
}

export async function seedDestinations(
  destinations: Destination[],
  transport = createMockTransport({ autoTick: false })
): Promise<MockTransport> {
  for (const destination of destinations) {
    const saved = await transport.saveAlertDestination(destination);
    if (saved.status === "error") throw new Error(JSON.stringify(saved.error));
  }
  return transport;
}

/** Holds every test delivery until `release` is called. */
export function holdTests(transport: MockTransport) {
  const send = transport.testAlertDestination.bind(transport);
  const held: (() => void)[] = [];
  transport.testAlertDestination = (destination) =>
    new Promise<CommandResult<DeliveryOutcome>>((resolve) => {
      held.push(() => void send(destination).then(resolve));
    });
  return () => {
    for (const run of held.splice(0)) run();
  };
}
