import { expect, test } from "@playwright/test";

const VIEWPORT = { width: 1280, height: 900 };

for (const theme of ["light", "dark"] as const) {
  test(`${theme}: Settings feedback and support actions are reachable by keyboard`, async ({
    page,
  }, info) => {
    await page.setViewportSize(VIEWPORT);
    await page.goto(
      `/?window=dashboard&route=/dashboard/settings/feedback&theme=${theme}&ticks=0`
    );
    await expect(
      page.getByRole("heading", { name: "Settings", exact: true })
    ).toBeVisible();

    await expect(
      page.getByText("Feedback & issues", { exact: true })
    ).toBeVisible();
    const copy = page.getByRole("button", { name: "Copy system info" });
    const file = page.getByRole("button", { name: "File feedback" });
    const star = page.getByRole("button", { name: "Star on GitHub" });
    await expect(copy).toBeVisible();
    await expect(file).toBeVisible();
    await expect(
      page.getByText("Support StatGlass", { exact: true })
    ).toBeVisible();
    await expect(star).toBeVisible();
    await expect(
      page.getByRole("navigation").getByRole("button", { name: "Feedback" })
    ).toBeVisible();

    const next = info.project.name === "webkit" ? "Alt+Tab" : "Tab";
    await copy.focus();
    await page.keyboard.press(next);
    await expect(file).toBeFocused();
    await page.keyboard.press(next);
    await expect(star).toBeFocused();
  });
}
