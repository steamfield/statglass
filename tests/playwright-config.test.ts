import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { expect, test } from "vitest";

interface ListedSuite {
  file: string;
  specs: { tests: { projectName: string }[] }[];
  suites?: ListedSuite[];
}

interface ListedConfig {
  workers: number;
  projects: { name: string; retries: number }[];
}

/** Each listing starts Playwright's CLI, about a second on an idle machine. */
const CLI_TIMEOUT_MS = 20_000;

function list({
  performance = false,
  projects = [],
}: {
  performance?: boolean;
  projects?: string[];
} = {}) {
  const report = JSON.parse(
    execFileSync(
      "bunx",
      [
        ...["playwright", "test", "--list", "--reporter=json"],
        ...projects.map((project) => `--project=${project}`),
      ],
      {
        cwd: process.cwd(),
        env: {
          ...process.env,
          PLAYWRIGHT_PERFORMANCE: performance ? "1" : "0",
          PLAYWRIGHT_REUSE_SERVER: "0",
        },
        encoding: "utf8",
      }
    )
  ) as { suites: ListedSuite[]; config: ListedConfig };
  const cases: { file: string; project: string }[] = [];
  const visit = (suite: ListedSuite) => {
    for (const spec of suite.specs)
      for (const item of spec.tests)
        cases.push({ file: suite.file, project: item.projectName });
    for (const child of suite.suites ?? []) visit(child);
  };
  for (const suite of report.suites) visit(suite);
  return { cases, config: report.config };
}

/** An inline list in the workflow, such as `shard: [1, 2, 3]`. */
function matrixList(workflow: string, key: string) {
  const items = new RegExp(`^ +${key}: \\[(.+)\\]$`, "m").exec(workflow)?.[1];
  if (!items) throw new Error(`ci.yml has no inline "${key}: [...]" list`);
  return items.split(", ");
}

const filesOf = (cases: { file: string; project: string }[], name: string) =>
  [
    ...new Set(
      cases.filter(({ project }) => project === name).map(({ file }) => file)
    ),
  ].sort();

test(
  "functional specs run once per engine, on the build or on the dev server",
  () => {
    const { cases, config } = list();
    const dev = [
      "gallery.spec.ts",
      "popover-render-counts.spec.ts",
      "tick-scroll.spec.ts",
    ];
    expect(filesOf(cases, "chromium-dev")).toEqual([
      "dev-warnings.spec.ts",
      ...dev,
    ]);
    expect(filesOf(cases, "webkit-dev")).toEqual(dev);
    const elsewhere = ["perf-gate.spec.ts", "dev-warnings.spec.ts", ...dev];
    const onBuild = readdirSync("tests/e2e")
      .filter((file) => file.endsWith(".spec.ts") && !elsewhere.includes(file))
      .sort();
    expect(filesOf(cases, "chromium")).toEqual(onBuild);
    expect(filesOf(cases, "webkit")).toEqual(onBuild);
    expect(config.projects.map(({ retries }) => retries)).toEqual([0, 0, 0, 0]);
  },
  CLI_TIMEOUT_MS
);

test(
  "the CI matrix runs every functional case",
  () => {
    const workflow = readFileSync(".github/workflows/ci.yml", "utf8");
    // The whole command, so an added filter can't drop cases unseen.
    const command =
      /^ +run: bun run test:e2e --project '\$\{\{ matrix\.project \}\}\*' --shard \$\{\{ matrix\.shard \}\}\/(\d+)$/m;
    const total = Number(command.exec(workflow)?.[1]);
    expect(total).toBeGreaterThan(0);
    const inCi = list({
      projects: matrixList(workflow, "project").map((name) => `${name}*`),
    });
    expect(inCi.cases).toEqual(list().cases);
    expect(matrixList(workflow, "shard").map(Number)).toEqual(
      Array.from({ length: total }, (_, i) => i + 1)
    );
  },
  2 * CLI_TIMEOUT_MS
);

test(
  "performance mode collects only Chromium performance cases",
  () => {
    const { cases, config } = list({ performance: true });
    expect(config.workers).toBe(1);
    expect(cases.length).toBeGreaterThan(0);
    expect(new Set(cases.map(({ project }) => project))).toEqual(
      new Set(["chromium"])
    );
    expect(filesOf(cases, "chromium")).toEqual(["perf-gate.spec.ts"]);
  },
  CLI_TIMEOUT_MS
);
