import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { shot } from "./helpers/shot";

const overview = "/?route=/dashboard/containers&scenario=docker-32&ticks=0";

test("volume cleanup requires a separate confirmation and refreshes the inventory", async ({
  page,
}) => {
  await page.goto(overview);
  await page.getByRole("radio", { name: "Storage & cleanup" }).click();
  await expect(
    page.getByRole("button", { name: "Review cleanup" })
  ).toBeDisabled();
  await page
    .getByRole("checkbox", { name: "Select old-database-data" })
    .check();
  await page.getByRole("button", { name: "Review cleanup" }).click();
  await expect(page.getByRole("alertdialog")).toContainText(
    "old-database-data"
  );
  await page.getByRole("button", { name: "Review volume deletion" }).click();
  await expect(
    page.getByRole("button", { name: "Delete selected resources" })
  ).toBeDisabled();
  await expect(page.getByRole("alertdialog")).toContainText(
    "Docker volume names can be reused"
  );
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(
    page.getByRole("checkbox", { name: "Select old-database-data" })
  ).toBeChecked();
  await page.getByRole("button", { name: "Review cleanup" }).click();
  await page.getByRole("button", { name: "Review volume deletion" }).click();
  await page
    .getByRole("checkbox", { name: /I understand the permanent/ })
    .check();
  await page.getByRole("button", { name: "Delete selected resources" }).click();
  await expect(
    page.getByRole("heading", { name: "Operation complete" })
  ).toBeVisible();
  await expect(
    page.getByRole("region", { name: "Docker operation results" })
  ).toContainText("Succeeded");
  await expect(
    page.getByRole("checkbox", { name: "Select old-database-data" })
  ).toHaveCount(0);
});

for (const theme of ["dark", "light"] as const) {
  test(`storage filters, accessibility and screenshot, ${theme}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 1000 });
    await page.goto(
      `/?route=/dashboard/containers&scenario=docker-32&theme=${theme}`
    );
    await page.getByRole("radio", { name: "Storage & cleanup" }).click();
    await expect(
      page.getByRole("table", { name: "Storage resources" })
    ).toBeVisible();
    await page
      .getByRole("searchbox", { name: "Search Docker storage resources" })
      .fill("database");
    await expect(page.getByText("Previous use unknown")).toBeVisible();
    await page.getByRole("button", { name: "Clear search" }).click();
    await shot(page, `docker-storage-${theme}`);
    const result = await new AxeBuilder({ page }).include("main").analyze();
    expect(result.violations).toEqual([]);
  });
}
