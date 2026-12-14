import type { ToolBreakdown } from "../analysis/explain.js";
import type { TareReport } from "../analysis/types.js";
import { displayText } from "./displayText.js";
import type { BudgetTokenizer } from "./humanReporter.js";

const labels = {
  inputSchema: "Input schema",
  outputSchema: "Output schema",
  description: "Description",
  annotations: "Annotations",
  metadata: "Metadata",
  overhead: "Name and wrapper"
};

export type ExplainOptions = { tool?: string; top?: number };

function format(tokens: number): string {
  return tokens.toLocaleString("en-US");
}

export function renderExplanation(
  report: TareReport,
  tokenizer: BudgetTokenizer,
  options: ExplainOptions
): string {
  const key = tokenizer === "openai" ? "openaiCl100k" : "claude";
  const label = tokenizer === "openai" ? "OpenAI cl100k" : "Claude";
  const total = report.summary.estimatedTokens[key];
  const tools = report.servers.flatMap((server) =>
    server.tools.map((tool) => ({
      name: `${server.name}.${tool.name}`,
      id: JSON.stringify([server.name, tool.name]),
      tokens: tool.estimatedTokens[key],
      breakdown: tool.breakdown
    }))
  );
  const toolTokens = tools.reduce((sum, tool) => sum + tool.tokens, 0);
  const lines = [
    `tare-mcp explain — ${label} token estimates`,
    "",
    `~${format(total)} total = ${format(toolTokens)} in tool definitions + ${format(total - toolTokens)} in server metadata`
  ];
  for (const warning of report.warnings) lines.push(`Warning: ${warning}`);
  if (report.summary.insufficientServers) {
    lines.push(`Incomplete inspection. Static metadata cannot explain tool definitions.`);
  }
  if (tools.length === 0 && !options.tool) {
    lines.push("No tool definitions to explain. Check your MCP config and run live inspection.");
    return lines.map(displayText).join("\n") + "\n";
  }
  const selected = options.tool
    ? tools.filter((tool) => tool.name === options.tool)
    : tools.sort((a, b) => b.tokens - a.tokens).slice(0, options.top ?? 5);
  if (!selected.length) {
    throw new Error(
      `No tool named "${displayText(options.tool ?? "")}". Use server.tool as shown by tare-mcp explain.`
    );
  }
  if (options.tool && selected.length > 1) {
    throw new Error(
      "Ambiguous server.tool name. Use explain --json to inspect each server and tool separately."
    );
  }
  if (selected.length < tools.length) {
    lines.push(`Showing ${selected.length} of ${tools.length} tools.`);
  }
  for (const { name, tokens, breakdown } of selected) {
    if (!breakdown) continue;
    lines.push("", `${name}  ~${format(tokens)} tokens`);
    const fields = Object.keys(labels) as Array<keyof ToolBreakdown["fields"]>;
    fields.sort((a, b) => breakdown.fields[b][key] - breakdown.fields[a][key]);
    for (const field of fields) {
      const count = breakdown.fields[field][key];
      if (!count) continue;
      const percent = Math.round((100 * count) / tokens);
      lines.push(
        `  ${labels[field].padEnd(18)} ${format(count).padStart(7)}  ${String(percent).padStart(3)}%`
      );
    }
    const contributors = breakdown.schemaContributors
      .filter((section) => section.estimatedTokens[key] > 0)
      .sort((a, b) => b.estimatedTokens[key] - a.estimatedTokens[key]);
    if (contributors.length) {
      lines.push("  Largest schema sections (included above)");
      for (const section of contributors) {
        lines.push(`    ${format(section.estimatedTokens[key]).padStart(6)}  ${section.path}`);
      }
    }
  }
  const ids = new Set(selected.map((tool) => tool.id));
  const suggestions =
    report.optimizations?.filter((item) => ids.has(JSON.stringify([item.server, item.tool]))) ?? [];
  if (suggestions.length) {
    lines.push("", "Where to trim first (current costs, savings depend on the edit)");
    for (const item of suggestions) {
      lines.push(
        `  ${item.server}.${item.tool} ${item.path}  ~${format(item.estimatedTokens[key])} tokens`,
        `    ${item.message}`
      );
    }
  }
  lines.push("", "Field estimates use local token weights scaled to each tool total.");
  return lines.map(displayText).join("\n") + "\n";
}
