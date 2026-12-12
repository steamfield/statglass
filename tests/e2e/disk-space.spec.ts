import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";

// The mock scan finishes 8 s after it starts (MOCK_SCAN_MS); the page's clock
// runs past it with the 1 Hz stream still ticking, so the page never goes stale.
const space = "/?route=/dashboard/disk-space";

async function scanBoot(page: Page, theme = "dark") {
  await page.clock.install();
  await page.goto(`${space}&theme=${theme}`);
  await expect(
    page.getByRole("button", { name: "Scan Macintosh HD" })
  ).toBeVisible();
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1000);
  await page.getByRole("button", { name: "Scan Macintosh HD" }).click();
  await page.clock.runFor(100);
  await expect(page.getByText(/Scanning · about/)).toBeVisible();
}

async function finish(page: Page) {
  await page.clock.runFor(9000);
  await expect(page.getByRole("button", { name: "Scan again" })).toBeVisible();
  // Folder queries notify through timers; resume after the controlled scan stage.
  await page.clock.resume();
}

const tile = (page: Page, name: string, depth = 1) =>
  page
    .locator(`[data-tile][data-depth="${depth}"]`)
    .filter({ hasText: new RegExp(`^${name}`) });
/** A frame opens from its name row; its own entries fill the rest of it. */
const header = { position: { x: 24, y: 8 } };

test("the treemap fills in while scanning, then opens folders two levels deep", async ({
  page,
}) => {
  await scanBoot(page);
  const map = page.getByRole("img", { name: /^Treemap of Macintosh HD/ });
  await expect(map.locator('[data-kind="unmeasured"]')).toHaveCount(1);
  // The running home folder is drawn as it grows, with what it holds so far.
  await page.clock.runFor(4000);
  await expect(map.locator("[data-live]").first()).toContainText("so far");
  await finish(page);
  await expect(map.locator('[data-kind="unmeasured"]')).toHaveCount(0);
  await expect(map.locator("[data-live]")).toHaveCount(0);
  await expect(map.locator('[data-kind="other"]')).toHaveCount(1);
  await expect(map.locator('[data-kind="volume"]')).not.toHaveCount(0);

  // Users holds one home folder, so its frame shows that folder's entries.
  await expect(tile(page, "Users › riley")).toBeVisible();
  // Hovering a row highlights its tile but leaves the tooltip to the map.
  await page
    .getByRole("table", { name: "Folder contents" })
    .getByRole("row", { name: /^Users, / })
    .hover();
  await expect(page.getByText("Folder · click to open")).toBeHidden();
  await tile(page, "Library", 2).first().hover();
  await expect(page.getByText(/% of Users ·/)).toBeVisible();
  await expect(page.getByText("Folder · click to open")).toBeVisible();

  // A nested folder opens directly, two levels down.
  await tile(page, "Library", 2).first().click();
  const path = page.getByRole("navigation", { name: "Folder path" });
  await expect(path).toContainText(/Usersriley.*Library$/);
  await path.getByRole("button", { name: "Macintosh HD" }).click();
  // The frame's name row opens the folder its entries belong to.
  await tile(page, "Users › riley").click(header);
  await expect(
    page.getByRole("heading", { name: "In riley", exact: true })
  ).toBeVisible();
  await expect(tile(page, "Library")).toBeVisible();

  // Non-folder tiles do nothing on click.
  await path.getByRole("button", { name: "Macintosh HD" }).click();
  await page.locator('[data-kind="volume"]').first().click();
  await expect(
    page.getByRole("heading", { name: "In Macintosh HD" })
  ).toBeVisible();
});

for (const theme of ["dark", "light"]) {
  test(`the finished report passes axe (${theme})`, async ({ page }, info) => {
    await page.setViewportSize({ width: 1280, height: 1000 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await scanBoot(page, theme);
    await finish(page);
    await tile(page, "Applications").click(header);
    await expect(
      page.getByRole("heading", { name: "In Applications", exact: true })
    ).toBeVisible();
    await page.screenshot({
      path: `test-results/screens/disk-space-${theme}-${info.project.name}.png`,
      fullPage: true,
    });
    const result = await new AxeBuilder({ page }).include("main").analyze();
    expect(result.violations).toEqual([]);
  });
}

test("fits a narrow window without horizontal page scroll", async ({
  page,
}) => {
  await page.setViewportSize({ width: 760, height: 900 });
  await scanBoot(page);
  await finish(page);
  const overflow = await page
    .locator("main")
    .evaluate((m) => m.scrollWidth - m.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  const box = await page
    .getByRole("img", { name: /^Treemap of/ })
    .boundingBox();
  expect(box?.height).toBeGreaterThanOrEqual(220);
});

test("a long folder name keeps its size visible in the narrow landing", async ({
  page,
}) => {
  await page.setViewportSize({ width: 760, height: 900 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(space);
  const list = page.getByRole("list", { name: "Largest folders" });
  const size = list.getByText("38.2 GB", { exact: true });
  const longName = "a".repeat(250);
  // Give a real folder row a name near the filesystem limit to stress its layout.
  await list.getByText("Containers", { exact: true }).evaluate((name, text) => {
    name.textContent = text;
  }, longName);
  const nameBox = await list.getByText(longName, { exact: true }).boundingBox();
  const sizeBox = await size.boundingBox();
  expect(nameBox).not.toBeNull();
  expect(sizeBox).not.toBeNull();
  if (nameBox && sizeBox)
    expect(nameBox.x + nameBox.width).toBeLessThanOrEqual(sizeBox.x);
});

test("keyboard navigation returns to the sorted largest file at its scroll position", async ({
  page,
}) => {
  await page.setViewportSize({ width: 760, height: 820 });
  await scanBoot(page);
  await finish(page);
  await page.getByRole("radio", { name: "Largest files" }).click();
  const largest = page.getByRole("table", { name: "Largest files" });
  await largest.getByRole("button", { name: "Name" }).click();
  const trigger = largest.getByRole("button", {
    name: "Actions for census.parquet",
  });
  await trigger.focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
  const row = largest.getByRole("row").filter({ hasText: "census.parquet" });
  const top = await row.evaluate((el) => el.getBoundingClientRect().top);
  await page.keyboard.press("Enter");
  const show = page.getByRole("menuitem", { name: "Show in Contents" });
  await expect(show).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("row", { name: /^census.parquet,/ })
  ).toBeFocused();
  await expect(page.getByRole("heading", { name: "In data" })).toBeVisible();
  const back = page.getByRole("button", { name: "Back to Largest files" });
  await back.focus();
  await page.keyboard.press("Enter");
  await expect(row).toBeFocused();
  await expect(
    largest.getByRole("columnheader", { name: "Name" })
  ).toHaveAttribute("aria-sort", "ascending");
  expect(
    await row.evaluate((el) => el.getBoundingClientRect().top)
  ).toBeCloseTo(top, 0);
});

test("developer files keep the volume and active sort across a second scan", async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 1100, height: 1300 });
  await scanBoot(page);
  await finish(page);
  const tab = page.getByRole("radio", { name: "Developer files" });
  await tab.click();
  const table = page.getByRole("table", { name: "Developer files" });
  await table.getByRole("button", { name: "Location" }).click();
  await expect(
    table.getByRole("columnheader", { name: "Change" })
  ).toBeHidden();
  await page.getByRole("button", { name: "Scan again" }).click();
  await expect(page.getByText(/Scanning · about/)).toBeVisible();
  await expect(tab).toBeHidden();
  await page.clock.runFor(9000);
  await expect(tab).toBeChecked();
  await expect(
    table.getByRole("columnheader", { name: "Location" })
  ).toHaveAttribute("aria-sort", "ascending");
  await table.getByRole("button", { name: "Change" }).click();
  await expect(
    table.getByRole("columnheader", { name: "Change" })
  ).toHaveAttribute("aria-sort", "descending");
  await table.getByRole("button", { name: /statglass/ }).click();
  await expect(table.getByText("18.6 GB → 18.6 GB")).toBeVisible();
  await page.screenshot({
    path: `test-results/screens/developer-files-${info.project.name}.png`,
    fullPage: true,
  });
  await page.setViewportSize({ width: 760, height: 900 });
  await expect(
    table.getByRole("columnheader", { name: "Builds" })
  ).toBeHidden();
  await expect(
    table.getByText("Builds 17.2 GB · Dependencies 1.4 GB")
  ).toBeVisible();
  expect(
    await page.locator("main").evaluate((m) => m.scrollWidth - m.clientWidth)
  ).toBe(0);
});
