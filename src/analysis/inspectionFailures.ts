import type { TareReport } from "./types.js";

// Fixed diagnostics are safe for CI summaries. Never echo server errors here.
export function inspectionFailures(
  report: TareReport,
  {
    strict = true,
    requireEveryServer = false
  }: { strict?: boolean; requireEveryServer?: boolean } = {}
): string[] {
  const { summary, servers, metadata } = report;
  if (
    report.schemaVersion !== undefined &&
    (report.schemaVersion !== 1 || !report.provenance?.claude || !report.provenance.openaiCl100k)
  )
    return ["Unsupported report version or missing counting provenance."];
  const failures: string[] = [];
  const programmatic = metadata.inspectionMode === "programmatic";
  if (strict && programmatic) return ["Strict checks require live reports."];
  if (
    metadata.staticOnly ||
    metadata.inspectionMode === "static-only" ||
    summary.insufficientServers ||
    servers.some((s) => s.inspectionMode !== (programmatic ? "programmatic" : "live"))
  ) {
    failures.push("Live inspection incomplete for one or more servers.");
  }
  if (
    metadata.strictFailures?.length ||
    report.warnings.length ||
    servers.some((s) => s.warnings.length)
  ) {
    failures.push("Inspection produced warnings or failures. Check the report for details.");
  }
  if (!Number.isSafeInteger(summary.configFiles) || summary.configFiles < 0) {
    failures.push("Invalid config count.");
  } else if (!programmatic && !summary.configFiles) {
    failures.push("No MCP configuration found in the project. Check the working directory.");
  } else if (!servers.length && !report.warnings.length) {
    failures.push(programmatic ? "Empty tool catalog." : "No enabled MCP servers found.");
  } else if (
    servers.length &&
    (!summary.tools || (requireEveryServer && servers.some((s) => !s.tools.length)))
  ) {
    failures.push("No tools returned.");
  }
  if (failures.length) return failures;
  const issue = consistencyIssue(report);
  return issue ? [issue] : [];
}

function consistencyIssue({ servers, summary, metadata }: TareReport): string | undefined {
  for (const server of servers) {
    if (metadata.inspectionMode === "programmatic") {
      if (server.transport !== "programmatic") {
        return "Inconsistent programmatic inspection";
      }
    } else if (
      (server.transport !== "stdio" && server.transport !== "streamable-http") ||
      server.tools.some((t) => !t.hasInputSchema)
    ) {
      return "Live inspection incomplete";
    }
    if (!server.name.trim() || server.tools.some((t) => !t.name.trim())) {
      return "Missing tool or server name";
    }
  }
  if (
    summary.servers !== servers.length ||
    summary.tools !== servers.reduce((n, s) => n + s.tools.length, 0) ||
    servers.some(
      (s) =>
        s.toolCount !== s.tools.length ||
        new Set(s.tools.map((t) => t.name)).size !== s.tools.length
    ) ||
    new Set(servers.map((s) => s.name)).size !== servers.length
  ) {
    return "Inconsistent tool or server counts";
  }
  for (const key of ["claude", "openaiCl100k", "openaiO200k"] as const) {
    if (
      key === "openaiO200k" &&
      summary.estimatedTokens[key] === undefined &&
      !servers.some(
        (s) =>
          s.estimatedTokens[key] !== undefined ||
          s.tools.some((t) => t.estimatedTokens[key] !== undefined)
      )
    )
      continue;

    if (
      !Number.isSafeInteger(summary.estimatedTokens[key]) ||
      servers.some(
        (s) =>
          !Number.isSafeInteger(s.estimatedTokens[key]) ||
          s.tools.some(
            (t) => !Number.isSafeInteger(t.estimatedTokens[key]) || t.estimatedTokens[key]! <= 0
          ) ||
          s.tools.reduce((n, t) => n + t.estimatedTokens[key]!, 0) > s.estimatedTokens[key]!
      ) ||
      summary.estimatedTokens[key] !== servers.reduce((n, s) => n + s.estimatedTokens[key]!, 0)
    ) {
      return "Inconsistent token totals";
    }
  }
}
