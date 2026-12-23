import { expect, type Page, test } from "@playwright/test";
import { reviewScreens, shot } from "./helpers/shot";
import { chooseTimelinePreset } from "./helpers/timeline";

/**
 * The Timeline's 30-day heatmap and Export CSV (plan v1.1 phases 1.1-B and
 * 1.1-C) on the mock transport. The
 * screenshots land in test-results/screens/ for the visual review; they are
 * not compared against a baseline.
 */
const THEMES = ["light", "dark"] as const;
const NOW = new Date(2026, 9, 4, 22, 40);

function trackConsoleErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text());
  });
  page.on("pageerror", (err) => errors.push(err.message));
  return errors;
}

const pad = (n: number) => String(n).padStart(2, "0");

/** Local `h:m` on the day `n` days before the fixture date. */
function daysAgo(n: number, h: number, m = 0): Date {
  return new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate() - n, h, m);
}

const dateStamp = (d: Date) =>
  `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
const header = (page: Page) =>
  page.getByRole("heading", { name: "Timeline", exact: true }).locator("..");

async function openTimeline(page: Page, theme: string) {
  await page.clock.setFixedTime(NOW);
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.goto(
    `/?window=dashboard&route=/dashboard/timeline&theme=${theme}&ticks=0`
  );
  await expect(page.getByRole("heading", { name: "Timeline" })).toBeVisible();
}

async function open(page: Page, theme: string) {
  await openTimeline(page, theme);
  await chooseTimelinePreset(page, "Last 1 day");
  const card = page.getByRole("region", { name: "Last 30 days, by hour" });
  await expect(card.getByRole("gridcell")).toHaveCount(720);
  await expect(
    card.getByRole("gridcell", { name: /average CPU \d+%$/ }).first()
  ).toBeAttached();
  return card;
}

/** Canvas pixels with any paint: the cells were drawn, not just laid out. */
async function paintedPixels(page: Page): Promise<number> {
  return page.locator("[data-heatmap-canvas]").evaluate((c) => {
    const canvas = c as HTMLCanvasElement;
    const ctx = canvas.getContext("2d");
    if (!ctx) return 0;
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    let n = 0;
    for (let i = 3; i < data.length; i += 4) if ((data[i] ?? 0) > 0) n++;
    return n;
  });
}

for (const theme of THEMES) {
  test.describe(`timeline heatmap (${theme})`, () => {
    test("draws 30 days by hour and switches to temperature", async ({
      page,
    }) => {
      const errors = trackConsoleErrors(page);
      const card = await open(page, theme);
      await expect(card.getByRole("heading")).toHaveText(
        "Last 30 days, by hour"
      );
      await expect(card.getByRole("row")).toHaveCount(30);
      await expect(
        card.getByRole("gridcell", { name: /no samples$/ }).first()
      ).toBeAttached();
      await expect(card.getByText("0%", { exact: true })).toBeVisible();
      await expect(card.getByText("80%+")).toBeVisible();
      await expect.poll(() => paintedPixels(page)).toBeGreaterThan(10_000);
      await card.scrollIntoViewIfNeeded();
      await shot(page, `timeline-heatmap-${theme}`, { fullPage: true });
      await shot(card, `timeline-heatmap-card-${theme}`);

      await card.getByRole("radio", { name: "Temperature" }).click();
      await expect(
        card
          .getByRole("gridcell", { name: /average temperature \d+ °C$/ })
          .first()
      ).toBeAttached();
      await expect(card.getByText("90 °C+")).toBeVisible();
      await shot(card, `timeline-heatmap-temp-${theme}`);
      expect(errors).toEqual([]);
    });
    // The flows below do not depend on the theme; light only adds pictures.
    if (theme === "light" && !reviewScreens) return;

    test("a cell opens its hour; an old one opens 6 hours; Live returns", async ({
      page,
    }) => {
      const errors = trackConsoleErrors(page);
      const card = await open(page, theme);
      // Yesterday 14:00: within the minutes, so the hour itself.
      await card.locator('[data-cell="28-14"]').click();
      await expect(header(page)).toContainText("Recorded ·");
      await expect(header(page)).toContainText(
        `${dateStamp(daysAgo(1, 14))} to ${dateStamp(daysAgo(1, 15))}`
      );
      await expect(
        page.getByRole("button", { name: "Next range" })
      ).toBeVisible();
      await expect(page.locator("[data-lane-plot]")).toHaveCount(6);

      // Keyboard: the cell keeps focus; up 20 rows is 20 days further back.
      const cell = card.locator('[data-cell="28-14"]');
      await cell.focus();
      for (let i = 0; i < 20; i++) await page.keyboard.press("ArrowUp");
      await expect(card.locator('[data-cell="8-14"]')).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(header(page)).toContainText("Recorded ·");
      // 21 days back, centred on 14:00 to 15:00.
      await expect(header(page)).toContainText(
        `${dateStamp(daysAgo(21, 11, 30))} to ${dateStamp(daysAgo(21, 17, 30))}`
      );
      // Focus follows the view up to the Timeline.
      await expect(
        page.getByRole("heading", { name: "Timeline" })
      ).toBeFocused();
      // No preset is selected for the 6-hour window.
      await expect(page.getByRole("radio", { checked: true })).toHaveCount(1);
      const range = page.getByRole("radiogroup", { name: "Window" });
      await expect(range.getByRole("radio")).toHaveCount(2);
      await expect(range.getByRole("radio", { checked: true })).toHaveCount(0);
      await expect(range.locator("[data-state=on]")).toHaveCount(0);
      await shot(page, `timeline-6h-${theme}`);

      await page.getByRole("button", { name: "Live" }).click();
      await expect(header(page)).toContainText("Live ·");
      expect(errors).toEqual([]);
    });

    test("a 6h window stepped forward onto now follows Live at the same duration", async ({
      page,
    }) => {
      const errors = trackConsoleErrors(page);
      await openTimeline(page, theme);
      // The first six-hour step stays recorded. The second crosses into Live.
      const picker = page.getByRole("button", { name: /^Time range:/ });
      await picker.click();
      await page
        .getByRole("radio", { name: "Date range", exact: true })
        .click();
      const from = dateStamp(daysAgo(0, 9, 40));
      const to = dateStamp(daysAgo(0, 15, 40));
      await page.getByRole("textbox", { name: "From", exact: true }).fill(from);
      await page.getByRole("textbox", { name: "To", exact: true }).fill(to);
      await page.getByRole("button", { name: "Apply", exact: true }).click();
      await expect(picker).toBeFocused();
      await expect(header(page)).toContainText("Recorded ·");
      await expect(header(page)).toContainText(`${from} to ${to}`);
      const next = page.getByRole("button", { name: "Next range" });
      await next.click();
      await expect(header(page)).toContainText(
        `${to} to ${dateStamp(daysAgo(0, 21, 40))}`
      );
      await next.click();
      await expect(next).toBeHidden();
      await expect(header(page)).toContainText("Live ·");
      await expect(
        page.getByRole("button", { name: "Time range: 6h" })
      ).toBeVisible();
      expect(errors).toEqual([]);
    });

    test("Export CSV saves the visible range and says where", async ({
      page,
    }) => {
      const errors = trackConsoleErrors(page);
      await open(page, theme);
      const button = page.getByRole("button", { name: "Export CSV" });
      await expect(button).toBeVisible();
      await shot(page, `timeline-header-${theme}`, {
        clip: { x: 0, y: 0, width: 1280, height: 120 },
      });
      await button.click();
      await expect(
        page.getByText(
          /^Exported [\d,]+ rows.* to \/Users\/mock\/Downloads\/statglass-\d{4}-\d{2}-\d{2}-\d{4}-1d\.csv$/
        )
      ).toBeVisible();
      expect(errors).toEqual([]);
    });
  });
}
