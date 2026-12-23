import { execFileSync } from "node:child_process";
import { defineConfig, devices } from "@playwright/test";

/**
 * Playwright E2E Test Configuration
 *
 * Functional cases run against a production build on the mock transport
 * (projects `chromium` and `webkit`). The few that need development React or a
 * dev-only page run against the Vite dev server (`chromium-dev`, `webkit-dev`;
 * DEV_SERVER_SPECS below). `make e2e-perf` measures its own production build
 * in target/perf-dist.
 * The packaged app's WKWebView is not reachable from Playwright
 * (tauri-driver/WebDriver does not support it on macOS); Rust integration
 * tests plus scripted manual checks cover that layer. E2E here is for
 * screenshots of each screen in both themes, contrast checks, and
 * cross-route flows.
 *
 * Run tests:
 *   bun run test:e2e
 *
 * Run tests with UI:
 *   bun run test:e2e:ui
 *
 * Ports. Every run starts its own servers on ports the OS hands out as free,
 * and never adopts a server that is already listening. `tauri dev` holds
 * 1420, and several worktrees may run e2e at once; with `reuseExistingServer`
 * Playwright would adopt whichever stale server was there and test the wrong
 * code.
 *
 * - Default: free ports per run, no reuse.
 * - PLAYWRIGHT_PORT=<n>, PLAYWRIGHT_DEV_PORT=<n>: fixed port for the production
 *   preview and the dev server, no reuse. If one is taken, Playwright fails
 *   fast with "is already used".
 * - PLAYWRIGHT_REUSE_SERVER=1: local opt-in to iterate against a dev server
 *   you started yourself (PLAYWRIGHT_PORT, default 5173). Every project then
 *   uses it. It must be running with VITE_TRANSPORT=mock.
 */
const REUSE_SERVER = process.env.PLAYWRIGHT_REUSE_SERVER === "1";
const PERFORMANCE = process.env.PLAYWRIGHT_PERFORMANCE === "1";

if (PERFORMANCE && REUSE_SERVER)
  throw new Error("Performance gates must start their own production preview");

// A bare listen(0) binds the dual-stack wildcard, which covers both 127.0.0.1
// and ::1 where Vite's "localhost" may land.
const FREE_PORT_SCRIPT = `
const net = require("net");
const s = net.createServer();
s.on("error", (e) => { throw e; });
s.listen(0, () => { process.stdout.write(String(s.address().port)); s.close(); });
`;

function resolvePort(fixed: string | undefined, runKey: string): number {
  if (fixed) return Number(fixed);
  // The config is evaluated again in every worker process. Workers inherit the
  // runner's env, so the port picked here is stored there and reused rather
  // than picked again.
  if (!process.env[runKey]) {
    process.env[runKey] = execFileSync(
      process.execPath,
      ["-e", FREE_PORT_SCRIPT],
      { encoding: "utf8" }
    ).trim();
  }
  const port = Number(process.env[runKey]);
  if (!Number.isInteger(port) || port <= 0) {
    throw new Error(
      `playwright.config: bad ${runKey} "${process.env[runKey]}"`
    );
  }
  return port;
}

const PORT = resolvePort(
  process.env.PLAYWRIGHT_PORT ?? (REUSE_SERVER ? "5173" : undefined),
  "PLAYWRIGHT_RUN_PORT"
);
const DEV_PORT = REUSE_SERVER
  ? PORT
  : resolvePort(process.env.PLAYWRIGHT_DEV_PORT, "PLAYWRIGHT_RUN_DEV_PORT");
const BASE_URL = `http://localhost:${PORT}`;
const DEV_URL = `http://localhost:${DEV_PORT}`;

const PERFORMANCE_SPEC = "**/perf-gate.spec.ts";

/**
 * Specs that only work on the dev server: the gallery is a dev-only route,
 * tick-scroll and popover-render-counts open fixture pages the build doesn't
 * contain (and production React never calls `Profiler`).
 */
const DEV_SERVER_SPECS = [
  "**/gallery.spec.ts",
  "**/popover-render-counts.spec.ts",
  "**/tick-scroll.spec.ts",
];

/**
 * Looks for the warnings only development React prints. They don't depend on
 * the engine, so Chromium alone runs it.
 */
const DEV_WARNINGS_SPEC = "**/dev-warnings.spec.ts";

const CHROMIUM = devices["Desktop Chrome"];
// The app ships in WKWebView; WebKit is the closer engine for screenshot
// comparison.
const WEBKIT = devices["Desktop Safari"];

function functionalProjects() {
  return [
    { name: "chromium", use: CHROMIUM },
    { name: "webkit", use: WEBKIT },
  ].flatMap(({ name, use }) => [
    {
      name,
      testIgnore: [PERFORMANCE_SPEC, DEV_WARNINGS_SPEC, ...DEV_SERVER_SPECS],
      use: { ...use, baseURL: BASE_URL },
    },
    {
      name: `${name}-dev`,
      testMatch:
        name === "chromium"
          ? [DEV_WARNINGS_SPEC, ...DEV_SERVER_SPECS]
          : DEV_SERVER_SPECS,
      use: { ...use, baseURL: DEV_URL },
    },
  ]);
}

/** Builds into `outDir` and serves that build, so `dist/` stays Tauri's. */
function productionServer(outDir: string) {
  return {
    command: `bunx vite build --outDir ${outDir} && bunx vite preview --outDir ${outDir} --port ${PORT} --strictPort`,
    url: BASE_URL,
  };
}

function webServers() {
  const dev = {
    command: `bun run dev:fast --port ${DEV_PORT} --strictPort`,
    url: DEV_URL,
  };
  if (REUSE_SERVER) return [dev];
  if (PERFORMANCE) return [productionServer("target/perf-dist")];
  return [productionServer("target/e2e-dist"), dev];
}

export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  // A retry hides a race until a slower host. Fix the cause instead.
  retries: 0,
  // One browser per core oversubscribes, and screenshot specs are sensitive
  // to a starved renderer. Half the cores locally, two on CI.
  workers: PERFORMANCE ? 1 : process.env.CI ? 2 : "50%",
  // "line" makes failures visible on stdout (agents read that); html's open
  // default is "on-failure", which would block a headless run on a report
  // server, so keep it "never".
  reporter: [["line"], ["html", { open: "never" }]],
  timeout: 30000,
  globalTimeout: process.env.CI ? 10 * 60 * 1000 : 0,

  use: {
    // Motion specs opt back in; the performance gate measures real motion.
    reducedMotion: PERFORMANCE ? "no-preference" : "reduce",
    trace: process.env.CI ? "retain-on-failure" : "off",
    screenshot: "only-on-failure",
  },

  projects: PERFORMANCE
    ? [
        {
          name: "chromium",
          testMatch: PERFORMANCE_SPEC,
          use: { ...CHROMIUM, baseURL: BASE_URL },
        },
      ]
    : functionalProjects(),

  webServer: webServers().map((server) => ({
    ...server,
    reuseExistingServer: REUSE_SERVER,
    timeout: 120000,
    stdout: "pipe" as const,
    stderr: "pipe" as const,
    env: {
      ...process.env,
      // Tells the app to build the mock transport instead of the Tauri
      // Channel one. Vite bakes import.meta.env at build and server start.
      VITE_TRANSPORT: "mock",
    },
  })),
});
