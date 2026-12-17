import {
  tokenLabel,
  tokenKey,
  readCount,
  type Tokenizer,
  tokenizerValue
} from "../tokens/metrics.js";
import { modelLines } from "./clientReporter.js";
import pc from "picocolors";
import { displayText } from "./displayText.js";
import type { TareReport } from "../analysis/types.js";

export type BudgetTokenizer = Tokenizer;

function formatNumber(value: number): string {
  return Math.round(value).toLocaleString("en-US");
}

function approx(value: number): string {
  return `~${formatNumber(value)}`;
}

function padRight(text: string, length: number): string {
  return text.padEnd(length, " ");
}

function allTools(report: TareReport): Array<{
  server: string;
  name: string;
  estimatedTokens: { claude: number; openaiCl100k: number };
}> {
  return report.servers.flatMap((server) =>
    server.tools.map((tool) => ({
      server: server.name,
      name: tool.name,
      estimatedTokens: tool.estimatedTokens
    }))
  );
}

export function renderHumanReport(
  report: TareReport,
  selected: BudgetTokenizer = "claude"
): string {
  const lines: string[] = [];

  lines.push(pc.bold("tare-mcp — MCP context weight"));
  lines.push("");

  if (report.metadata.staticOnly) {
    lines.push(pc.yellow("Static-only mode: insufficient for packaged or hosted MCP servers."));
    lines.push("Run without --no-exec for actual tool/schema weight.");
    lines.push("");
  }

  for (const warning of report.warnings) {
    lines.push(pc.yellow(`⚠ ${displayText(warning)}`));
  }

  if (report.warnings.length > 0) {
    lines.push("");
  }

  lines.push(`Config files found: ${report.summary.configFiles}`);
  lines.push(`Servers analyzed: ${report.summary.servers}`);
  lines.push(`Inspection mode: ${report.metadata.inspectionMode}`);
  lines.push(`Tools exposed: ${report.summary.tools}`);
  lines.push("");
  const totals = report.summary.estimatedTokens;
  if (selected === "o200k_base") readCount(totals, "openaiO200k");
  const method = report.provenance?.claude;
  const heuristic = method === "local-cl100k-1.1-v1";
  const claude = method?.startsWith("api:")
    ? "API text messages · " + method.slice(4)
    : method?.startsWith("mixed:")
      ? "mixed API and local"
      : heuristic
        ? "cl100k × 1.1"
        : (method ?? "unknown counter");
  lines.push("MCP catalog including server metadata");
  if (totals.openaiO200k !== undefined)
    lines.push(`- o200k_base: ${formatNumber(totals.openaiO200k)} tokens`);
  lines.push(`- cl100k_base: ${formatNumber(totals.openaiCl100k)} tokens`);
  lines.push(
    `- Claude ${heuristic ? "heuristic" : "estimate"} (${displayText(claude)}): ${approx(totals.claude)} tokens`
  );
  if (report.modelCount) lines.push(...modelLines(report));
  else if (!report.metadata.staticOnly && report.summary.tools && heuristic) {
    lines.push(
      "",
      "Model context",
      "Use --count-model provider:model to send tool definitions for a provider estimate."
    );
  }
  lines.push("");
  const key = tokenKey(selected);
  const label = tokenLabel(selected);
  lines.push(`Catalog as a share of context (${label} estimate)`);
  lines.push(`- 200k window: ${readCount(report.summary.contextWindows["200000"], key)}%`);
  lines.push(`- 128k window: ${readCount(report.summary.contextWindows["128000"], key)}%`);
  lines.push(`- 64k window: ${readCount(report.summary.contextWindows["64000"], key)}%`);

  if (report.servers.length > 0) {
    lines.push("");
    lines.push("Worst servers:");
    for (const [index, server] of [...report.servers]
      .sort((a, b) => readCount(b.estimatedTokens, key) - readCount(a.estimatedTokens, key))
      .slice(0, 5)
      .entries()) {
      lines.push(
        `${index + 1}. ${padRight(displayText(server.name), 12)} ${padRight(
          `${approx(readCount(server.estimatedTokens, key))} ${label} tokens`,
          24
        )} ${server.toolCount.toString().padStart(4)} tools`
      );
    }
  }

  const tools = allTools(report).sort(
    (a, b) => readCount(b.estimatedTokens, key) - readCount(a.estimatedTokens, key)
  );
  if (tools.length > 0) {
    lines.push("");
    lines.push("Worst tools:");
    for (const [index, tool] of tools.slice(0, 5).entries()) {
      lines.push(
        `${index + 1}. ${padRight(displayText(`${tool.server}.${tool.name}`), 34)} ${approx(
          readCount(tool.estimatedTokens, key)
        )} ${label} tokens`
      );
    }
  }

  if (report.overlapClusters.length > 0) {
    lines.push("");
    lines.push(`Overlap warnings: ${report.overlapClusters.length} clusters`);
    lines.push("");

    for (const [index, cluster] of report.overlapClusters.slice(0, 5).entries()) {
      lines.push(`${index + 1}. ${displayText(cluster.label)}`);
      for (const tool of cluster.tools) {
        lines.push(displayText(`   ${tool.server}.${tool.name}`));
      }
      lines.push(`   → ${displayText(cluster.recommendation)}`);
      if (index < Math.min(report.overlapClusters.length, 5) - 1) {
        lines.push("");
      }
    }
  }

  const insufficientServers = report.servers.filter(
    (server) =>
      server.inspectionMode === "static-insufficient" ||
      server.inspectionMode === "fallback-static-insufficient"
  );
  if (insufficientServers.length > 0) {
    lines.push("");
    lines.push("Insufficient data:");
    for (const server of insufficientServers) {
      lines.push(
        displayText(
          `- ${server.name}: ${server.warnings[0] ?? "static fallback cannot see actual tool schemas."}`
        )
      );
    }
  }

  lines.push("");
  lines.push("Recommendations:");
  for (const recommendation of report.recommendations) {
    lines.push(`- ${displayText(recommendation.message)}`);
  }

  return `${lines.join("\n")}\n`;
}

export function budgetActual(report: TareReport, tokenizer: BudgetTokenizer): number {
  return tokenizerValue(report.summary.estimatedTokens, tokenizer);
}

export function renderBudgetFailure(
  report: TareReport,
  budget: number,
  tokenizer: BudgetTokenizer
): string {
  const actual = budgetActual(report, tokenizer);
  const label = tokenLabel(tokenizer) + "-estimated tokens";
  const lines: string[] = [];

  lines.push("");
  lines.push(pc.red(pc.bold("FAILED: MCP context budget exceeded.")));
  lines.push("");
  lines.push(`Budget: ${formatNumber(budget)} ${label}`);
  lines.push(`Actual: ${approx(actual)} ${label}`);
  lines.push(`Over by: ${approx(actual - budget)} tokens`);

  if (report.servers.length > 0) {
    lines.push("");
    lines.push("Top offenders:");
    const key = tokenKey(tokenizer);
    const ranked = [...report.servers].sort(
      (a, b) => readCount(b.estimatedTokens, key) - readCount(a.estimatedTokens, key)
    );
    for (const [index, server] of ranked.slice(0, 3).entries()) {
      const tokens = readCount(server.estimatedTokens, key);
      lines.push(
        `${index + 1}. ${padRight(displayText(server.name), 12)} ${approx(tokens)} tokens`
      );
    }
  }

  const largestCluster = report.overlapClusters[0];
  if (largestCluster) {
    lines.push("");
    lines.push("Largest overlap cluster:");
    lines.push(displayText(largestCluster.label));
    for (const tool of largestCluster.tools) {
      lines.push(displayText(`- ${tool.server}.${tool.name}`));
    }
  }

  return `${lines.join("\n")}\n`;
}
