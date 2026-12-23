import { type Page, type PageScreenshotOptions, test } from "@playwright/test";

/**
 * Writes `test-results/screens/<name>-<project>.png` for the visual review
 * (verification.md) when E2E_SCREENS=1. Nothing compares these pictures, so an
 * ordinary run skips the work.
 */
export async function shot(
  page: Page,
  name: string,
  options: Omit<PageScreenshotOptions, "path"> = {}
) {
  if (process.env.E2E_SCREENS !== "1") return;
  await page.screenshot({
    animations: "disabled",
    ...options,
    path: `test-results/screens/${name}-${test.info().project.name}.png`,
  });
}
