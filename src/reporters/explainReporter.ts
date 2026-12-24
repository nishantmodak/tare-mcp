import { tokenLabel, tokenKey, readCount } from "../tokens/metrics.js";
import { contextLines } from "./clientReporter.js";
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
  const key = tokenKey(tokenizer);
  const label = tokenLabel(tokenizer);
  const total = readCount(report.summary.estimatedTokens, key);
  const tools = report.servers.flatMap((server) =>
    server.tools.map((tool) => ({
      name: `${server.name}.${tool.name}`,
      id: JSON.stringify([server.name, tool.name]),
      tokens: readCount(tool.estimatedTokens, key),
      breakdown: tool.breakdown
    }))
  );
  const toolTokens = tools.reduce((sum, tool) => sum + tool.tokens, 0);
  const lines = [
    `tare-mcp explain — ${label} token estimates`,
    "",
    `~${format(total)} total = ${format(toolTokens)} in tool definitions + ${format(total - toolTokens)} in server metadata`
  ];
  if (key === "claude")
    lines.push(
      `Catalog counter: ${report.provenance?.claude ?? "unknown"}${report.provenance?.claude?.startsWith("local") ? " (heuristic)" : ""}`
    );
  lines.push(...contextLines(report));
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
    fields.sort(
      (a, b) => readCount(breakdown.fields[b], key) - readCount(breakdown.fields[a], key)
    );
    for (const field of fields) {
      const count = readCount(breakdown.fields[field], key);
      if (!count) continue;
      const percent = Math.round((100 * count) / tokens);
      lines.push(
        `  ${labels[field].padEnd(18)} ${format(count).padStart(7)}  ${String(percent).padStart(3)}%`
      );
    }
    const contributors = breakdown.schemaContributors
      .filter((section) => readCount(section.estimatedTokens, key) > 0)
      .sort((a, b) => readCount(b.estimatedTokens, key) - readCount(a.estimatedTokens, key));
    if (contributors.length) {
      lines.push("  Largest schema sections (included above)");
      for (const section of contributors) {
        lines.push(
          `    ${format(readCount(section.estimatedTokens, key)).padStart(6)}  ${section.path}`
        );
      }
    }
  }
  const ids = new Set(selected.map((tool) => tool.id));
  const passage = (s: string) =>
    process.env.CI || process.env.GITHUB_ACTIONS ? "" : "  " + JSON.stringify(s);
  const duplicates =
    report.repeatedGuidance?.filter(
      (item) =>
        (!options.tool && options.top === undefined) ||
        ids.has(JSON.stringify([item.server, item.tool]))
    ) ?? [];
  if (duplicates.length) {
    const displayed = duplicates.slice(0, options.top ?? 5);
    lines.push("", `Repeated guidance (local ${label} estimates, review before editing)`);
    const clipped = new Set<string>();
    for (const server of report.servers) {
      for (const row of server.clientContexts ?? []) {
        for (const tool of row.tools) {
          if (tool.descriptionVisible < tool.descriptionLength)
            clipped.add(JSON.stringify([server.name, tool.name]));
        }
      }
    }
    for (const item of displayed) {
      lines.push(
        `  ${item.server}.${item.tool}  ${format(readCount(item.before, key))} → ${format(readCount(item.after, key))} (~${readCount(item.estimatedSavings, key)} fewer tokens)`
      );
      if (clipped.has(JSON.stringify([item.server, item.tool]))) {
        lines.push(
          "    A client truncates this tool description. Verify the retained passage is visible."
        );
      }
      for (const m of item.matches.slice(0, 3)) {
        lines.push(
          `    Retained ${m.toolPath}${passage(m.toolPassage)}`,
          `    Simulated removal from ${m.parameterPath}${passage(m.parameterPassage)}`
        );
      }
      if (item.matches.length > 3)
        lines.push(`    ${item.matches.length - 3} more matches in --json.`);
    }
    const savings = duplicates.reduce((sum, d) => sum + readCount(d.estimatedSavings, key), 0);
    lines.push(
      duplicates.length === 1
        ? "  Check that tool selection and arguments still work."
        : `  Potential savings across ${duplicates.length} tools ~${format(savings)} tokens. Check that tool selection and arguments still work.`
    );
  }
  const suggestions =
    report.optimizations?.filter((item) => ids.has(JSON.stringify([item.server, item.tool]))) ?? [];
  if (suggestions.length) {
    lines.push("", "Where to trim first (current costs, savings depend on the edit)");
    for (const item of suggestions) {
      lines.push(
        `  ${item.server}.${item.tool} ${item.path}  ~${format(readCount(item.estimatedTokens, key))} tokens`,
        `    ${item.message}`
      );
    }
  }
  lines.push("", "Field estimates use local token weights scaled to each tool total.");
  return lines.map(displayText).join("\n") + "\n";
}
