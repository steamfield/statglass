import { expect, type Page, test } from "@playwright/test";
import { shot } from "./helpers/shot";
import { chooseTimelinePreset } from "./helpers/timeline";

/**
 * Timeline, Settings and onboarding on the
 * mock transport, in both themes. Screenshots land in test-results/screens/
 * for the visual review (verification.md); they are not compared against a
 * baseline.
 */
const THEMES = ["light", "dark"] as const;

async function openSettings(page: Page, theme: string, tab: string) {
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.goto(
    `/?window=dashboard&route=/dashboard/settings/${tab}&theme=${theme}&ticks=0`
  );
}

function trackConsoleErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text());
  });
  page.on("pageerror", (err) => errors.push(err.message));
  return errors;
}

for (const theme of THEMES) {
  test.describe(`timeline (${theme})`, () => {
    test("24h lanes with the overnight sleep band", async ({ page }) => {
      const errors = trackConsoleErrors(page);
      await page.setViewportSize({ width: 1280, height: 860 });
      await page.goto(
        `/?window=dashboard&route=/dashboard/timeline&theme=${theme}&ticks=0`
      );
      await expect(
        page.getByRole("heading", { name: "Timeline" })
      ).toBeVisible();
      await chooseTimelinePreset(page, "Last 1 day");
      await expect(page.locator("[data-lane-plot]")).toHaveCount(6);
      await expect(page.getByText("Asleep 5h 15m · no samples")).toBeVisible();
      await expect(page.getByText(/Sleep$/).first()).toBeVisible();
      await shot(page, `timeline-24h-${theme}`, { fullPage: true });
      expect(errors).toEqual([]);
    });

    test("1h with a sleep gap and the crosshair", async ({ page }) => {
      const errors = trackConsoleErrors(page);
      await page.setViewportSize({ width: 1280, height: 860 });
      await page.goto(
        `/?window=dashboard&route=/dashboard/timeline&scenario=sleep-gap&theme=${theme}&ticks=0`
      );
      await page.getByRole("radio", { name: "1h", exact: true }).click();
      await expect(
        page.getByText(/^Asleep \d\d:\d\d–\d\d:\d\d/).first()
      ).toBeVisible();

      const cursor = page.getByRole("slider", { name: "Timeline cursor" });
      const box = await cursor.boundingBox();
      if (!box) throw new Error("no cursor overlay");
      await page.mouse.move(box.x + box.width * 0.85, box.y + box.height * 0.4);
      await expect(page.getByText("Top processes then")).toBeVisible();
      await expect(page.getByText("Xcode").first()).toBeVisible();
      await shot(page, `timeline-1h-sleep-gap-${theme}`, { fullPage: true });
      expect(errors).toEqual([]);
    });
  });

  test.describe(`settings (${theme})`, () => {
    test("the CPU menu bar picker exposes the per-core graph", async ({
      page,
    }) => {
      const errors = trackConsoleErrors(page);
      await openSettings(page, theme, "monitoring");
      await expect(
        page.getByRole("heading", { name: "Modules" })
      ).toBeVisible();
      await shot(page, `settings-${theme}`, { fullPage: true });
      await page.getByRole("tab", { name: "Menu bar" }).click();
      // Own-item modes in the CPU separate item select (D-080, D-102).
      await page.getByRole("combobox", { name: "CPU separate item" }).click();
      await expect(
        page.getByRole("option", { name: "Per-core graph" })
      ).toBeVisible();
      await shot(page, `settings-cpu-menu-bar-${theme}`, { fullPage: true });
      await page.keyboard.press("Escape");
      await expect(
        page.getByRole("combobox", { name: "CPU separate item" })
      ).toBeFocused();
      expect(errors).toEqual([]);
    });
  });

  test.describe(`onboarding (${theme})`, () => {
    test("step 1, Continue, step 2", async ({ page }) => {
      const errors = trackConsoleErrors(page);
      await page.setViewportSize({ width: 820, height: 566 });
      await page.goto(`/?window=onboarding&theme=${theme}&ticks=0`);
      await expect(
        page.getByRole("heading", { name: "Set up StatGlass" })
      ).toBeVisible();
      await expect(
        page.getByText("M4 Pro detected · all sensors mapped")
      ).toBeVisible();
      await expect(
        page.getByRole("radio", { name: /Combined/ })
      ).toHaveAttribute("aria-checked", "true");
      // v1.1: the third card, inside the fixed window with Continue still on screen.
      await expect(
        page.getByRole("radio", { name: /Graph per module/ })
      ).toBeInViewport();
      await expect(
        page.getByRole("button", { name: "Continue" })
      ).toBeInViewport();
      const last = await page
        .getByRole("radio", { name: /Values only/ })
        .boundingBox();
      const footer = await page.locator("footer").boundingBox();
      expect(last && footer && last.y + last.height <= footer.y).toBe(true);
      await shot(page, `onboarding-step1-${theme}`);

      await page.getByRole("button", { name: "Continue" }).click();
      await expect(
        page.getByRole("heading", { name: "Updates and privacy" })
      ).toBeVisible();
      // The size comes from the live series count (history-projection.ts).
      await expect(
        page.getByText(/takes about \d+ MB for 30 days/)
      ).toBeVisible();
      await shot(page, `onboarding-step2-${theme}`);
      expect(errors).toEqual([]);
    });
  });
}

test("disabling Disk turns off its menu bar controls", async ({ page }) => {
  const errors = trackConsoleErrors(page);
  await openSettings(page, "dark", "monitoring");
  const disk = page.getByRole("switch", { name: "Disk enabled" });
  await expect(disk).toBeChecked();
  await disk.click();
  await expect(disk).not.toBeChecked();
  await page.getByRole("tab", { name: "Menu bar" }).click();
  await expect(
    page.getByRole("combobox", { name: "Disk separate item" })
  ).toBeDisabled();
  await expect(
    page.getByRole("switch", { name: "Show disk used in the menu bar" })
  ).toBeDisabled();
  expect(errors).toEqual([]);
});

test("confirming Clear history refreshes the recorded size", async ({
  page,
}) => {
  const errors = trackConsoleErrors(page);
  await openSettings(page, "dark", "history");
  await expect(
    page.getByText("148 MB of recorded history on this Mac.")
  ).toBeVisible();
  await page.getByRole("button", { name: "Clear history…" }).click();
  const dialog = page.getByRole("alertdialog", { name: "Clear history?" });
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
  await dialog.getByRole("button", { name: "Clear history" }).click();
  await expect(dialog).toBeHidden();
  await expect(
    page.getByText("0 MB of recorded history on this Mac.")
  ).toBeVisible();
  expect(errors).toEqual([]);
});
