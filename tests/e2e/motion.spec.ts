import { expect, type Locator, type Page, test } from "@playwright/test";
import { chartsReady } from "./helpers/charts-ready";

/**
 * One-shot motion (motion.md "Choreography") on the mock transport with the
 * tick stopped (`ticks=0`), so the only animations are the entrances:
 *
 * - a page's header and each card enter on load and again on navigation
 *   (`usePageEntrance`), and nothing is left running or stuck invisible;
 * - under reduced motion nothing animates and everything is visible at once;
 * - Low Power Mode engages Performance mode, which stops all motion.
 */

/**
 * Record CSS entrances and one-shot Web Animations (chart wipes, page
 * entrances) from page load on. Every page-entrance target is marked
 * `data-entered` so a test can find it after the animation ends. An entrance
 * started on an element that is still entering, or inside one that entered,
 * is recorded as `page-enter:double` or `page-enter:nested`.
 */
async function recordAnimations(page: Page) {
  await page.addInitScript(() => {
    const names: string[] = [];
    (window as unknown as { __anims: string[] }).__anims = names;
    document.addEventListener("animationstart", (e) => {
      names.push(e.animationName);
    });
    // Defined in the init script: Playwright serializes only this function.
    const notePageEnter = (el: Element) => {
      if (
        el
          .getAnimations()
          .some((a) => a.id === "page-enter" && a.playState === "running")
      )
        names.push("page-enter:double");
      if (el.parentElement?.closest("[data-entered]"))
        names.push("page-enter:nested");
      names.push("page-enter");
      el.setAttribute("data-entered", "");
    };
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (keyframes, options) {
      if (typeof options === "object" && options.id === "page-enter")
        notePageEnter(this);
      const animation = animate.call(this, keyframes, options);
      if (animation.id === "wipe" && this.hasAttribute("data-wipe")) {
        names.push("wipe");
        this.setAttribute(
          "data-wipes",
          String(Number(this.getAttribute("data-wipes") ?? 0) + 1)
        );
      }
      return animation;
    };
  });
}

const started = (page: Page) =>
  page.evaluate(() => (window as unknown as { __anims: string[] }).__anims);

/** Every element that enters with a page: its header, its cards, and anything marked entering. */
const entranceTargets = "main header, main [data-card], [data-entered]";

// Both find and read the elements in one step. `evaluateAll` finds them first, and one that
// leaves the page before the read has no opacity.
const sectionOpacities = (page: Page) =>
  page.evaluate(
    (targets) =>
      [...document.querySelectorAll(targets)].map(
        (el) => getComputedStyle(el).opacity
      ),
    entranceTargets
  );

const settledEntrance = (page: Page) =>
  page.evaluate(
    (targets) => ({
      running: document.getAnimations().filter((a) => a.playState === "running")
        .length,
      unsettled: [...document.querySelectorAll(targets)]
        .map((el) => getComputedStyle(el).opacity)
        .filter((opacity) => opacity !== "1"),
    }),
    entranceTargets
  );

/** Elements on screen that entered with their page (StrictMode calls twice). */
const entrances = (page: Page) =>
  page.evaluate(() => document.querySelectorAll("main [data-entered]").length);

/** Entrances that doubled up or started inside an element that entered. */
const misplaced = async (page: Page) =>
  (await started(page)).filter((n) => n.startsWith("page-enter:"));

const running = (page: Page) =>
  page.evaluate(
    () =>
      document.getAnimations().filter((a) => a.playState === "running").length
  );

/** All running motion except the explicitly bounded live-value transitions. */
const unexpectedRunning = (page: Page) =>
  page.evaluate(() => {
    const boundedTick = (effect: KeyframeEffect) => {
      const timing = effect.getTiming();
      return (
        timing.iterations === 1 &&
        typeof timing.duration === "number" &&
        Number.isFinite(timing.duration) &&
        timing.duration > 0 &&
        timing.duration <= 150
      );
    };
    const scrolls = (effect: KeyframeEffect, target: Element) => {
      const frames = effect.getKeyframes();
      // useTickScroll animates only the chart layer's translateX, for one tick token.
      return (
        target.matches("main div[class*='_layer_']") &&
        frames.length === 2 &&
        frames.every(
          (f) =>
            typeof f.transform === "string" &&
            /^translateX\(/.test(f.transform) &&
            Object.keys(f).every((key) =>
              [
                "transform",
                "offset",
                "computedOffset",
                "easing",
                "composite",
              ].includes(key)
            )
        )
      );
    };
    return document
      .getAnimations()
      .filter((a) => a.playState === "running")
      .filter((a) => {
        const effect = a.effect;
        if (
          !(effect instanceof KeyframeEffect) ||
          !(effect.target instanceof Element)
        )
          return true;
        const target = effect.target;
        if (!boundedTick(effect)) return true;
        if (!(a instanceof CSSTransition))
          return a instanceof CSSAnimation || !scrolls(effect, target);
        const declared = getComputedStyle(target).transitionDuration.split(",");
        const ring =
          target.matches("main svg circle") &&
          target.classList.contains(
            "transition-[stroke-dashoffset,transform]"
          ) &&
          ["stroke-dashoffset", "transform"].includes(a.transitionProperty);
        const bar =
          target.matches("main span.origin-left.transition-transform") &&
          a.transitionProperty === "transform";
        return !(
          declared.every((value) => value.trim() === "0.15s") &&
          (ring || bar)
        );
      })
      .map((a) =>
        a instanceof CSSAnimation
          ? a.animationName
          : a instanceof CSSTransition
            ? a.transitionProperty
            : a.id || a.constructor.name
      );
  });

const openOverview = async (page: Page) => {
  await page.setViewportSize({ width: 1280, height: 833 });
  await page.goto("/?window=dashboard&theme=dark&ticks=0");
  await expect(
    page.getByRole("heading", { name: "Overview", exact: true })
  ).toBeVisible();
};

async function reverseRing(page: Page, duration: number | null = null) {
  await openOverview(page);
  await page.locator("[data-sidebar-item][href='/dashboard/gpu']").click();
  await expect(
    page.getByRole("heading", { name: "GPU", exact: true })
  ).toBeVisible();
  await expect(
    page
      .locator("main circle.transition-\\[stroke-dashoffset\\,transform\\]")
      .first()
  ).toBeAttached();
  await chartsReady(page);
  await expect.poll(() => running(page), { timeout: 2000 }).toBe(0);
  const original = await page.evaluate(async (duration) => {
    const circle = Array.from(document.querySelectorAll("main circle")).find(
      (el) => el.classList.contains("transition-[stroke-dashoffset,transform]")
    );
    if (!(circle instanceof SVGElement)) throw new Error("No ring circle");
    circle.setAttribute("data-motion-test-ring", "");
    if (duration !== null) circle.style.transitionDuration = `${duration}ms`;
    const original = circle.getAttribute("stroke-dashoffset");
    if (original === null) throw new Error("No ring offset");
    circle.setAttribute("stroke-dashoffset", String(Number(original) + 50));
    getComputedStyle(circle).strokeDashoffset;
    const forward = circle
      .getAnimations()
      .find(
        (a) =>
          a instanceof CSSTransition &&
          a.transitionProperty === "stroke-dashoffset"
      );
    if (!forward) throw new Error("No forward transition");
    forward.pause();
    await forward.ready;
    forward.currentTime = 20;
    getComputedStyle(circle).strokeDashoffset;
    return original;
  }, duration);
  return page.evaluate(async (original) => {
    const circle = document.querySelector("[data-motion-test-ring]");
    if (!circle) throw new Error("No test ring");
    circle.setAttribute("stroke-dashoffset", original);
    getComputedStyle(circle).strokeDashoffset;
    const reversal = circle
      .getAnimations()
      .find(
        (a) =>
          a instanceof CSSTransition &&
          a.transitionProperty === "stroke-dashoffset"
      );
    if (!reversal) throw new Error("No reversal transition");
    // Keep genuine CSS shortening observable across separate browser calls.
    reversal.updatePlaybackRate(0);
    await reversal.ready;
    const duration = reversal.effect?.getTiming().duration;
    if (typeof duration !== "number") throw new Error("No reversal duration");
    return { duration, state: reversal.playState, rate: reversal.playbackRate };
  }, original);
}

test("live-motion validation accepts shortened reversals and rejects long transitions", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const reversal = await reverseRing(page);
  expect(reversal.state).toBe("running");
  expect(reversal.rate).toBe(0);
  expect(reversal.duration).toBeGreaterThan(0);
  expect(reversal.duration).toBeLessThan(150);
  expect(await unexpectedRunning(page)).toEqual([]);

  await page.evaluate(() => {
    const transition = document
      .querySelector("[data-motion-test-ring]")
      ?.getAnimations()
      .find((a) => a instanceof CSSTransition);
    if (!transition?.effect) throw new Error("No ring transition effect");
    transition.effect.updateTiming({ duration: 400 });
  });
  expect(await unexpectedRunning(page)).toContain("stroke-dashoffset");

  const longDeclared = await reverseRing(page, 400);
  expect(longDeclared.duration).toBeLessThan(150);
  expect(await unexpectedRunning(page)).toContain("stroke-dashoffset");

  await openOverview(page);
  await chartsReady(page);
  await expect.poll(() => running(page), { timeout: 2000 }).toBe(0);
  await page.evaluate(async () => {
    const layer = document.querySelector("main div[class*='_layer_']");
    if (!layer) throw new Error("No chart scroll layer");
    const scroll = layer.animate(
      [{ transform: "translateX(1%)" }, { transform: "translateX(0)" }],
      { duration: 150 }
    );
    scroll.updatePlaybackRate(0);
    await scroll.ready;
  });
  expect(await unexpectedRunning(page)).toEqual([]);
  await page.evaluate(() => {
    const scroll = document
      .querySelector("main div[class*='_layer_']")
      ?.getAnimations()[0];
    if (!scroll?.effect) throw new Error("No scroll animation");
    scroll.effect.updateTiming({ duration: 400 });
  });
  expect(await unexpectedRunning(page)).toContain("Animation");
});

test("live-motion validation rejects a page entrance", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await openOverview(page);
  await chartsReady(page);
  await expect.poll(() => running(page), { timeout: 2000 }).toBe(0);
  // Catch a real page entrance mid-flight on the next navigation.
  await page.locator("[data-sidebar-item][href='/dashboard/cpu']").click();
  await page.evaluate(async () => {
    for (let frame = 0; frame < 30; frame++) {
      const entrance = document
        .getAnimations()
        .find((a) => a.id === "page-enter" && a.playState === "running");
      if (entrance) {
        entrance.updatePlaybackRate(0);
        await entrance.ready;
        return;
      }
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
    throw new Error("No page entrance running");
  });
  expect(await unexpectedRunning(page)).toContain("page-enter");
});

test("Overview's header and cards enter, then settle with nothing running", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await recordAnimations(page);
  await openOverview(page);

  // The header, This Mac and the eight module cards at least.
  await expect.poll(() => entrances(page)).toBeGreaterThanOrEqual(10);
  await chartsReady(page);
  await expect
    .poll(() => settledEntrance(page), { timeout: 2000 })
    .toEqual({
      running: 0,
      unsettled: [],
    });
  expect(await misplaced(page)).toEqual([]);
});

test("navigating replays the page entrance and slides the sidebar pill", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await recordAnimations(page);
  await openOverview(page);
  await chartsReady(page);
  await expect.poll(() => running(page), { timeout: 2000 }).toBe(0);

  const pill = page.locator("[data-sidebar-pill]");
  const before = await pill.evaluate((el) => el.style.transform);

  await page.locator("[data-sidebar-item][href='/dashboard/cpu']").click();
  await expect(
    page.getByRole("heading", { name: "CPU", exact: true })
  ).toBeVisible();
  // CPU's header and its three cards replaced Overview's.
  await expect.poll(() => entrances(page)).toBe(4);
  await expect
    .poll(() => pill.evaluate((el) => el.style.transform))
    .not.toBe(before);
  // The first placement snaps with `transition: none`; it must hand the
  // transition back, or every later move would snap too.
  expect(
    await pill.evaluate((el) => getComputedStyle(el).transitionDuration)
  ).not.toBe("0s");
  await chartsReady(page);
  await expect
    .poll(() => settledEntrance(page), { timeout: 2000 })
    .toEqual({
      running: 0,
      unsettled: [],
    });
  expect(await misplaced(page)).toEqual([]);
});

test("live ticks never replay an entrance", async ({ page }) => {
  const start = new Date("2026-11-10T12:00:00Z");
  await page.clock.install({ time: start });
  await page.clock.pauseAt(start.getTime() + 1000);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await recordAnimations(page);
  await page.setViewportSize({ width: 1280, height: 833 });
  await page.goto("/?window=dashboard&theme=dark");
  await expect(
    page.getByRole("heading", { name: "Overview", exact: true })
  ).toBeVisible();
  await expect.poll(() => entrances(page)).toBeGreaterThan(0);

  const line = page
    .getByRole("img", { name: /^CPU total and system/ })
    .locator('[data-series="cpu.total"] [data-line]');
  // The entrance window closes at 800 ms. The first tick and earlier backfill
  // arrive at 1 s, so a chart wipe is still expected then.
  await page.clock.runFor(900);
  const beforeFirstTick = (await started(page)).length;
  await page.clock.runFor(200);
  await expect(line).toHaveAttribute("d", /\S/);
  await chartsReady(page);
  await expect
    .poll(() => unexpectedRunning(page), { timeout: 4000 })
    .toEqual([]);
  expect(await misplaced(page)).toEqual([]);
  const settled = await started(page);
  expect(
    settled.slice(beforeFirstTick).filter((name) => name === "page-enter")
  ).toEqual([]);

  // Verify each tick reaches the chart before checking for replayed entrances.
  for (let tick = 0; tick < 3; tick++) {
    const before = (await line.getAttribute("d")) ?? "";
    await page.clock.runFor(1000);
    await expect(line).not.toHaveAttribute("d", before);
  }
  expect(
    (await started(page))
      .slice(settled.length)
      .filter((n) => /page-enter|lift|fade|swap|wipe|sweep/.test(n))
  ).toEqual([]);
  expect(await unexpectedRunning(page)).toEqual([]);
  for (const opacity of await sectionOpacities(page)) expect(opacity).toBe("1");
});

test("reduced motion: nothing animates and every section is visible at once", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await recordAnimations(page);
  await openOverview(page);

  for (const opacity of await sectionOpacities(page)) expect(opacity).toBe("1");
  await page.locator("[data-sidebar-item][href='/dashboard/cpu']").click();
  await expect(
    page.getByRole("heading", { name: "CPU", exact: true })
  ).toBeVisible();
  for (const opacity of await sectionOpacities(page)) expect(opacity).toBe("1");
  expect(await started(page)).toEqual([]);
});

test("Low Power Mode engages Performance mode and stops all motion", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.setViewportSize({ width: 1280, height: 833 });
  await page.goto(
    "/?window=dashboard&theme=dark&ticks=0&scenario=low-power-mode"
  );
  await expect(
    page.getByRole("heading", { name: "Overview", exact: true })
  ).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("data-performance", "");
  const tokens = await page.evaluate(() => {
    const s = getComputedStyle(document.documentElement);
    // The build shortens "0ms" to "0s".
    const duration = (name: string) =>
      Number.parseFloat(s.getPropertyValue(name));
    return {
      tick: duration("--motion-tick"),
      count: duration("--motion-count"),
      enter: duration("--motion-enter"),
      page: duration("--motion-page"),
      crossfade: duration("--motion-crossfade"),
    };
  });
  expect(tokens).toEqual({
    tick: 0,
    count: 0,
    enter: 0,
    page: 0,
    crossfade: 0,
  });
});

test("each Overview card enters on its own, never through an animated ancestor", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await recordAnimations(page);
  await openOverview(page);
  const card = page
    .getByRole("main")
    .getByRole("link", { name: "CPU", exact: true });
  await expect(card).toHaveAttribute("data-entered", "");
  expect(
    await card.evaluate((card) => {
      const entered: string[] = [];
      for (
        let ancestor = card.parentElement;
        ancestor && ancestor.tagName !== "MAIN";
        ancestor = ancestor.parentElement
      )
        if (ancestor.hasAttribute("data-entered"))
          entered.push(ancestor.tagName);
      return entered;
    })
  ).toEqual([]);
  await expect(
    page
      .getByRole("heading", { name: "Overview", exact: true })
      .locator("xpath=ancestor::header")
  ).toHaveAttribute("data-entered", "");
  expect(
    await page
      .getByRole("region", { name: "This Mac" })
      .evaluate((el) => el.closest("[data-entered]") !== null)
  ).toBe(true);
});

/** The layer that uncovers a chart's data. */
const wiped = (chart: Locator) =>
  chart.locator("xpath=ancestor::*[@data-wipe]");

async function openLoadingCpu(page: Page, scenario = "default") {
  await page.clock.install({ time: new Date("2026-11-10T12:00:00Z") });
  await page.clock.pauseAt(new Date("2026-11-10T12:00:01Z"));
  await recordAnimations(page);
  await page.goto(
    `/?route=/dashboard/cpu&theme=dark&ticks=0&scenario=${scenario}`
  );
  await expect(
    page.getByRole("heading", { name: "CPU", exact: true })
  ).toBeVisible();
  await page.clock.runFor(100);
  await expect(page.locator("[data-chart-loading]")).toHaveCount(2);
  await expect(page.locator("path[data-line]")).toHaveCount(0);
  const heat = page.getByRole("img", { name: /^Per-core load/ });
  await expect(heat).toBeVisible();
  await expect(heat.locator("[data-gap]")).toHaveCount(0);
}

test("chart backfill sweeps the plot, uncovers the data once, then stops", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await openLoadingCpu(page);
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          document
            .getAnimations()
            .filter(
              (a) =>
                a.playState === "running" &&
                !(a instanceof CSSAnimation && /sweep/.test(a.animationName))
            ).length
      )
    )
    .toBe(0);
  const coreHeader = page.getByRole("heading", { name: /^Per-core load/ });
  const top = await coreHeader.evaluate((el) => el.getBoundingClientRect().top);
  await expect
    .poll(() =>
      page.evaluate(() =>
        document
          .getAnimations()
          .some(
            (a) =>
              a instanceof CSSAnimation &&
              /sweep/.test(a.animationName) &&
              a.playState === "running"
          )
      )
    )
    .toBe(true);
  await page.clock.runFor(1100);
  await chartsReady(page);
  const chart = page.getByRole("img", { name: /^CPU total and system/ });
  await expect(chart.locator("path[data-line]")).toHaveCount(2);
  await expect(wiped(chart)).toHaveAttribute("data-wipes", "1");
  await chartsReady(page);
  await expect.poll(() => running(page), { timeout: 2000 }).toBe(0);
  expect(
    await coreHeader.evaluate((el) => el.getBoundingClientRect().top)
  ).toBe(top);
  await page.clock.runFor(2000);
  await expect(wiped(chart)).toHaveAttribute("data-wipes", "1");
  const entrances = (await started(page)).filter((name) =>
    /sweep|wipe/.test(name)
  );
  await page.evaluate(() => {
    document.documentElement.dataset.navigationLoading = "false";
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (
            node instanceof Element &&
            (node.matches("[data-chart-loading]") ||
              node.querySelector("[data-chart-loading]"))
          ) {
            document.documentElement.dataset.navigationLoading = "true";
          }
        }
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
    document.addEventListener(
      "navigation-settled",
      () => observer.disconnect(),
      { once: true }
    );
  });
  await page.locator("[data-sidebar-item][href='/dashboard/gpu']").click();
  await expect(
    page.getByRole("heading", { name: "GPU", exact: true })
  ).toBeVisible();
  await page.clock.runFor(100);
  await chartsReady(page);
  await expect.poll(() => running(page), { timeout: 2000 }).toBe(0);
  await page.evaluate(() =>
    document.dispatchEvent(new Event("navigation-settled"))
  );
  await expect(page.locator("html")).toHaveAttribute(
    "data-navigation-loading",
    "false"
  );
  expect(
    (await started(page)).filter((name) => /sweep|wipe/.test(name))
  ).toEqual(entrances);
});

for (const mode of ["reduced motion", "Performance mode"] as const) {
  test(`chart backfill in ${mode} has no sweep or wipe`, async ({ page }) => {
    await page.emulateMedia({
      reducedMotion: mode === "reduced motion" ? "reduce" : "no-preference",
    });
    await openLoadingCpu(
      page,
      mode === "Performance mode" ? "performance-mode" : "default"
    );
    // Performance mode reaches the page with the stream's first status. On a
    // slow runner the sweep's 150 ms delay can end before that, so only what
    // starts once the mode is known counts. Reduced motion is known at load.
    if (mode === "Performance mode")
      await expect(page.locator("html")).toHaveAttribute(
        "data-performance",
        /.*/
      );
    const before = (await started(page)).length;
    await page.clock.runFor(1100);
    await chartsReady(page);
    await expect(
      page
        .getByRole("img", { name: /^CPU total and system/ })
        .locator("path[data-line]")
    ).toHaveCount(2);
    expect(
      (await started(page))
        .slice(mode === "Performance mode" ? before : 0)
        .filter((name) => /sweep|wipe/.test(name))
    ).toEqual([]);
    expect(
      await page.evaluate(() =>
        document
          .getAnimations()
          .some(
            (a) =>
              a.id === "wipe" ||
              (a instanceof CSSAnimation && /sweep/.test(a.animationName))
          )
      )
    ).toBe(false);
  });
}

test("turning Performance mode off after a wipe never replays chart entrances", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await openLoadingCpu(page);
  await page.clock.runFor(1600);
  await chartsReady(page);
  const chart = page.getByRole("img", { name: /^CPU total and system/ });
  await expect(wiped(chart)).toHaveAttribute("data-wipes", "1");
  await expect.poll(() => running(page), { timeout: 2000 }).toBe(0);
  // Exercise the window appearance attribute that native Low Power Mode toggles.
  await page.evaluate(() => {
    document.documentElement.dataset.performance = "";
  });
  await page.clock.runFor(100);
  const before = (await started(page)).filter((n) => /wipe/.test(n));
  await page.evaluate(() => {
    delete document.documentElement.dataset.performance;
  });
  await page.clock.runFor(100);
  expect((await started(page)).filter((n) => /wipe/.test(n))).toEqual(before);
  expect(
    await page.evaluate(() =>
      document
        .getAnimations()
        .some(
          (a) =>
            a.id === "wipe" ||
            (a instanceof CSSAnimation && /wipe/.test(a.animationName))
        )
    )
  ).toBe(false);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.clock.runFor(100);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.clock.runFor(100);
  expect((await started(page)).filter((n) => /wipe/.test(n))).toEqual(before);
});
