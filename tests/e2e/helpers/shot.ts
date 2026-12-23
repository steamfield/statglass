import {
  type Locator,
  type Page,
  type PageScreenshotOptions,
  test,
} from "@playwright/test";
import { chartsReady } from "./charts-ready";

export const reviewScreens = process.env.E2E_SCREENS === "1";

/**
 * Writes `test-results/screens/<name>-<project>.png` for the visual review
 * (verification.md) when E2E_SCREENS=1. Nothing compares these pictures, so an
 * ordinary run skips them. `waitForCharts` checks that every chart on the page
 * loads, in both kinds of run.
 */
export async function shot(
  target: Page | Locator,
  name: string,
  {
    waitForCharts,
    ...options
  }: Omit<PageScreenshotOptions, "path"> & { waitForCharts?: boolean } = {}
) {
  if (waitForCharts)
    await chartsReady("page" in target ? target.page() : target);
  if (!reviewScreens) return;
  await target.screenshot({
    animations: "disabled",
    ...options,
    path: `test-results/screens/${name}-${test.info().project.name}.png`,
  });
}
