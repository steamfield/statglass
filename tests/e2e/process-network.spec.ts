import { expect, type Page, test } from "@playwright/test";
import { shot } from "./helpers/shot";

/**
 * Per-process network (v1.2 phase 1.2-A, D-081) on the mock transport: the
 * Overview Network card's top 5, the Network page's Apps table (D-089) and the
 * Processes page's Network column set, in both themes and with the
 * capability absent. Screenshots land in test-results/screens/ for the
 * visual review (verification.md); they are not compared against a
 * baseline.
 */
const THEMES = ["light", "dark"] as const;

function trackConsoleErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text());
  });
  page.on("pageerror", (err) => errors.push(err.message));
  return errors;
}

const networkCard = (page: Page) =>
  page.getByRole("link", { name: /^Network/ }).last();

for (const theme of THEMES) {
  test(`overview network card lists your processes (${theme})`, async ({
    page,
  }) => {
    const errors = trackConsoleErrors(page);
    await page.setViewportSize({ width: 1280, height: 833 });
    await page.goto(`/?window=dashboard&theme=${theme}&ticks=0`);
    const list = page.getByRole("list", {
      name: "Top processes by network rate",
    });
    await expect(list.getByRole("listitem")).toHaveCount(5);
    await expect(list.getByRole("listitem").first()).toContainText(
      "Safari22.1 MB/s"
    );
    await expect(networkCard(page)).toContainText("Your processes only");
    await shot(networkCard(page), `overview-network-card-${theme}`);
    await shot(page, `overview-process-network-${theme}`);
    expect(errors).toEqual([]);
  });

  test(`network page apps table (${theme})`, async ({ page }) => {
    const errors = trackConsoleErrors(page);
    await page.setViewportSize({ width: 1280, height: 1100 });
    await page.goto(
      `/?window=dashboard&route=/dashboard/network&theme=${theme}&ticks=0`
    );
    const table = page.getByRole("table", { name: "Network by app" });
    await expect(
      page.getByRole("heading", { name: "Apps, last 15 minutes" })
    ).toBeVisible();
    await expect(
      table.getByRole("row", { name: /System and other/ })
    ).toBeVisible();
    await expect(
      table.getByRole("columnheader", { name: /Total/ })
    ).toHaveAttribute("aria-sort", "descending");
    await shot(page, `network-apps-${theme}`, { fullPage: true });
    expect(errors).toEqual([]);
  });

  test(`processes page network columns (${theme})`, async ({ page }) => {
    const errors = trackConsoleErrors(page);
    await page.setViewportSize({ width: 1280, height: 833 });
    await page.goto(
      `/?window=dashboard&route=/dashboard/processes&theme=${theme}&ticks=0`
    );
    await page.getByRole("radio", { name: "Network" }).click();
    const table = page.getByRole("table", { name: "Processes" });
    await expect(
      table.getByRole("columnheader", { name: /Net total/ })
    ).toBeVisible();
    // Asking for rates brings a batch that carries them (no tick needed).
    // The Safari group sums its members: Safari 21.4 + 0.7 and Safari Web
    // Content 0.06 + 0.01 MB/s (the mock's NET_RATES).
    const safari = table.getByRole("row").nth(1);
    await expect(safari).toHaveAttribute("data-name", "Safari");
    await expect(safari).toContainText("22.2 MB/s");
    await shot(page, `processes-network-${theme}`);
    expect(errors).toEqual([]);
  });
}

test("without per-process network the interface list and columns stay as before", async ({
  page,
}) => {
  const errors = trackConsoleErrors(page);
  await page.setViewportSize({ width: 1280, height: 1100 });
  await page.goto(
    "/?window=dashboard&theme=dark&ticks=0&scenario=no-process-network"
  );
  await expect(
    page.getByRole("list", { name: "Interfaces by total rate" })
  ).toBeVisible();
  await expect(networkCard(page).getByText("Your processes only")).toHaveCount(
    0
  );
  await shot(networkCard(page), "overview-network-card-absent");

  await page.getByRole("link", { name: "Network", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Interfaces", exact: true })
  ).toBeVisible();
  await expect(page.getByRole("heading", { name: /^Apps/ })).toHaveCount(0);
  await expect(page.getByRole("slider")).toHaveCount(0);

  await page.getByRole("link", { name: "Processes", exact: true }).click();
  await expect(page.getByRole("radio", { name: "Disk" })).toBeVisible();
  await expect(page.getByRole("radio", { name: "Network" })).toHaveCount(0);
  expect(errors).toEqual([]);
});
