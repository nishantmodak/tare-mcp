import { type Tokenizer, tokenKey, readCount } from "../tokens/metrics.js";
import type { TareReport } from "./types.js";

export function buildRecommendations(
  report: Pick<TareReport, "summary" | "overlapClusters" | "servers">
): TareReport["recommendations"] {
  const recommendations: TareReport["recommendations"] = [];

  if (report.servers.some((server) => server.toolCount > 50)) {
    recommendations.push({
      type: "profile",
      message: "Split large MCP servers into task-specific profiles."
    });
  }

  if (report.overlapClusters.length > 0) {
    recommendations.push({
      type: "overlap",
      message: "Avoid exposing multiple tools for the same intent unless needed."
    });
  }

  if (
    report.servers.some((server) =>
      server.tools.some((tool) => /create|update|delete|write|patch/i.test(tool.name))
    )
  ) {
    recommendations.push({
      type: "safety",
      message: "Prefer read-only profiles for common workflows."
    });
  }

  recommendations.push(
    {
      type: "hygiene",
      message: "Disable rarely used write/admin tools."
    },
    {
      type: "budget",
      message: "Use `tare-mcp --budget 40000` to enforce a context budget."
    },
    {
      type: "ci",
      message: "Use `tare-mcp --json` to track this in CI."
    }
  );

  return recommendations;
}

export type Optimization = {
  server: string;
  tool: string;
  path: string;
  estimatedTokens: TareReport["summary"]["estimatedTokens"];
  message: string;
};

function advice(path: string): string | undefined {
  if (path === "/metadata") return "Remove unused metadata after checking client dependencies.";
  if (path === "/description") return "Keep the selection criteria and move long examples to docs.";
  const parts = path.split("/");
  if (["properties", "patternProperties", "$defs", "definitions"].includes(parts.at(-2) ?? "")) {
    return "Check this field for repeated constraints or verbose descriptions.";
  }
  switch (parts.at(-1)) {
    case "description":
    case "examples":
      return "Move lengthy examples to docs and keep essential constraints inline.";
    case "enum":
      return "Consider a lookup tool for long value lists if validation can be preserved.";
    case "oneOf":
    case "anyOf":
    case "allOf":
      return "Factor out shared constraints across schema branches.";
    default:
      return undefined;
  }
}

// Rank one actionable section per tool. These are current costs, not predicted savings.
export function rankOptimizations(
  report: TareReport,
  tokenizer: Tokenizer = "claude"
): Optimization[] {
  const key = tokenKey(tokenizer);
  const ranked: Optimization[] = [];
  for (const server of report.servers) {
    for (const tool of server.tools) {
      if (!tool.breakdown) continue;
      const { fields, schemaContributors } = tool.breakdown;
      const candidates = [
        { path: "/description", estimatedTokens: fields.description },
        { path: "/metadata", estimatedTokens: fields.metadata },
        ...schemaContributors
      ].sort((a, b) => readCount(b.estimatedTokens, key) - readCount(a.estimatedTokens, key));
      for (const section of candidates) {
        if (readCount(section.estimatedTokens, key) < 32) break;
        const message = advice(section.path);
        if (message) {
          ranked.push({ server: server.name, tool: tool.name, ...section, message });
          break;
        }
      }
    }
  }
  return ranked.sort(
    (a, b) => readCount(b.estimatedTokens, key) - readCount(a.estimatedTokens, key)
  );
}
