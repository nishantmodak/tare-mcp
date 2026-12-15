import { spawn } from "node:child_process";
import { stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { TareDiffReport } from "../diff/diffTypes.js";
import { baseReport, headReport } from "./fixtures/diffReportFixtures.js";
import { tempDir } from "./testUtils.js";

type CliResult = {
  code: number;
  stdout: string;
  stderr: string;
};

describe("tare-mcp diff CLI", () => {
  it("keeps existing root and diff CLI commands wired", async () => {
    const rootHelp = await runCli(["--help"]);
    const diffHelp = await runCli(["diff", "--help"]);

    expect(rootHelp.code).toBe(0);
    expect(rootHelp.stdout).toContain("Usage: tare-mcp [options]");
    expect(rootHelp.stdout).toContain("diff");
    expect(diffHelp.code).toBe(0);
    expect(diffHelp.stdout).toContain("Usage: tare-mcp diff [options]");
    expect(diffHelp.stdout).toContain("--max-token-increase");
  });

  it("outputs pure JSON and exits 1 when thresholds fail", async () => {
    const dir = await tempDir();
    try {
      const basePath = path.join(dir.path, "base.json");
      const headPath = path.join(dir.path, "head.json");
      await writeFile(basePath, JSON.stringify(baseReport()), "utf8");
      await writeFile(headPath, JSON.stringify(headReport()), "utf8");

      const result = await runCli([
        "diff",
        "--strict",
        "--base",
        basePath,
        "--head",
        headPath,
        "--json",
        "--max-token-increase",
        "1000"
      ]);
      const parsed = JSON.parse(result.stdout) as TareDiffReport;

      expect(result.code).toBe(1);
      expect(result.stderr).toBe("");
      expect(parsed.thresholds[0]).toMatchObject({
        flag: "--max-token-increase",
        actual: 1800,
        exceeded: true
      });
    } finally {
      await dir.cleanup();
    }
  });

  it("never claims no regression when an OpenAI-token threshold fails", async () => {
    const dir = await tempDir();
    try {
      const base = baseReport();
      const head = baseReport();
      head.summary.estimatedTokens.openaiCl100k += 100;
      const basePath = path.join(dir.path, "base.json");
      const headPath = path.join(dir.path, "head.json");
      await writeFile(basePath, JSON.stringify(base), "utf8");
      await writeFile(headPath, JSON.stringify(head), "utf8");

      const result = await runCli([
        "diff",
        "--base",
        basePath,
        "--head",
        headPath,
        "--json",
        "--tokenizer",
        "openai",
        "--max-token-increase",
        "50"
      ]);
      const parsed = JSON.parse(result.stdout) as TareDiffReport;

      expect(result.code).toBe(1);
      expect(parsed.thresholds[0]).toMatchObject({
        tokenizer: "openai",
        actual: 100,
        exceeded: true
      });
      expect(parsed.recommendations).toContainEqual({
        type: "budget",
        message: "Review the largest token increases before merging this MCP config change."
      });
      expect(parsed.recommendations.map((entry) => entry.message).join("\n")).not.toContain(
        "No MCP context regression"
      );
    } finally {
      await dir.cleanup();
    }
  });

  it.each(["base", "head"])("rejects an incomplete %s report only with --strict", async (side) => {
    const dir = await tempDir();
    try {
      const basePath = path.join(dir.path, "base.json");
      const headPath = path.join(dir.path, "head.json");
      const incomplete = baseReport();
      incomplete.servers[0].inspectionMode = "fallback-static-insufficient";
      incomplete.summary.insufficientServers = 1;
      await writeFile(basePath, JSON.stringify(side === "base" ? incomplete : baseReport()));
      await writeFile(headPath, JSON.stringify(side === "head" ? incomplete : headReport()));
      const args = ["diff", basePath, headPath];
      const result = await runCli([...args, "--strict"]);
      expect(result.code).toBe(2);
      expect(result.stderr).toContain(`${side}.json failed --strict`);
      expect(result.stdout).toBe("");
      expect((await runCli(args)).code).toBe(0);
    } finally {
      await dir.cleanup();
    }
  });

  it("rejects contradictory saved totals before applying strict regression limits", async () => {
    const dir = await tempDir();
    try {
      const file = path.join(dir.path, "broken.json");
      const broken = baseReport();
      broken.summary.estimatedTokens.claude = 0;
      await writeFile(file, JSON.stringify(broken));
      const result = await runCli(["diff", "--strict", file, file, "--max-token-increase", "0"]);
      expect(result.code).toBe(2);
      expect(result.stderr).toContain("Inconsistent token totals");
    } finally {
      await dir.cleanup();
    }
  });

  it("keeps malformed baseline contents out of CI errors", async () => {
    const dir = await tempDir();
    try {
      const file = path.join(dir.path, "invalid.json");
      await writeFile(file, '{"description": private-value}');
      const result = await runCli(["diff", "--strict", file, file]);
      expect(result.code).toBe(2);
      expect(result.stderr).toContain("not valid JSON");
      expect(result.stderr).not.toContain("private-value");
    } finally {
      await dir.cleanup();
    }
  });

  it("exits 2 for invalid diff input", async () => {
    const result = await runCli([
      "diff",
      "/tmp/tare-missing-base.json",
      "/tmp/tare-missing-head.json"
    ]);

    expect(result.code).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("FAILED: invalid tare-mcp report.");
    expect(result.stderr).toContain("was not found");
  });
});

it("writes a private snapshot, replays a saved profile, and blocks a regression", async () => {
  const dir = await tempDir();
  try {
    const policy = {
      profiles: { standard: { config: "report.json", budget: 2400 } },
      regression: { maxTokenIncreasePercent: 1 }
    };
    const save = (name: string, value: unknown) =>
      writeFile(path.join(dir.path, name), JSON.stringify(value));
    await save("tare.config.json", policy);
    await save("report.json", baseReport());
    const check = (...args: string[]) => runCli(["check", "--json", ...args], dir.path);
    expect((await check()).stderr).toContain("require a baseline");
    expect((await check("--base-directory", ".")).stderr).toContain("separate checkout");
    expect((await check("--baseline=")).code).toBe(1);
    const first = await check("--snapshot", "snapshot.json");
    expect(first.code).toBe(0);
    expect(JSON.parse(first.stdout).warnings.join(" ")).toContain("not evaluated");
    expect((await stat(path.join(dir.path, "snapshot.json"))).mode & 0o777).toBe(0o600);
    await save("report.json", headReport());
    expect((await check("--snapshot", "snapshot.json")).code).toBe(1);
    const replay = await check("--baseline", "snapshot.json");
    expect(replay.code).toBe(1);
    expect(JSON.parse(replay.stdout).profiles[0]).toMatchObject({
      baseTokens: 2000,
      tokens: 3800,
      headroom: -1400,
      thresholds: [{ actual: 90, exceeded: true }]
    });
  } finally {
    await dir.cleanup();
  }
}, 20000);

it("renders an explained Markdown diff without publishing tool descriptions", async () => {
  const dir = await tempDir();
  try {
    await writeFile(path.join(dir.path, "a.json"), JSON.stringify(baseReport()));
    await writeFile(path.join(dir.path, "b.json"), JSON.stringify(headReport()));
    const result = await runCli(
      [
        "diff",
        "a.json",
        "b.json",
        "--explain",
        "--markdown",
        "--max-token-increase-percent",
        "89.99"
      ],
      dir.path
    );
    expect(result.code).toBe(1);
    expect(result.stdout).toContain("github.search_code");
    expect(result.stdout).toContain("Partial attribution");
    expect(result.stdout).not.toContain("Search code and files.");
  } finally {
    await dir.cleanup();
  }
});

it("rejects percentage growth from zero as invalid diff input", async () => {
  const dir = await tempDir();
  try {
    const empty = baseReport();
    empty.summary.estimatedTokens.claude = 0;
    await writeFile(path.join(dir.path, "a.json"), JSON.stringify(empty));
    await writeFile(path.join(dir.path, "b.json"), JSON.stringify(headReport()));
    const result = await runCli(
      ["diff", "a.json", "b.json", "--max-token-increase-percent", "5"],
      dir.path
    );
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("positive baseline");
  } finally {
    await dir.cleanup();
  }
});

function runCli(args: string[], cwd?: string): Promise<CliResult> {
  const cliPath = path.join(import.meta.dirname, "..", "cli.ts");
  const repoRoot = path.join(import.meta.dirname, "..", "..");
  const child = spawn(
    process.execPath,
    ["--import", import.meta.resolve("tsx"), cliPath, ...args],
    {
      cwd: cwd ?? repoRoot,
      env: { ...process.env, NO_COLOR: "1" },
      stdio: ["ignore", "pipe", "pipe"]
    }
  );

  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    stdout += chunk;
  });
  child.stderr.on("data", (chunk: string) => {
    stderr += chunk;
  });

  return new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (code) => {
      resolve({ code: code ?? -1, stdout, stderr });
    });
  });
}
