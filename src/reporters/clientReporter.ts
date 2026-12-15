import type { TareReport } from "../analysis/types.js";
import { displayText } from "./displayText.js";

export function contextLines(report: TareReport): string[] {
  const lines: string[] = [];
  for (const server of report.servers) {
    if (!server.clientContexts?.length) continue;
    lines.push("", `Client estimates for ${server.name} (instructions and tool definitions only)`);
    for (const row of server.clientContexts) {
      const codex = row.client === "codex",
        preview = codex && row.loading === "deferred";
      const label = codex ? "Codex CLI" : "Claude Code";
      const value =
        row.initialTokens === null
          ? "unknown"
          : `~${row.initialTokens.toLocaleString("en-US")} tokens`;
      lines.push(`  ${label} ${row.version} · ${row.loading} · initial ${value} (${row.counter})`);
      if (row.instructionLength === null || row.initialInstructionLength === null) {
        lines.push("    Server instructions unknown. Supply the initialize result for a total.");
      } else if (row.instructions === "absent") lines.push("    No server instructions.");
      else if (preview) {
        lines.push(
          `    First-line preview ${row.initialInstructionLength} of ${row.instructionLength} ${row.unit}${row.previewEllipsis ? " plus ellipsis" : ""}. Full instructions after a match (~${row.matchedInstructionTokens} tokens).`
        );
      } else {
        const excess = row.instructionLength - row.initialInstructionLength;
        lines.push(
          `    Instructions ${row.initialInstructionLength} of ${row.instructionLength} ${row.unit}${excess ? " (" + excess + " beyond the limit)" : ""}`
        );
      }
      if (
        row.instructionLength !== null &&
        row.initialInstructionLength !== null &&
        row.initialInstructionLength < row.instructionLength
      ) {
        lines.push(
          preview
            ? "    Check that the first line says when to use this server."
            : "    Check whether required guidance falls after the cutoff."
        );
      }
      for (const tool of row.tools) {
        if (tool.descriptionVisible < tool.descriptionLength)
          lines.push(
            `    ${tool.name} description cut to ${tool.descriptionVisible} of ${tool.descriptionLength} ${row.unit}.`
          );
        if (row.searchMatchLimit !== null && tool.descriptionLength > row.searchMatchLimit)
          lines.push(
            `    ${tool.name} search matches only the first ${row.searchMatchLimit} ${row.unit}.`
          );
      }
      if (row.loading === "deferred" && row.tools.length) {
        const largest = row.tools.reduce((a, b) =>
          a.definitionTokens >= b.definitionTokens ? a : b
        );
        lines.push(
          `    Largest deferred definition ${largest.name} ~${largest.definitionTokens} tokens.`
        );
      }
    }
  }
  return lines;
}

export function renderClientComparison(report: TareReport): string {
  const rows = contextLines(report);
  return (
    [
      "tare-mcp compare-clients",
      `Catalog ~${report.summary.estimatedTokens.claude.toLocaleString("en-US")} Claude tokens · ~${report.summary.estimatedTokens.openaiCl100k.toLocaleString("en-US")} cl100k tokens`,
      "Estimates exclude client framing. Actual task usage requires a trace.",
      ...report.warnings.map((w) => `Warning: ${w}`),
      ...(rows.length ? rows : ["No servers to compare."])
    ]
      .map(displayText)
      .join("\n") + "\n"
  );
}
