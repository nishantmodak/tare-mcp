import { spawnSync } from "node:child_process";
import { mkdir, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, it } from "vitest";
import { baseReport } from "./fixtures/diffReportFixtures.js";
import { readMaybe, tempDir } from "./testUtils.js";

const root = path.resolve(import.meta.dirname, "../..");

async function check(cwd: string, inputs: Record<string, string>) {
  const output = path.join(cwd, "outputs");
  const summary = path.join(cwd, "summary");
  const result = spawnSync("bash", [path.join(root, ".github/check.sh")], {
    cwd,
    encoding: "utf8",
    env: {
      PATH: process.env.PATH,
      HOME: cwd,
      GITHUB_ACTION_PATH: root,
      GITHUB_STEP_SUMMARY: summary,
      GITHUB_OUTPUT: output,
      RUNNER_TEMP: cwd,
      TOKENIZER: "openai",
      TIMEOUT_MS: "5000",
      COMPARE: "true",
      LIVE: "false",
      EXPLAIN: "false",
      STANDARD: "standard report.json",
      CODE_MODE: "code.json",
      ...inputs
    }
  });
  const outputs = (await readMaybe(output)) ?? "";
  const file = outputs.match(/^report=(.+)$/m)?.[1];
  return {
    ...result,
    outputs,
    summary: await readMaybe(summary),
    report: file && JSON.parse((await readMaybe(file))!)
  };
}

it("compares saved live reports, including equality and a variant over budget", async () => {
  const tmp = await tempDir();
  try {
    const variant = baseReport();
    variant.servers[0].estimatedTokens.openaiCl100k += 180;
    variant.summary.estimatedTokens.openaiCl100k += 180;
    await writeFile(path.join(tmp.path, "standard report.json"), JSON.stringify(baseReport()));
    await writeFile(path.join(tmp.path, "code.json"), JSON.stringify(variant));
    const result = await check(tmp.path, { BUDGET: "1800" });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("::error::Code mode: Over budget");
    expect(result.report.passed).toBe(false);
    expect(result.summary).toBe(result.stdout);
    expect(result.summary).toContain("OpenAI cl100k");
    expect(result.summary).toContain("| Standard | 3 | 1,800 | baseline | OK |");
    expect(result.summary).toContain("| Code mode | 3 | 1,980 | +180 (+10%) | Over budget |");
    expect(result.outputs).toContain("tokens=1800\n");
  } finally {
    await tmp.cleanup();
  }
}, 15000);

it("withholds tokens and private diagnostics on incomplete comparisons", async () => {
  const tmp = await tempDir();
  try {
    const variant = baseReport();
    variant.warnings.push("sensitive\n::warning::private");
    await writeFile(path.join(tmp.path, "standard report.json"), JSON.stringify(baseReport()));
    await writeFile(path.join(tmp.path, "code.json"), JSON.stringify(variant));
    const result = await check(tmp.path, {});
    expect(result.status).toBe(1);
    expect(result.report.profiles[1]).toMatchObject({ tokens: null, delta: null });
    expect(result.summary).toContain("| Code mode | 3 | — | — | Incomplete");
    expect(result.outputs).not.toContain("tokens=");
    expect(result.stdout + result.stderr).not.toMatch(/sensitive|private|search_code/);
  } finally {
    await tmp.cleanup();
  }
}, 15000);

it("does not launch MCP configs without explicit live opt-in", async () => {
  const tmp = await tempDir();
  try {
    const config = JSON.stringify({ mcpServers: { example: { command: "missing-mcp" } } });
    await writeFile(path.join(tmp.path, "standard report.json"), config);
    await writeFile(path.join(tmp.path, "code.json"), config);
    const result = await check(tmp.path, {});
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Use --live");
    expect(result.stderr).not.toContain("Inspecting");
    expect(result.outputs).toBe("");
  } finally {
    await tmp.cleanup();
  }
}, 15000);

it("rejects conflicting modes and escaped paths before running any command", async () => {
  const tmp = await tempDir();
  try {
    const project = path.join(tmp.path, "project");
    await mkdir(project);
    await writeFile(path.join(project, "standard report.json"), "{}");
    await writeFile(path.join(tmp.path, "outside.json"), "{}");
    await symlink("../outside.json", path.join(project, "code.json"));
    for (const [inputs, error] of [
      [{ COMPARE: "false" }, "require compare"],
      [{ COMPARE: "yes" }, "compare must"],
      [{ LIVE: "yes" }, "live must"],
      [{ STANDARD: "" }, "requires standard"],
      [{ CODE_MODE: "" }, "requires standard"],
      [{ EXPLAIN: "true" }, "cannot use"],
      [{ BADGE: "badge.svg" }, "cannot use"],
      [{ BASELINE: "base.json" }, "cannot use"],
      [{ MAX_TOOLS: "0" }, "cannot use"],
      [{ LIVE: "true" }, "inside working-directory"],
      [{ CODE_MODE: "../outside.json" }, "inside working-directory"]
    ] as const) {
      const result = await check(project, inputs);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(error);
      expect(result.outputs).toBe("");
    }
  } finally {
    await tmp.cleanup();
  }
});
