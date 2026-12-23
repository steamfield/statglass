import { expect, type Page } from "@playwright/test";

export async function chooseTimelinePreset(page: Page, label: string) {
  const picker = page.getByRole("button", { name: /^Time range:/ });
  await picker.click();
  await page.getByRole("button", { name: label, exact: true }).click();
  await expect(
    page.getByRole("group", { name: "Preset time ranges" })
  ).toHaveCount(0);
  // The popover hands focus back in a later task. Until then, anything the
  // caller focuses loses it to the picker.
  await expect(picker).toBeFocused();
}
