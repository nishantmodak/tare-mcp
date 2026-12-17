import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildServerEnv, inspectStdioServer } from "../inspectors/stdioMcpInspector.js";
import type { NormalizedServer } from "../inspectors/types.js";
import { eventually, fixturePath, readMaybe, tempDir } from "./testUtils.js";

function stdioServer(overrides: Partial<NormalizedServer> = {}): NormalizedServer {
  return {
    name: "fake",
    command: process.execPath,
    args: [fixturePath("fakeStdioServer.mjs")],
    sourceConfigPath: "/tmp/mcp.json",
    transport: "stdio",
    ...overrides
  };
}

describe("inspectStdioServer", () => {
  it("captures initialize instructions only on request", async () => {
    const server = stdioServer({ env: { FAKE_MCP_INSTRUCTIONS: "private routing guidance" } });
    expect(await inspectStdioServer(server, { timeoutMs: 3000 })).not.toHaveProperty(
      "instructions"
    );
    const result = await inspectStdioServer(server, { timeoutMs: 3000, includeInstructions: true });
    expect(result.instructions).toBe("private routing guidance");
    expect(result.toolDefinitions).toHaveLength(2);
  });

  it("collects tools/list pagination across multiple pages", async () => {
    const result = await inspectStdioServer(stdioServer(), { timeoutMs: 2000 });

    expect(result.inspectionMode).toBe("live");
    expect(result.toolDefinitions.map((tool) => tool.name)).toEqual([
      "search_code",
      "create_issue"
    ]);
  });

  it("discards partial catalogs if pagination repeats a cursor", async () => {
    const result = await inspectStdioServer(
      stdioServer({ args: [fixturePath("fakeStdioServer.mjs"), "--repeat-cursor"] }),
      { timeoutMs: 2000 }
    );
    expect(result.inspectionMode).toBe("fallback-static-insufficient");
    expect(result.toolDefinitions).toEqual([]);
    expect(result.warnings.join(" ")).toContain("repeated tools/list cursor");
  });

  it("falls back on timeout", async () => {
    const result = await inspectStdioServer(
      stdioServer({ args: [fixturePath("fakeStdioServer.mjs"), "--delay"] }),
      {
        timeoutMs: 50
      }
    );

    expect(result.inspectionMode).toBe("fallback-static-insufficient");
    expect(result.warnings.join("\n")).toContain("live inspection failed after");
    expect(result.confidence).toBe("low");
  });

  it("closes/kills transport on timeout", async () => {
    const dir = await tempDir();
    const pidFile = path.join(dir.path, "pid");

    try {
      await inspectStdioServer(
        stdioServer({
          args: [fixturePath("fakeStdioServer.mjs"), "--delay"],
          env: { FAKE_MCP_PID_FILE: pidFile }
        }),
        { timeoutMs: 200 }
      );

      let pid = Number(await readMaybe(pidFile));
      await eventually(async () => {
        pid = Number(await readMaybe(pidFile));
        expect(Number.isFinite(pid)).toBe(true);
      });
      expect(Number.isFinite(pid)).toBe(true);
      await eventually(() => {
        expect(() => process.kill(pid, 0)).toThrow();
      });
    } finally {
      await dir.cleanup();
    }
  });

  it("inspector handles server that requires credentials and fails gracefully", async () => {
    const result = await inspectStdioServer(
      stdioServer({
        args: [fixturePath("authFailureServer.mjs")],
        env: { SECRET_TOKEN: "super-secret-token" }
      }),
      { timeoutMs: 1000 }
    );

    const serialized = JSON.stringify(result);
    expect(result.inspectionMode).toBe("fallback-static-insufficient");
    expect(result.warnings.join("\n")).toMatch(/credentials|startup/);
    expect(serialized).not.toContain("super-secret-token");
    expect(serialized).toContain("[REDACTED]");
  });

  it("does not forward tare's own env vars to spawned stdio MCP server processes", () => {
    const previousAnthropic = process.env.ANTHROPIC_API_KEY;
    const previousTare = process.env.TARE_CLAUDE_TOKENIZER;
    process.env.ANTHROPIC_API_KEY = "anthropic-secret";
    process.env.TARE_CLAUDE_TOKENIZER = "api";

    try {
      const env = buildServerEnv(stdioServer({ env: { SERVER_TOKEN: "server-secret" } }));
      expect(env.ANTHROPIC_API_KEY).toBeUndefined();
      expect(env.TARE_CLAUDE_TOKENIZER).toBeUndefined();
      expect(env.SERVER_TOKEN).toBe("server-secret");
    } finally {
      if (previousAnthropic === undefined) {
        delete process.env.ANTHROPIC_API_KEY;
      } else {
        process.env.ANTHROPIC_API_KEY = previousAnthropic;
      }

      if (previousTare === undefined) {
        delete process.env.TARE_CLAUDE_TOKENIZER;
      } else {
        process.env.TARE_CLAUDE_TOKENIZER = previousTare;
      }
    }
  });

  it("does not forward host secrets that were not explicitly configured", () => {
    const previousGithubToken = process.env.GITHUB_TOKEN;
    process.env.GITHUB_TOKEN = "host-only-secret";

    try {
      const env = buildServerEnv(stdioServer({ env: { SERVER_TOKEN: "server-secret" } }));
      expect(env.GITHUB_TOKEN).toBeUndefined();
      expect(env.SERVER_TOKEN).toBe("server-secret");
    } finally {
      if (previousGithubToken === undefined) {
        delete process.env.GITHUB_TOKEN;
      } else {
        process.env.GITHUB_TOKEN = previousGithubToken;
      }
    }
  });

  it.each([0, 10])(
    "redacts the last partial line at 64 KiB with %i extra characters",
    async (extra) => {
      const secret = "unlabeled-secret-value-1234567890";
      const script = [
        'const secret = process.env.SERVER_SECRET ?? "";',
        'const prefix = "startup failure " + secret + "\\n";',
        "const padLength = 64 * 1024 - prefix.length - 10;",
        `process.stderr.write(prefix + "x".repeat(padLength) + secret.slice(0, 10 + ${extra}));`,
        "process.exitCode = 1;"
      ].join(" ");

      const result = await inspectStdioServer(
        stdioServer({
          args: ["-e", script],
          env: { SERVER_SECRET: secret }
        }),
        { timeoutMs: 2000 }
      );

      const serialized = JSON.stringify(result);
      expect(result.inspectionMode).toBe("fallback-static-insufficient");
      expect(serialized).toContain("[REDACTED]");
      expect(serialized).not.toContain(secret);
      expect(serialized).not.toContain(secret.slice(0, 10));
    }
  );
});
