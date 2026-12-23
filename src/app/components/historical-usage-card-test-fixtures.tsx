import { createMockTransport } from "@core/mock-transport";
import { smallProcessPages } from "@tests/fixtures/processes";
import { renderWithProviders } from "@tests/test-utils";
import { vi } from "vitest";
import { HistoricalUsageCard } from "./historical-usage-card";

export const NOW = 1_800_000_000_000;
export const RANGE = { fromMs: NOW - 600_000, toMs: NOW - 10_000 };
export function setup(compare = false) {
  const transport = createMockTransport({ now: () => NOW, autoTick: false });
  smallProcessPages(transport, 3);
  const apps = vi.spyOn(transport, "queryHistoricalUsage");
  const processes = vi.spyOn(transport, "queryUsageProcesses");
  const rendered = renderWithProviders(
    <HistoricalUsageCard range={RANGE} by="cpu" compare={compare} />,
    { transport }
  );
  return { ...rendered, apps, processes };
}
