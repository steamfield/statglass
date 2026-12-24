import { expect, test } from "@playwright/test";
import { reviewScreens, shot } from "./helpers/shot";

for (const theme of reviewScreens ? ["dark", "light"] : ["dark"]) {
  test(`available update requires an explicit install (${theme})`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 860 });
    await page.goto(
      `/?window=dashboard&route=/dashboard/settings/general&theme=${theme}&ticks=0&update=available`
    );
    const install = page.getByRole("button", { name: "Install and restart" });
    await install.scrollIntoViewIfNeeded();
    await expect(install).toBeEnabled();
    const notes = page.getByText(/Improved monitoring and reliability/);
    await expect(notes).toBeHidden();
    await page.getByText("Release notes", { exact: true }).press("Enter");
    await expect(notes).toBeVisible();
    await shot(page, `update-available-${theme}`);
    await install.click();
    await expect(
      page.getByText("Update installed. Restarting StatGlass…")
    ).toBeVisible();
  });
}
