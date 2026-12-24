import { spawn } from "node:child_process";
import { mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { TareReport } from "../analysis/types.js";
import { fixturePath, readMaybe, tempDir } from "./testUtils.js";

type CliResult = {
  code: number;
  stdout: string;
  stderr: string;
};

describe("tare-mcp analyze CLI", () => {
  const live = { command: process.execPath, args: [fixturePath("fakeStdioServer.mjs")] };

  it("compares clients once, honors settings and keeps the catalog budget independent", async () => {
    const home = await tempDir();
    try {
      const secret = "private instruction text";
      await writeConfig(home.path, { live: { ...live, env: { FAKE_MCP_INSTRUCTIONS: secret } } });
      const r = await runCli(
        ["compare-clients", "--strict", "--json", "--budget", "1"],
        home.path,
        { CLAUDE_CODE_MAX_MCP_DESCRIPTION_LENGTH: "7" }
      );
      expect(r.code).toBe(1);
      const report = JSON.parse(r.stdout);
      expect(report.metadata.strictFailures).toEqual([]);
      expect(report.metadata.budgetExceeded).toBe(true);
      expect(report.servers[0].clientContexts).toHaveLength(4);
      expect(report.servers[0].clientContexts[2].initialInstructionLength).toBe(7);
      expect(r.stdout + r.stderr).not.toContain(secret);
      const explain = await runCli(
        ["explain", "--strict", "--client", "claude-code", "--claude-limit", "10"],
        home.path,
        { CLAUDE_CODE_MAX_MCP_DESCRIPTION_LENGTH: "7" }
      );
      expect(explain.code).toBe(0);
      expect(explain.stdout).toContain("Instructions 10 of 24");
      expect(explain.stdout).not.toContain("Codex");
      const offline = await runCli(["compare-clients", "--no-exec"], home.path);
      expect(offline.stdout).toContain("initial unknown");
    } finally {
      await home.cleanup();
    }
  }, 20000);

  it("keeps the provider delta independent of CLI budgets and badges", async () => {
    const home = await tempDir();
    try {
      await writeConfig(home.path, { live });
      const mock = path.join(home.path, "mock.mjs");
      await writeFile(
        mock,
        `globalThis.fetch = async (_url,init) => {
        const body=JSON.parse(init.body);
        if(body.model!=="demo-model") throw new Error("unexpected model");
        return Response.json({input_tokens:body.tools?50005:5});
      };`
      );
      const args = [
        "--count-model",
        "openai:demo-model",
        "--tokenizer",
        "o200k_base",
        "--budget",
        "40000",
        "--strict",
        "--json",
        "--badge",
        "badge.svg"
      ];
      const env = {
        NODE_OPTIONS: "--import=" + mock,
        OPENAI_API_KEY: "synthetic",
        TARE_CLAUDE_TOKENIZER: "local",
        TARE_DISABLE_OPENAI_TOKEN_API: "0"
      };
      const r = await runCli(args, home.path, env);
      expect(r.code, r.stderr).toBe(0);
      const report = JSON.parse(r.stdout);
      expect(report.modelCount.toolTokens).toBe(50000);
      expect(report.metadata.headroom).toBe(40000 - report.summary.estimatedTokens.openaiO200k);
      expect(await readFile(path.join(home.path, "badge.svg"), "utf8")).toContain("OpenAI o200k");
      expect(r.stdout).not.toContain("synthetic");
    } finally {
      await home.cleanup();
    }
  });
  it("rejects invalid client settings before launching servers", async () => {
    const home = await tempDir();
    try {
      const marker = path.join(home.path, "unexpected.pid");
      await writeConfig(home.path, { live: { ...live, env: { FAKE_MCP_PID_FILE: marker } } });
      for (const args of [
        ["--count-model", "unknown:model"],
        ["--count-model", "openai:model", "--no-exec"],
        ["--count-model", "openai:model", "--claude-tokenizer", "api"],
        ["explain", "--client", "bad"],
        ["compare-clients", "--claude-limit", "0"],
        ["explain", "--claude-limit", "20"],
        ["explain", "--client", "codex", "--claude-code-version", "2.1.290"]
      ]) {
        expect((await runCli(args, home.path)).code).toBe(1);
      }
      expect(await readMaybe(marker)).toBeUndefined();
    } finally {
      await home.cleanup();
    }
  }, 15000);

  it("only launches supplied configs with compare --live and ignores ambient config", async () => {
    const home = await tempDir();
    try {
      const marker = path.join(home.path, "unexpected.pid");
      const unexpected = { ...live, env: { FAKE_MCP_PID_FILE: marker } };
      await writeConfig(home.path, { unrelated: unexpected });
      await writeFile(path.join(home.path, "base.json"), JSON.stringify({ mcpServers: { live } }));
      await writeFile(
        path.join(home.path, "empty.json"),
        JSON.stringify({ mcpServers: { live: { ...live, args: [...live.args, "--empty"] } } })
      );
      const args = ["compare", "--standard", "base.json", "--read-only", "empty.json", "--json"];
      const offline = await runCli(args, home.path);
      expect(offline.code).toBe(1);
      expect(offline.stderr).toContain("Use --live");
      expect(offline.stderr).not.toContain("Inspecting");
      await writeFile(
        path.join(home.path, "malformed.json"),
        JSON.stringify({ mcpServers: { unexpected, malformed: { ...live, env: { BROKEN: 123 } } } })
      );
      const result = await runCli(
        [...args, "--strict", "--live", "--code-mode", "malformed.json"],
        home.path
      );
      expect(result.code).toBe(1);
      const { profiles } = JSON.parse(result.stdout);
      expect(profiles[0]).toMatchObject({ tools: 2, reason: null });
      expect(profiles[1]).toMatchObject({ tools: 0, delta: null, tokens: null });
      expect(profiles[2]).toMatchObject({
        tools: 0,
        delta: null,
        tokens: null,
        reason: expect.stringContaining("warnings")
      });
      expect(await readMaybe(marker)).toBeUndefined();
    } finally {
      await home.cleanup();
    }
  }, 15000);

  it.each(["--code-mode=", "--read-only=second.json", "--standard=second.json"])(
    "rejects a missing or repeated profile before inspecting files (%s)",
    async (flag) => {
      const result = await runCli(
        ["compare", "--live", "--standard", "std.json", "--read-only", "ro.json", flag],
        import.meta.dirname
      );
      expect(result.code).toBe(1);
      expect(result.stderr).toContain("one non-empty file");
    }
  );

  it("validates both checkouts before starting a configured MCP server", async () => {
    const dir = await tempDir();
    try {
      const marker = path.join(dir.path, "started");
      const valid = JSON.stringify({
        mcpServers: { live: { ...live, env: { FAKE_MCP_PID_FILE: marker } } }
      });
      await mkdir(path.join(dir.path, "base"));
      await writeFile(
        path.join(dir.path, "tare.config.json"),
        JSON.stringify({
          profiles: { standard: { config: "a.json" }, readOnly: { config: "b.json" } }
        })
      );
      for (const file of ["a.json", "base/a.json", "b.json", "base/b.json"])
        await writeFile(path.join(dir.path, file), valid);
      for (const file of ["b.json", "base/b.json"]) {
        await writeFile(path.join(dir.path, file), "{");
        const result = await runCli(["check", "--live", "--base-directory", "base"], dir.path);
        expect(result.code).toBe(1);
        expect(result.stderr).toContain("Invalid readOnly MCP config");
        expect(await readMaybe(marker)).toBeUndefined();
        await writeFile(path.join(dir.path, file), valid);
      }
    } finally {
      await dir.cleanup();
    }
  });

  it("highlights the real one-word edit across two live checkouts", async () => {
    const home = await tempDir();
    try {
      const base = path.join(home.path, "base");
      await mkdir(base);
      for (const cwd of [home.path, base]) {
        await symlink(fixturePath("elevenFields.mjs"), path.join(cwd, "server.mjs"));
        await writeConfig(cwd, { demo: { command: "node", args: ["server.mjs"] } });
        await writeFile(path.join(cwd, "suffix.txt"), cwd === base ? "" : " today");
      }
      await writeFile(
        path.join(home.path, "tare.config.json"),
        JSON.stringify({
          profiles: { standard: { config: ".mcp.json", regression: { maxTokenIncrease: 0 } } }
        })
      );
      const args = ["check", "--live", "--explain", "--base-directory", "base"];
      const result = await runCli([...args, "--json"], home.path);
      expect(result.code).toBe(1);
      const [row] = JSON.parse(result.stdout).profiles;
      expect(row).toMatchObject({ baseTokens: 437, tokens: 438, revisionDelta: 1 });
      expect(row.changes).toEqual([
        expect.objectContaining({ path: "/inputSchema/properties/field9/description", delta: 1 })
      ]);
      const markdown = await runCli(args, home.path);
      expect(markdown.stdout).toContain("/inputSchema/properties/field9/description");
      expect(markdown.stdout).not.toContain("/type");
    } finally {
      await home.cleanup();
    }
  }, 15000);

  it("records local provenance on disabled API counts while strict checks still fail", async () => {
    const dir = path.resolve(import.meta.dirname, "../../examples/live-stdio");
    const result = await runCli(["--strict", "--json", "--claude-tokenizer", "api"], dir, {
      TARE_DISABLE_ANTHROPIC_TOKEN_API: "1",
      TARE_CLAUDE_TOKENIZER: "api",
      ANTHROPIC_API_KEY: ""
    });
    expect(result.code).toBe(1);
    const report = JSON.parse(result.stdout);
    expect(report.summary.estimatedTokens.claude).toBe(339);
    expect(report.provenance.claude).toMatch(/^local-/);
    expect(report.warnings.join(" ")).toContain("TARE_DISABLE_ANTHROPIC_TOKEN_API");
  });

  it("preflights all project files before strict inspection starts a process", async () => {
    const home = await tempDir();
    try {
      const marker = path.join(home.path, "pid");
      await writeConfig(home.path, { local: { ...live, env: { FAKE_MCP_PID_FILE: marker } } });
      await writeFile(
        path.join(home.path, "mcp.json"),
        JSON.stringify({ servers: { local: live } })
      );
      const result = await runCli(["explain", "--strict", "--json"], home.path);
      expect(result.code).toBe(1);
      expect(JSON.parse(result.stdout).warnings[0]).toContain("Duplicate enabled server");
      expect(result.stderr).not.toContain("Inspecting");
      await expect(readFile(marker)).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await home.cleanup();
    }
  });

  it("compares snapshots offline and emits JSON on budget failure", async () => {
    const home = await tempDir();
    try {
      await writeFile(
        path.join(home.path, "snapshot.json"),
        JSON.stringify({ tools: [{ name: "read", inputSchema: { type: "object" } }] })
      );
      const args = ["compare", "--standard", "snapshot.json", "--code-mode", "snapshot.json"];
      const result = await runCli(
        ["--json", ...args, "--budget", "1", "--tokenizer", "openai"],
        home.path
      );
      expect(result.code).toBe(1);
      expect(JSON.parse(result.stdout)).toMatchObject({
        passed: false,
        tokenizer: "openai",
        profiles: [{ budgetExceeded: true }, { delta: 0 }]
      });
      const conflict = await runCli([...args, "--live", "--no-exec"], home.path);
      expect(conflict.code).toBe(1);
      expect(conflict.stderr).toContain("conflicts");
    } finally {
      await home.cleanup();
    }
  }, 10000);

  it("ranks tools and explains only the selected name in human output", async () => {
    const home = await tempDir();
    try {
      await writeConfig(home.path, { live });
      const ranked = await runCli(
        ["explain", "--strict", "--tokenizer", "openai", "--top", "1"],
        home.path
      );
      expect(ranked.code).toBe(0);
      expect(ranked.stdout).toContain("OpenAI cl100k");
      expect(ranked.stdout).toContain("Showing 1 of 2 tools");
      expect(ranked.stdout).toContain("Input schema");
      expect(ranked.stdout).toContain("/inputSchema/properties/");
      const selected = await runCli(["explain", "live.search_code", "--strict"], home.path);
      expect(selected.code).toBe(0);
      expect(selected.stdout).toContain("live.search_code");
      expect(selected.stdout).not.toContain("live.create_issue");
    } finally {
      await home.cleanup();
    }
  });

  it("keeps explain JSON parseable on budget failure and respects strict inspection", async () => {
    const home = await tempDir();
    try {
      await writeConfig(home.path, { live });
      const result = await runCli(["explain", "--strict", "--json", "--budget", "1"], home.path);
      expect(result.code).toBe(1);
      const report = JSON.parse(result.stdout) as TareReport;
      expect(report.metadata.budgetExceeded).toBe(true);
      expect(report.servers[0].tools).toHaveLength(2);
      expect(report.servers[0].tools.every((tool) => tool.breakdown)).toBe(true);
      const empty = await runCli(["--strict", "explain", "--no-exec"], home.path);
      expect(empty.code).toBe(1);
      expect(empty.stdout).toContain("No tool definitions");
      expect(empty.stderr).toContain("Live inspection incomplete");
    } finally {
      await home.cleanup();
    }
  });

  it.each([
    { args: ["--top", "0"], message: "positive integer" },
    { args: ["--top", "2", "--json"], message: "JSON reports include all tools" },
    { args: ["missing.tool"], message: "No tool named" }
  ])("rejects an invalid explain request: $message", async ({ args, message }) => {
    const home = await tempDir();
    try {
      const result = await runCli(["explain", ...args], home.path);
      expect(result.code).toBe(1);
      expect(result.stderr).toContain(message);
    } finally {
      await home.cleanup();
    }
  });

  it("excludes user configs and cached sessions only in strict mode", async () => {
    const home = await tempDir();
    try {
      const cache = path.join(home.path, "Library/Application Support/Claude/claude-code-sessions");
      await mkdir(cache, { recursive: true });
      await writeFile(
        path.join(cache, "session.json"),
        JSON.stringify({
          remoteMcpServersConfig: [{ uuid: "1", name: "cached", tools: [{ name: "search" }] }]
        })
      );
      await writeFile(
        path.join(home.path, ".claude.json"),
        JSON.stringify({ mcpServers: { personal: live } })
      );
      const normal = await runCli(["--json"], home.path);
      expect(normal.code).toBe(0);
      expect(JSON.parse(normal.stdout).summary.tools).toBe(3);

      const strict = await runCli(["--strict", "--json"], home.path);
      expect(strict.code).toBe(1);
      expect(strict.stderr).toContain("No MCP configuration");
      expect(strict.stderr).not.toContain("Inspecting personal");
      expect(JSON.parse(strict.stdout).summary.tools).toBe(0);
    } finally {
      await home.cleanup();
    }
  });

  it.each([
    {
      servers: {
        live,
        broken: { command: process.execPath, args: [fixturePath("authFailureServer.mjs")] }
      },
      reason: "Live inspection incomplete"
    },
    {
      servers: { empty: { ...live, args: [...live.args, "--empty"] } },
      reason: "No tools returned"
    },
    { servers: { live, malformed: null }, reason: "warnings" },
    { servers: { disabled: { ...live, disabled: true } }, reason: "No enabled MCP servers" },
    { servers: { live }, reason: "Live inspection incomplete", flags: ["--no-exec"] }
  ])("fails strict checks for $reason", async ({ servers, reason, flags }) => {
    const home = await tempDir();
    try {
      await writeConfig(home.path, servers);
      const badge = path.join(home.path, "docs", "badge.svg");
      const result = await runCli(
        ["--strict", "--json", "--badge", badge, "--budget", "40000", ...(flags ?? [])],
        home.path
      );
      expect(result.code).toBe(1);
      expect(result.stderr).toContain(reason);
      expect(JSON.parse(result.stdout).metadata.strictFailures).toContainEqual(
        expect.stringContaining(reason)
      );
      expect(await readFile(badge, "utf8")).toContain("incomplete");
    } finally {
      await home.cleanup();
    }
  });

  it.each([40000, 1])(
    "writes the selected estimate even on budget failure (%i)",
    async (budget) => {
      const home = await tempDir();
      try {
        await writeConfig(home.path, { live });
        const badge = path.join(home.path, "docs", "badge.svg");
        const result = await runCli(
          [
            "--json",
            "--strict",
            "--tokenizer",
            "openai",
            "--budget",
            String(budget),
            "--badge",
            badge
          ],
          home.path
        );
        const report = JSON.parse(result.stdout) as TareReport;
        expect(result.code).toBe(budget === 1 ? 1 : 0);
        expect(report.metadata.strictFailures).toEqual([]);
        expect(report.summary.tools).toBe(2);
        const svg = await readFile(badge, "utf8");
        expect(svg).toContain("OpenAI cl100k");
        expect(svg).toContain(
          `${report.summary.estimatedTokens.openaiCl100k} / ${budget.toLocaleString("en-US")} tokens`
        );
        expect(svg).toContain(budget === 1 ? "#b42335" : "#08775d");
      } finally {
        await home.cleanup();
      }
    }
  );

  it("replaces a badge symlink without overwriting its target", async () => {
    const home = await tempDir();
    try {
      const target = path.join(home.path, "keep.txt");
      const badge = path.join(home.path, "badge.svg");
      await writeFile(target, "keep");
      await symlink(target, badge);
      const result = await runCli(["--badge", badge, "--budget", "10"], home.path);
      expect(result.code).toBe(0);
      expect(await readFile(badge, "utf8")).toContain("incomplete");
      expect(await readFile(target, "utf8")).toBe("keep");
    } finally {
      await home.cleanup();
    }
  });

  it("preserves the JSON report if the badge cannot be written", async () => {
    const home = await tempDir();
    try {
      await writeConfig(home.path, { live });
      const result = await runCli(
        ["--strict", "--json", "--budget", "40000", "--badge", ".mcp.json/badge.svg"],
        home.path
      );
      expect(result.code).toBe(1);
      expect(JSON.parse(result.stdout).summary.tools).toBe(2);
      expect(result.stderr).toContain(".mcp.json");
    } finally {
      await home.cleanup();
    }
  });

  it("rejects --badge without a budget before inspection", async () => {
    const home = await tempDir();
    try {
      const result = await runCli(["--badge", path.join(home.path, "badge.svg")], home.path);
      expect(result.code).toBe(1);
      expect(result.stderr).toContain("--badge requires --budget");
    } finally {
      await home.cleanup();
    }
  });

  it("includes selected-tokenizer budget metadata in JSON reports", async () => {
    const home = await tempDir();
    try {
      await writeConfig(home.path, { example: { command: "example-mcp" } });
      const result = await runCli(
        ["--no-exec", "--json", "--budget", "1", "--tokenizer", "openai"],
        home.path
      );
      const report = JSON.parse(result.stdout) as TareReport;

      expect(result.code).toBe(1);
      expect(report.metadata).toMatchObject({
        budgetExceeded: true,
        budgetTokens: 1,
        budgetTokenizer: "openai"
      });
    } finally {
      await home.cleanup();
    }
  });
});

async function writeConfig(home: string, mcpServers: Record<string, unknown>) {
  await writeFile(path.join(home, ".mcp.json"), JSON.stringify({ mcpServers }));
}

function runCli(
  args: string[],
  home: string,
  overrides: NodeJS.ProcessEnv = {}
): Promise<CliResult> {
  const cliPath = path.join(import.meta.dirname, "..", "cli.ts");

  const child = spawn(
    process.execPath,
    ["--import", import.meta.resolve("tsx"), cliPath, ...args],
    {
      cwd: home,
      env: { ...process.env, HOME: home, NO_COLOR: "1", ...overrides },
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
    child.on("close", (code) => resolve({ code: code ?? -1, stdout, stderr }));
  });
}
