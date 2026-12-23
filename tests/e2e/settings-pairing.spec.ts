import { expect, type Page, test } from "@playwright/test";
import { reviewScreens, shot } from "./helpers/shot";

const settings = "/?window=dashboard&route=/dashboard/settings/access";

async function openPairing(page: Page) {
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000));
  await page.getByRole("button", { name: "Pair iPhone" }).click();
  await page.clock.runFor(50);
  return page.getByRole("dialog", { name: "Pair iPhone" });
}

async function enableMonitoring(page: Page) {
  const monitoring = page.getByRole("switch", {
    name: "Allow remote monitoring",
  });
  await monitoring.click();
  await expect(monitoring).toBeChecked();
}

async function screenshotBothThemes(page: Page, name: string) {
  if (!reviewScreens) return;
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    await expect
      .poll(() =>
        page.evaluate(() => document.documentElement.classList.contains("dark"))
      )
      .toBe(colorScheme === "dark");
    await shot(page, `${name}-${colorScheme}`);
  }
  await page.emulateMedia({ colorScheme: "light" });
}

test("the pairing dialog explains why it cannot start and returns keyboard focus", async ({
  page,
}) => {
  await page.goto(settings);
  const trigger = page.getByRole("button", { name: "Pair iPhone" });
  await trigger.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Pair iPhone" });
  await expect(dialog.getByRole("alert")).toContainText(
    "Remote monitoring is off on this host."
  );
  await shot(page, "pairing-monitoring-off");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
});

test("pairs an iPhone after the desktop approves it, and can revoke it alone", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.emulateMedia({ colorScheme: "light" });
  await page.clock.install();
  await page.goto(settings);
  await enableMonitoring(page);
  const panel = page.getByRole("region", { name: "iPhones" });
  await expect(panel.getByText("Home iPhone")).toBeVisible();
  if (reviewScreens) {
    await page
      .getByRole("region", { name: "Other Macs" })
      .scrollIntoViewIfNeeded();
    await screenshotBothThemes(page, "remote-monitoring");
  }

  const dialog = await openPairing(page);
  await expect(
    dialog.getByRole("img", { name: "Pairing QR code" })
  ).toBeVisible();
  await expect(dialog.getByText("K7M2RX", { exact: true })).toBeVisible();
  await expect(dialog.getByText(/Expires in/)).toBeVisible();
  await screenshotBothThemes(page, "pairing-qr");

  await page.clock.runFor(4000);
  await expect(
    dialog.getByText("Travel iPhone", { exact: true })
  ).toBeVisible();
  await expect(dialog.getByText("iPhone 16", { exact: true })).toBeVisible();
  await expect(
    dialog.getByText("Scan in StatGlass on your iPhone.")
  ).toBeHidden();
  await expect(dialog.getByText("K7M2RX", { exact: true })).toBeVisible();
  await screenshotBothThemes(page, "pairing-pending");

  await page.clock.resume();
  await dialog.getByRole("button", { name: "Approve" }).click();
  await expect(dialog.getByText("iPhone paired.")).toBeVisible();
  await expect(
    dialog.getByText("Scan in StatGlass on your iPhone.")
  ).toBeHidden();
  await screenshotBothThemes(page, "pairing-approved");
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(panel.getByText("Travel iPhone")).toBeVisible();

  await panel.getByRole("button", { name: "Revoke Travel iPhone" }).click();
  await page
    .getByRole("alertdialog", { name: "Revoke Travel iPhone?" })
    .getByRole("button", { name: "Revoke access" })
    .click();
  await expect(panel.getByText("Travel iPhone")).toBeHidden();
  await expect(panel.getByText("Home iPhone")).toBeVisible();
});

test("revokes a paired iPhone only after confirmation", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto(settings);
  const panel = page.getByRole("region", { name: "iPhones" });
  const revoke = panel.getByRole("button", { name: "Revoke Home iPhone" });
  await revoke.click();
  const confirmation = page.getByRole("alertdialog", {
    name: "Revoke Home iPhone?",
  });
  await expect(
    confirmation.getByRole("button", { name: "Cancel" })
  ).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(confirmation).toBeHidden();
  await expect(panel.getByText("Home iPhone")).toBeVisible();
  await revoke.click();
  await screenshotBothThemes(page, "revoke-confirm");
  await confirmation.getByRole("button", { name: "Revoke access" }).click();
  await expect(panel.getByText("Home iPhone")).toBeHidden();
  await expect(panel.getByText("No paired devices.")).toBeVisible();
});
