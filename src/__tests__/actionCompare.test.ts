import { spawnSync } from "node:child_process";
import { copyFile, mkdir, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, it } from "vitest";
import { baseReport } from "./fixtures/diffReportFixtures.js";
import { fixturePath, readMaybe, tempDir } from "./testUtils.js";

const root = path.resolve(import.meta.dirname, "../..");

async function check(cwd: string, inputs: Record<string, string>) {
  const output = path.join(cwd, "outputs");
  const summary = path.join(cwd, "summary");
  const result = spawnSync("bash", [path.join(root, ".github/check.sh")], {
    cwd,
    encoding: "utf8",
    timeout: 12000,
    env: {
      PATH: process.env.PATH,
      HOME: cwd,
      GITHUB_ACTION_PATH: root,
      GITHUB_STEP_SUMMARY: summary,
      GITHUB_OUTPUT: output,
      RUNNER_TEMP: cwd,
      TARE_INPUT_TOKENIZER: "openai",
      TARE_INPUT_TIMEOUT_MS: "5000",
      TARE_INPUT_COMPARE: "true",
      TARE_INPUT_LIVE: "false",
      TARE_INPUT_EXPLAIN: "false",
      TARE_INPUT_STANDARD: "standard report.json",
      TARE_INPUT_CODE_MODE: "code.json",
      ...Object.fromEntries(
        Object.entries(inputs).map(([key, value]) => [`TARE_INPUT_${key}`, value])
      )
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

it("checks a released snapshot and limits the PR comment to the public comparison", async () => {
  const tmp = await tempDir();
  try {
    const folder = path.join(root, "scripts/compatibility");
    for (const name of ["0.8.0.snapshot.json", "0.9.0.report.json", "tare.config.json"]) {
      await copyFile(path.join(folder, name), path.join(tmp.path, name));
    }
    const result = await check(tmp.path, {
      COMPARE: "false",
      STANDARD: "",
      CODE_MODE: "",
      TOKENIZER: "claude",
      CONFIG: "tare.config.json",
      BASELINE: "0.8.0.snapshot.json",
      EXPLAIN: "true",
      COMMENT: "true"
    });
    expect(result.status, result.stderr).toBe(0);
    expect(result.report.profiles[0]).toMatchObject({
      baseTokens: 159,
      tokens: 169,
      revisionDelta: 10,
      headroom: 0,
      passed: true
    });
    expect(result.outputs).toContain("tokens=169\n");
    const comment = JSON.parse(result.outputs.match(/^comment-data=(.+)$/m)![1]);
    expect(comment.profiles[0]).toMatchObject({
      base: 159,
      tokens: 169,
      budget: 169,
      failed: false
    });
    expect(comment.profiles[0].changes[0].path).toBe("/inputSchema/properties/cursor/description");
    expect(result.outputs + result.stdout + result.stderr).not.toMatch(
      /Use the cursor|toolPassage|clientContexts/
    );
  } finally {
    await tmp.cleanup();
  }
}, 15000);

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

it("requires explicit live opt-in and keeps config identifiers out of logs", async () => {
  const tmp = await tempDir();
  try {
    const marker = path.join(tmp.path, "server.pid");
    const config = JSON.stringify({
      mcpServers: {
        "private-server": {
          command: process.execPath,
          args: [fixturePath("fakeStdioServer.mjs")],
          env: { FAKE_MCP_PID_FILE: marker }
        }
      }
    });
    await writeFile(path.join(tmp.path, "standard report.json"), config);
    await writeFile(path.join(tmp.path, "code.json"), config);
    const result = await check(tmp.path, {});
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Use --live");
    expect(result.stderr).not.toContain("standard report.json");
    expect(await readMaybe(marker)).toBeUndefined();
    expect(result.outputs).toBe("");
    const live = await check(tmp.path, { LIVE: "true" });
    expect(live.status).toBe(0);
    expect(await readMaybe(marker)).toMatch(/^\d+$/);
    expect(live.report.passed).toBe(true);
    expect(live.stdout + live.stderr).not.toContain("private-server");
  } finally {
    await tmp.cleanup();
  }
}, 30000);

it("rejects conflicting modes and escaped paths before running any command", async () => {
  const tmp = await tempDir();
  try {
    const project = path.join(tmp.path, "project");
    await mkdir(project);
    await writeFile(path.join(project, "standard report.json"), "{}");
    await writeFile(path.join(tmp.path, "outside.json"), "{}");
    await symlink("../outside.json", path.join(project, "code.json"));
    await writeFile(path.join(project, "invalid\nname"), "{}");
    await symlink("invalid\nname", path.join(project, "alias.json"));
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
      [{ CODE_MODE: "alias.json" }, "inside working-directory"],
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
