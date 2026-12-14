import { writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { TareReport } from "../analysis/types.js";
import type { TareDiffReport } from "../diff/diffTypes.js";
import {
  buildDiffRecommendations,
  diffReports,
  overlapClusterIdentity
} from "../diff/diffReports.js";
import { loadReport, ReportLoadError } from "../diff/loadReport.js";
import { evaluateDiffThresholds, hasThresholdFailure } from "../diff/thresholds.js";
import {
  renderDiffHumanReport,
  renderDiffThresholdFailure
} from "../reporters/diffHumanReporter.js";
import { renderDiffJsonReport } from "../reporters/diffJsonReporter.js";
import { VERSION } from "../version.js";
import { baseReport, headReport } from "./fixtures/diffReportFixtures.js";
import { tempDir } from "./testUtils.js";

function buildDiff() {
  return diffReports(baseReport(), headReport(), {
    basePath: "base.json",
    headPath: "head.json",
    generatedAt: "2026-01-03T00:00:00.000Z"
  });
}

function stripAnsi(input: string): string {
  const escape = String.fromCharCode(27);
  return input.replace(new RegExp(`${escape}\\[[0-9;]*m`, "g"), "");
}

describe("diffReports", () => {
  it("computes added, removed, and changed MCP surfaces", () => {
    const diff = buildDiff();

    expect(diff.summary.servers).toEqual({ base: 2, head: 3, delta: 1 });
    expect(diff.summary.tools).toEqual({ base: 3, head: 6, delta: 3 });
    expect(diff.summary.estimatedTokens.delta).toEqual({ claude: 1800, openaiCl100k: 1620 });
    expect(diff.servers.added.map((server) => server.name)).toEqual(["notion", "slack"]);
    expect(diff.servers.removed.map((server) => server.name)).toEqual(["linear"]);
    expect(diff.servers.changed[0]).toMatchObject({
      name: "github",
      toolCount: { base: 2, head: 3, delta: 1 },
      estimatedTokens: { delta: { claude: 500, openaiCl100k: 450 } }
    });
    expect(diff.tools.added.map((tool) => `${tool.server}.${tool.name}`)).toContain(
      "github.create_issue"
    );
    expect(diff.tools.changed[0]).toMatchObject({
      server: "github",
      name: "search_code",
      descriptionChanged: true,
      estimatedTokens: { delta: { claude: 100, openaiCl100k: 90 } }
    });
    expect(diff.overlapClusters.added).toHaveLength(1);
    expect(diff.overlapClusters.removed).toHaveLength(1);
    expect(diff.warnings[0]).toContain("Base report version 0.1.0 differs");
  });

  it("detects new overlaps even when dotted names have the same display label", () => {
    const base = baseReport();
    const head = baseReport();
    base.overlapClusters[0].tools[0] = { server: "a.b", name: "c" };
    head.overlapClusters[0].tools[0] = { server: "a", name: "b.c" };
    const diff = diffReports(base, head, { basePath: "base.json", headPath: "head.json" });
    expect(diff.overlapClusters.added).toHaveLength(1);
    expect(diff.overlapClusters.removed).toHaveLength(1);
  });

  it("uses sorted tool ids as overlap cluster identity", () => {
    const cluster = baseReport().overlapClusters[0];
    const reversed = {
      ...cluster,
      tools: [...cluster.tools].reverse()
    };

    expect(overlapClusterIdentity(reversed)).toBe(overlapClusterIdentity(cluster));
  });
});

describe("diff thresholds", () => {
  it("marks only positive increases above configured limits as failures", () => {
    const diff = buildDiff();
    diff.thresholds = evaluateDiffThresholds(diff, {
      maxTokenIncrease: 1000,
      maxToolIncrease: 3,
      maxServerIncrease: 1,
      maxOverlapIncrease: 0,
      tokenizer: "claude"
    });

    expect(diff.thresholds).toEqual([
      {
        flag: "--max-token-increase",
        tokenizer: "claude",
        allowed: 1000,
        actual: 1800,
        exceeded: true
      },
      { flag: "--max-tool-increase", allowed: 3, actual: 3, exceeded: false },
      { flag: "--max-server-increase", allowed: 1, actual: 1, exceeded: false },
      { flag: "--max-overlap-increase", allowed: 0, actual: 1, exceeded: true }
    ]);
    expect(Object.hasOwn(diff.thresholds[1] ?? {}, "tokenizer")).toBe(false);
    expect(hasThresholdFailure(diff)).toBe(true);
  });

  it("replaces the all-clear status when any threshold fails", () => {
    const sameReport = baseReport();
    const diff = diffReports(sameReport, sameReport, {
      basePath: "base.json",
      headPath: "head.json"
    });
    diff.thresholds = [
      {
        flag: "--max-tool-increase",
        allowed: 0,
        actual: 1,
        exceeded: true
      }
    ];

    expect(buildDiffRecommendations(diff, "claude")).toEqual([
      {
        type: "threshold",
        message: "Review the failed regression thresholds before merging this MCP config change."
      }
    ]);
  });
});

describe("diff report loading", () => {
  it("loads a v0.1 tare-mcp JSON report", async () => {
    const dir = await tempDir();
    try {
      const filePath = path.join(dir.path, "base.json");
      await writeFile(filePath, JSON.stringify(baseReport()), "utf8");

      await expect(loadReport(filePath)).resolves.toMatchObject({
        path: filePath,
        report: { summary: { tools: 3 } }
      });
    } finally {
      await dir.cleanup();
    }
  });

  it("loads CLI reports budgeted with the OpenAI tokenizer", async () => {
    const dir = await tempDir();
    try {
      const filePath = path.join(dir.path, "openai-budget.json");
      const report = baseReport();
      report.metadata = {
        ...report.metadata,
        budgetExceeded: true,
        budgetTokens: 100,
        budgetTokenizer: "openai"
      };
      await writeFile(filePath, JSON.stringify(report), "utf8");

      await expect(loadReport(filePath)).resolves.toMatchObject({
        report: { metadata: { budgetTokenizer: "openai" } }
      });
    } finally {
      await dir.cleanup();
    }
  });

  it("rejects JSON that is not a tare-mcp report", async () => {
    const dir = await tempDir();
    try {
      const filePath = path.join(dir.path, "bad.json");
      await writeFile(filePath, JSON.stringify({ not: "a tare report at all" }), "utf8");

      await expect(loadReport(filePath)).rejects.toThrow(ReportLoadError);
    } finally {
      await dir.cleanup();
    }
  });
});

describe("diff reporters", () => {
  it("renders human output with new and changed sections split clearly", () => {
    const output = renderDiffHumanReport(buildDiff(), { tokenizer: "claude" });

    expect(output).toContain("New servers:");
    expect(output).toContain("- notion: 2 tools");
    expect(output).toContain("Largest changes to existing servers:");
    expect(output).toContain("- github:");
  });

  it("uses the selected tokenizer in server and tool detail sections", () => {
    const output = renderDiffHumanReport(buildDiff(), { tokenizer: "openai" });

    expect(output).toContain("- notion: 2 tools, ~990 OpenAI cl100k tokens");
    expect(output).toContain("- github: 2 -> 3 (+1) tools, ~+450 OpenAI cl100k tokens");
    expect(output).toContain("- slack.search_messages: ~560 OpenAI cl100k tokens");
    expect(output).toContain("- github.search_code: ~+90 OpenAI cl100k tokens");
    expect(output).not.toContain("~1,100 Claude tokens");
  });

  it("orders changed servers and tools by the selected tokenizer", () => {
    const diff = buildDiff();
    const server = diff.servers.changed[0];
    const tool = diff.tools.changed[0];
    if (!server || !tool) {
      throw new Error("Expected changed server and tool fixtures.");
    }

    diff.servers.changed = [
      {
        ...server,
        name: "claude-heavy",
        estimatedTokens: {
          base: { claude: 0, openaiCl100k: 0 },
          head: { claude: 100, openaiCl100k: 10 },
          delta: { claude: 100, openaiCl100k: 10 }
        }
      },
      {
        ...server,
        name: "openai-heavy",
        estimatedTokens: {
          base: { claude: 0, openaiCl100k: 0 },
          head: { claude: 1, openaiCl100k: 200 },
          delta: { claude: 1, openaiCl100k: 200 }
        }
      }
    ];
    diff.tools.changed = [
      {
        ...tool,
        server: "github",
        name: "claude_heavy",
        estimatedTokens: {
          base: { claude: 0, openaiCl100k: 0 },
          head: { claude: 100, openaiCl100k: 10 },
          delta: { claude: 100, openaiCl100k: 10 }
        }
      },
      {
        ...tool,
        server: "github",
        name: "openai_heavy",
        estimatedTokens: {
          base: { claude: 0, openaiCl100k: 0 },
          head: { claude: 1, openaiCl100k: 200 },
          delta: { claude: 1, openaiCl100k: 200 }
        }
      }
    ];

    const output = renderDiffHumanReport(diff, { tokenizer: "openai" });
    expect(output.indexOf("- openai-heavy:")).toBeLessThan(output.indexOf("- claude-heavy:"));
    expect(output.indexOf("- github.openai_heavy:")).toBeLessThan(
      output.indexOf("- github.claude_heavy:")
    );
  });

  it("renders token thresholds as approximate estimates only for token flags", () => {
    const diff = buildDiff();
    diff.thresholds = evaluateDiffThresholds(diff, {
      maxTokenIncrease: 1000,
      maxToolIncrease: 2,
      tokenizer: "claude"
    });

    const output = stripAnsi(renderDiffHumanReport(diff, { tokenizer: "claude" }));
    const failure = stripAnsi(renderDiffThresholdFailure(diff, { tokenizer: "claude" }));

    expect(output).toContain("--max-token-increase: fail (~1,800 / ~1,000 Claude tokens)");
    expect(output).toContain("--max-tool-increase: fail (3 / 2 tools)");
    expect(failure).toContain("--max-token-increase: allowed ~1,000, actual ~1,800 Claude tokens");
    expect(failure).toContain("--max-tool-increase: allowed 2, actual 3 tools");
  });

  it("renders threshold failure details with top offenders", () => {
    const diff = buildDiff();
    diff.thresholds = evaluateDiffThresholds(diff, {
      maxTokenIncrease: 1000,
      tokenizer: "claude"
    });

    const output = renderDiffThresholdFailure(diff, { tokenizer: "claude" });

    expect(output).toContain("FAILED: MCP context regression threshold exceeded.");
    expect(output).toContain("Top server increases:");
    expect(output).toContain("notion");
  });

  it("renders parseable JSON diff reports", () => {
    const parsed = JSON.parse(renderDiffJsonReport(buildDiff())) as TareDiffReport;

    expect(parsed.version).toBe(VERSION);
  });
});

describe("diff tokenizer ordering", () => {
  function emptyReport(): TareReport {
    return {
      version: "0.2.0",
      generatedAt: "2026-01-01T00:00:00.000Z",
      summary: {
        configFiles: 1,
        servers: 0,
        tools: 0,
        estimatedTokens: { claude: 0, openaiCl100k: 0 },
        contextWindows: {
          "64000": { claude: 0, openaiCl100k: 0 },
          "128000": { claude: 0, openaiCl100k: 0 },
          "200000": { claude: 0, openaiCl100k: 0 }
        },
        insufficientServers: 0
      },
      servers: [],
      overlapClusters: [],
      recommendations: [],
      warnings: [],
      metadata: { staticOnly: false, inspectionMode: "live default" }
    };
  }

  function server(name: string, claude: number, openai: number) {
    return {
      name,
      sourceConfigPath: "/m.json",
      transport: "stdio" as const,
      command: "x",
      toolCount: 1,
      estimatedTokens: { claude, openaiCl100k: openai },
      inspectionMode: "live" as const,
      confidence: "high" as const,
      warnings: [],
      tools: [
        {
          name: "t",
          description: "d",
          estimatedTokens: { claude, openaiCl100k: openai },
          hasInputSchema: true
        }
      ]
    };
  }

  it("orders added servers by the selected tokenizer", () => {
    const head: TareReport = {
      ...emptyReport(),
      summary: {
        ...emptyReport().summary,
        servers: 2,
        tools: 2,
        estimatedTokens: { claude: 2100, openaiCl100k: 2100 }
      },
      servers: [server("claudeHeavy", 2000, 100), server("openaiHeavy", 100, 2000)]
    };

    const byClaude = diffReports(emptyReport(), head, {
      basePath: "b.json",
      headPath: "h.json",
      tokenizer: "claude"
    });
    expect(byClaude.servers.added.map((s) => s.name)).toEqual(["claudeHeavy", "openaiHeavy"]);

    const byOpenai = diffReports(emptyReport(), head, {
      basePath: "b.json",
      headPath: "h.json",
      tokenizer: "openai"
    });
    expect(byOpenai.servers.added.map((s) => s.name)).toEqual(["openaiHeavy", "claudeHeavy"]);
  });

  it("orders added tools by the selected tokenizer", () => {
    const head: TareReport = {
      ...emptyReport(),
      summary: {
        ...emptyReport().summary,
        servers: 2,
        tools: 2,
        estimatedTokens: { claude: 2100, openaiCl100k: 2100 }
      },
      servers: [server("claudeHeavy", 2000, 100), server("openaiHeavy", 100, 2000)]
    };

    const byOpenai = diffReports(emptyReport(), head, {
      basePath: "b.json",
      headPath: "h.json",
      tokenizer: "openai"
    });
    expect(byOpenai.tools.added.map((t) => `${t.server}.${t.name}`)).toEqual([
      "openaiHeavy.t",
      "claudeHeavy.t"
    ]);
  });

  it("orders changed servers by abs(selected tokenizer delta)", () => {
    const base: TareReport = {
      ...emptyReport(),
      servers: [server("serverA", 0, 0), server("serverB", 0, 0)]
    };
    const head: TareReport = {
      ...emptyReport(),
      summary: {
        ...emptyReport().summary,
        servers: 2,
        tools: 2,
        estimatedTokens: { claude: 210, openaiCl100k: 210 }
      },
      servers: [server("serverA", 200, 10), server("serverB", 10, 200)]
    };

    const byClaude = diffReports(base, head, {
      basePath: "b.json",
      headPath: "h.json",
      tokenizer: "claude"
    });
    expect(byClaude.servers.changed.map((s) => s.name)).toEqual(["serverA", "serverB"]);

    const byOpenai = diffReports(base, head, {
      basePath: "b.json",
      headPath: "h.json",
      tokenizer: "openai"
    });
    expect(byOpenai.servers.changed.map((s) => s.name)).toEqual(["serverB", "serverA"]);
  });

  it("orders changed tools by abs(selected tokenizer delta)", () => {
    const base: TareReport = {
      ...emptyReport(),
      servers: [server("serverA", 0, 0), server("serverB", 0, 0)]
    };
    const head: TareReport = {
      ...emptyReport(),
      summary: {
        ...emptyReport().summary,
        servers: 2,
        tools: 2,
        estimatedTokens: { claude: 210, openaiCl100k: 210 }
      },
      servers: [server("serverA", 200, 10), server("serverB", 10, 200)]
    };

    const byOpenai = diffReports(base, head, {
      basePath: "b.json",
      headPath: "h.json",
      tokenizer: "openai"
    });
    expect(byOpenai.tools.changed.map((t) => `${t.server}.${t.name}`)).toEqual([
      "serverB.t",
      "serverA.t"
    ]);
  });

  it("defaults to claude ordering when no tokenizer is supplied", () => {
    const head: TareReport = {
      ...emptyReport(),
      summary: {
        ...emptyReport().summary,
        servers: 2,
        tools: 2,
        estimatedTokens: { claude: 2100, openaiCl100k: 2100 }
      },
      servers: [server("claudeHeavy", 2000, 100), server("openaiHeavy", 100, 2000)]
    };

    const d = diffReports(emptyReport(), head, {
      basePath: "b.json",
      headPath: "h.json"
    });
    expect(d.servers.added.map((s) => s.name)).toEqual(["claudeHeavy", "openaiHeavy"]);
  });

  it("serializes tokenizer-ordered arrays in the JSON report", () => {
    const base: TareReport = {
      ...emptyReport(),
      servers: [server("serverA", 0, 0), server("serverB", 0, 0)]
    };
    const head: TareReport = {
      ...emptyReport(),
      summary: {
        ...emptyReport().summary,
        servers: 2,
        tools: 2,
        estimatedTokens: { claude: 210, openaiCl100k: 210 }
      },
      servers: [server("serverA", 200, 10), server("serverB", 10, 200)]
    };
    const headAdded: TareReport = {
      ...emptyReport(),
      summary: {
        ...emptyReport().summary,
        servers: 2,
        tools: 2,
        estimatedTokens: { claude: 2100, openaiCl100k: 2100 }
      },
      servers: [server("claudeHeavy", 2000, 100), server("openaiHeavy", 100, 2000)]
    };

    const added = diffReports(emptyReport(), headAdded, {
      basePath: "b.json",
      headPath: "h.json",
      tokenizer: "openai"
    });
    expect(
      JSON.parse(renderDiffJsonReport(added)).servers.added.map((s: { name: string }) => s.name)
    ).toEqual(["openaiHeavy", "claudeHeavy"]);

    const changed = diffReports(base, head, {
      basePath: "b.json",
      headPath: "h.json",
      tokenizer: "openai"
    });
    expect(
      JSON.parse(renderDiffJsonReport(changed)).servers.changed.map((s: { name: string }) => s.name)
    ).toEqual(["serverB", "serverA"]);
  });
});
