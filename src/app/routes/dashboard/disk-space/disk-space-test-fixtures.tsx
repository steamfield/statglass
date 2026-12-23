import { MOCK_SCAN_MS } from "@core/mock/disk-space";
import type { ScenarioName } from "@core/mock/fixtures";
import { createMockTransport } from "@core/mock-transport";
import { screen, within } from "@testing-library/react";
import { installPollClock } from "@tests/poll-clock";
import { renderWithProviders } from "@tests/test-utils";
import DiskSpaceRoute from "./route";

export function setup(route = "/", scenarios: ScenarioName[] = []) {
  const poll = installPollClock();
  let t = Date.now();
  const transport = createMockTransport({
    now: () => t,
    autoTick: false,
    scenarios,
  });
  const result = renderWithProviders(<DiskSpaceRoute />, { transport, route });
  return {
    ...result,
    /** Moves the mock scan's clock; the next poll sees it. */
    advance: async (ms: number) => {
      t += ms;
      await poll();
    },
  };
}

export const contents = () =>
  screen.getByRole("table", { name: "Folder contents" });
export const row = (name: string | RegExp) =>
  within(contents()).getByRole("row", { name });
export async function scanBoot(r: ReturnType<typeof setup>) {
  await r.user.click(
    await screen.findByRole("button", { name: "Scan Macintosh HD" })
  );
  await screen.findByText(/Scanning · about/);
}

export async function finish(r: ReturnType<typeof setup>) {
  await r.advance(MOCK_SCAN_MS);
  await screen.findByRole("button", { name: "Scan again" });
}
