import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

for (const theme of ["dark", "light"]) {
  test(`Ports identifies a process and restores its filter (${theme})`, async ({
    page,
  }, info) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({
      width: theme === "dark" ? 1180 : 880,
      height: 720,
    });
    await page.goto(`/?route=/dashboard/processes&theme=${theme}`);
    await page.getByRole("searchbox").fill("3000");
    await page.getByRole("button", { name: "Show port 3000" }).click();
    const toggle = page.getByRole("button", {
      name: /Port 3000, node, PID 5531/,
    });
    await toggle.press("Enter");
    await expect(
      page.getByText("/Users/riley/Projects/statglass", { exact: true })
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Open as HTTP", exact: true })
    ).toBeVisible();
    await expect(page.getByRole("button", { name: /Port 5173/ })).toHaveCount(
      0
    );
    await page.screenshot({
      path: `test-results/screens/ports-${theme}-${info.project.name}.png`,
    });
    const { violations } = await new AxeBuilder({ page })
      .include('table[aria-label="TCP listeners"]')
      .analyze();
    expect(violations).toEqual([]);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth
      )
    ).toBe(true);
    await page.getByRole("button", { name: "Show in All processes" }).click();
    await expect(page.locator('a[href*="/processes/5531/"]')).toBeFocused();
    await page.getByRole("button", { name: "Back to Ports" }).click();
    await expect(toggle).toBeVisible();
    await expect(page.getByRole("searchbox")).toHaveValue("3000");
    await page.getByRole("searchbox").clear();
    await page.getByRole("button", { name: /Port 5432/ }).click();
    await expect(
      page.getByRole("button", { name: /Open as HTTP/ })
    ).toHaveCount(0);
  });
}
