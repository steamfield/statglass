import { expect, type Page, test } from "@playwright/test";
import { chartsReady } from "./helpers/charts-ready";

/**
 * Development React warns about missing keys, invalid props and updates during
 * render; the production build the other specs run on says nothing. One visit
 * to each screen on the dev server catches those.
 */
function consoleErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text());
  });
  page.on("pageerror", (err) => errors.push(err.message));
  return errors;
}

test("no dashboard section prints an error", async ({ page }) => {
  const errors = consoleErrors(page);
  await page.goto("/?window=dashboard&ticks=0");
  const sections = page
    .getByRole("navigation", { name: "Dashboard sections" })
    .locator("a[data-sidebar-item]");
  await expect(sections.first()).toBeVisible();
  const paths = await sections.evaluateAll((links) =>
    links.map((link) => link.getAttribute("href") ?? "")
  );
  expect(paths).toContain("/dashboard/containers");
  for (const path of paths) {
    await sections.and(page.locator(`[href="${path}"]`)).click();
    await expect(
      sections.and(page.locator(`[href="${path}"]`))
    ).toHaveAttribute("aria-current", "page");
    await chartsReady(page);
    expect(errors, path).toEqual([]);
  }
});

test("no Settings tab prints an error", async ({ page }) => {
  const errors = consoleErrors(page);
  await page.goto("/?route=/dashboard/settings&ticks=0");
  const tabs = page
    .getByRole("tablist", { name: "Settings sections" })
    .getByRole("tab");
  await expect(tabs.first()).toBeVisible();
  for (const tab of await tabs.all()) {
    await tab.click();
    await expect(tab).toHaveAttribute("aria-selected", "true");
    expect(errors, await tab.innerText()).toEqual([]);
  }
});

test("a process page prints no error", async ({ page }) => {
  const errors = consoleErrors(page);
  await page.goto("/?route=/dashboard/processes&ticks=0");
  await page.locator('main a[href*="/processes/"]').first().click();
  await expect(page.locator('main a[href*="/processes/"]')).toHaveCount(0);
  await chartsReady(page);
  expect(errors).toEqual([]);
});

test("neither onboarding step prints an error", async ({ page }) => {
  const errors = consoleErrors(page);
  await page.goto("/?window=onboarding&ticks=0");
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(
    page.getByRole("heading", { name: "Updates and privacy" })
  ).toBeVisible();
  expect(errors).toEqual([]);
});

for (const [name, url] of [
  ["popover", "/?window=popover&ticks=0"],
  [
    "container page",
    "/?route=/dashboard/containers/mock-orbstack/container-0&scenario=docker-32&ticks=0",
  ],
] as const)
  test(`the ${name} prints no error`, async ({ page }) => {
    const errors = consoleErrors(page);
    await page.goto(url);
    await expect(page.getByRole("button").first()).toBeVisible();
    await chartsReady(page);
    expect(errors).toEqual([]);
  });
