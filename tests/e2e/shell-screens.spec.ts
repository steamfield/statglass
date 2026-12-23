import { expect, type Page, test } from "@playwright/test";
import { shot } from "./helpers/shot";

/**
 * Popover, dashboard shell, Overview and the plan 4.17 states on the mock
 * transport, in both themes. Screenshots land in test-results/screens/ for
 * the visual review (verification.md); they are not
 * compared against a baseline.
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

const popoverViewport = (page: Page) =>
  page.locator("[data-radix-scroll-area-viewport]");

for (const theme of THEMES) {
  test(`popover (${theme}) default and scrolled`, async ({ page }) => {
    const errors = trackConsoleErrors(page);
    await page.setViewportSize({ width: 360, height: 760 });
    await page.goto(`/?window=popover&theme=${theme}&ticks=0`);
    await expect(page.getByText("Open dashboard")).toBeVisible();
    await expect(page.getByText("Battery", { exact: true })).toBeAttached();
    await shot(page, `popover-${theme}`, { waitForCharts: true });
    await popoverViewport(page).evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await expect(page.getByText("Battery", { exact: true })).toBeInViewport();
    await shot(page, `popover-${theme}-scrolled`, { waitForCharts: true });
    expect(errors).toEqual([]);
  });

  test(`overview (${theme})`, async ({ page }) => {
    const errors = trackConsoleErrors(page);
    await page.setViewportSize({ width: 1280, height: 833 });
    await page.goto(`/?window=dashboard&theme=${theme}&ticks=0`);
    await expect(
      page.getByRole("heading", { name: "Overview", exact: true })
    ).toBeVisible();
    // Process lists fill from the interest the page registers.
    await expect(
      page.getByRole("list", { name: "Top processes by CPU" })
    ).toContainText("Xcode");
    await expect(
      page.getByRole("main").getByRole("link", { name: "Battery", exact: true })
    ).toBeAttached();
    await expect(
      page.getByRole("img", { name: /^Battery charge/ })
    ).toBeAttached();
    await shot(page, `overview-${theme}`, { waitForCharts: true });
    expect(errors).toEqual([]);
  });
}

test("overview cards open their module page", async ({ page }) => {
  await page.goto("/?window=dashboard&ticks=0");
  await page
    .getByRole("link", { name: /^Memory/ })
    .last()
    .click();
  await expect(
    page.getByRole("heading", { name: "Memory", exact: true })
  ).toBeVisible();
});

test("a sidebar tab opens its page scrolled to the top", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 600 });
  await page.goto("/?window=dashboard&ticks=0");
  await expect(
    page.getByRole("list", { name: "Top processes by CPU" })
  ).toContainText("Xcode");
  const main = page.locator("main");
  await main.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  expect(await main.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  await page
    .getByRole("navigation")
    .getByRole("link", { name: /^Network/ })
    .click();
  // The page title, not any "Network" heading: Overview's Network card has
  // one too, which matched before navigation finished. The title and the
  // scroll reset land in the same commit, so one read is enough.
  await expect(
    page.getByRole("heading", { level: 1, name: "Network", exact: true })
  ).toBeVisible();
  expect(await main.evaluate((el) => el.scrollTop)).toBe(0);
});

test("unknown chip hides Power & Sensors and offers the sensor dump", async ({
  page,
}) => {
  const errors = trackConsoleErrors(page);
  await page.setViewportSize({ width: 1280, height: 1000 });
  await page.goto(
    "/?window=dashboard&theme=dark&ticks=0&scenario=unknown-chip"
  );
  await expect(page.getByText(/aren.t mapped for this chip/)).toBeVisible();
  await expect(
    page.getByRole("navigation").getByRole("link", { name: /Power/ })
  ).toHaveCount(0);
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          document
            .getAnimations()
            .filter(
              (animation) =>
                animation instanceof CSSAnimation &&
                animation.playState === "running"
            ).length
      )
    )
    .toBe(0);
  // WebKit can report a fractional transform for a frame after CSS animation ends.
  const noticeGap = () =>
    page
      .getByRole("button", { name: "Share sensor dump" })
      .evaluate((button) => {
        const notice = button.closest("p")?.parentElement;
        const previous = notice?.previousElementSibling;
        if (!notice || !previous)
          throw new Error("Missing notice or module grid");
        return (
          notice.getBoundingClientRect().top -
          previous.getBoundingClientRect().bottom
        );
      });
  await expect.poll(noticeGap).toBe(16);
  await page.getByRole("button", { name: "Share sensor dump" }).click();
  await expect(page.getByTestId("sensor-dump-json")).toContainText("model");
  await shot(page, "state-unknown-chip-dump", { waitForCharts: true });
  await page.keyboard.press("Escape");
  await shot(page, "state-unknown-chip", {
    fullPage: true,
    waitForCharts: true,
  });

  await page.setViewportSize({ width: 360, height: 760 });
  await page.goto("/?window=popover&theme=dark&ticks=0&scenario=unknown-chip");
  await expect(page.getByText("Open dashboard")).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Network", exact: true })
  ).toBeAttached();
  await expect(
    page.getByRole("heading", { name: "Power", exact: true })
  ).toHaveCount(0);
  await shot(page, "state-unknown-chip-popover", { waitForCharts: true });
  expect(errors).toEqual([]);
});

test("no battery and no fans", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 833 });
  await page.goto("/?window=dashboard&theme=dark&ticks=0&scenario=no-battery");
  await expect(page.getByText("Mac mini (M4 Pro)")).toBeVisible();
  await expect(
    page.getByRole("navigation").getByRole("link", { name: /Battery/ })
  ).toHaveCount(0);
  await expect(
    page.getByRole("main").getByRole("link", { name: "Battery", exact: true })
  ).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "Battery", exact: true })
  ).toHaveCount(0);
  await shot(page, "state-no-battery", { waitForCharts: true });

  await page.goto("/?window=dashboard&theme=dark&ticks=0&scenario=no-fans");
  await expect(page.getByText("Passive cooling")).toBeVisible();
  await shot(page, "state-no-fans", { waitForCharts: true });
});

test("paused and stale", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 833 });
  await page.goto("/?window=dashboard&theme=dark&ticks=0&scenario=paused");
  await expect(page.getByRole("main").getByText("Paused")).toBeVisible();
  await shot(page, "state-paused", { waitForCharts: true });

  const start = new Date("2026-11-10T12:00:00Z");
  // The clock can tick between install and pause.
  await page.clock.install({ time: start.getTime() - 60_000 });
  await page.clock.pauseAt(start);
  // The initial frame starts the watchdog. Step past three 1 s intervals.
  await page.goto("/?window=dashboard&theme=dark&ticks=0&scenario=stale");
  await expect(
    page.getByRole("main").getByText("Live", { exact: true })
  ).toBeVisible();
  await page.clock.runFor(3100);
  await expect(page.locator("main[data-stale]")).toBeVisible();
  await expect(page.getByText("Stale · no new data")).toBeVisible();
  await shot(page, "state-stale", { waitForCharts: true });

  await page.setViewportSize({ width: 360, height: 760 });
  await page.goto("/?window=popover&theme=dark&ticks=0&scenario=stale");
  await expect(
    page.getByRole("button", { name: "Open dashboard" })
  ).toBeVisible();
  await page.clock.runFor(3100);
  await expect(page.getByText("Stale", { exact: true })).toBeVisible();
  await shot(page, "state-stale-popover", { waitForCharts: true });
});

test("fixed-range Overview headers stay aligned at 300 px through live ticks", async ({
  page,
}) => {
  await page.clock.install();
  await page.setViewportSize({ width: 1200, height: 833 });
  await page.goto(
    "/?window=dashboard&theme=dark&chart_window=1h&scenario=network-rate-extremes"
  );
  await page.getByRole("button", { name: /^Time range:/ }).click();
  await page.getByRole("radio", { name: "Date range", exact: true }).click();
  await page
    .getByRole("textbox", { name: "From", exact: true })
    .fill("2026-11-06 12:00");
  await page
    .getByRole("textbox", { name: "To", exact: true })
    .fill("2026-11-06 13:00");
  await page.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(
    page.getByRole("img", { name: /^CPU total and system, selected dates/ })
  ).toBeVisible();
  await expect(
    page.getByText("Loading chart history…", { exact: true })
  ).toHaveCount(0);
  // Read each sample before the next tick can replace its network rate.
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1000);
  const network = page
    .getByRole("main")
    .getByRole("link", { name: "Network", exact: true });
  const position = () =>
    network
      .getByRole("img")
      .evaluate((chart) => chart.getBoundingClientRect().top);
  const top = await position();
  const headlines = () =>
    page.locator("main a header").evaluateAll((headers) =>
      headers.map((header) => ({
        height: header.getBoundingClientRect().height,
        overflow: header.scrollWidth > header.clientWidth,
        text: header.textContent,
      }))
    );
  const observed = new Set<string>();
  for (let tick = 0; tick < 16; tick++) {
    await page.clock.runFor(1000);
    const networkText = (await network.textContent()) ?? "";
    if (networkText.includes("↑ 0 B/s ↓ 0 B/s")) observed.add("zero");
    if (networkText.includes("GB/s")) observed.add("large");
    if (networkText.includes("↑ — ↓ —")) observed.add("missing");
    expect(await position()).toBe(top);
    const readings = await headlines();
    expect(readings).toHaveLength(7);
    expect(new Set(readings.map((reading) => reading.height)).size).toBe(1);
    for (const reading of readings) {
      expect(reading.text).toMatch(/ now$/);
      expect(reading.overflow, reading.text ?? "").toBe(false);
    }
  }
  expect([...observed].sort()).toEqual(["large", "missing", "zero"]);
});

test("returning from a module restores the Overview position", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1080, height: 580 });
  await page.goto("/?window=dashboard&route=/dashboard/overview&ticks=0");
  const main = page.locator("main");
  const network = main.getByRole("link", { name: /^Network/ });
  await expect(
    page.getByRole("list", { name: "Top processes by CPU" })
  ).toContainText("Xcode");
  await network.evaluate((el) => el.scrollIntoView({ block: "center" }));
  const before = await main.evaluate((el) => el.scrollTop);
  expect(before).toBeGreaterThan(0);
  await network.click();
  await expect(
    main.getByRole("heading", { level: 1, name: "Network" })
  ).toBeVisible();
  await page
    .getByRole("navigation")
    .getByRole("link", { name: /^Overview/ })
    .click();
  await expect(network).toBeVisible();
  await expect.poll(() => main.evaluate((el) => el.scrollTop)).toBe(before);
});

test("Overview remembers the vertical position across machine changes", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1080, height: 580 });
  await page.goto("/?route=/dashboard/overview&scenario=hosts-many&ticks=0");
  const trigger = page.getByRole("combobox", { name: "Selected machine" });
  const main = page.locator("main");
  await expect(
    page.getByRole("list", { name: "Top processes by CPU" })
  ).toContainText("Xcode");
  await main.evaluate((el) => {
    el.scrollTop = 640;
  });
  await trigger.click();
  await page.getByRole("option", { name: "worker-8", exact: true }).click();
  await expect(trigger).toContainText("worker-8");
  expect(await main.evaluate((el) => el.scrollTop)).toBe(0);
  await trigger.click();
  await page.getByRole("option", { name: "This Mac", exact: true }).click();
  await expect(trigger).toContainText("This Mac");
  await expect.poll(() => main.evaluate((el) => el.scrollTop)).toBe(640);
});
