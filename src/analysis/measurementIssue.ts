import type { TareReport } from "./types.js";

// A strict budget or regression check must not accept partial or contradictory totals.
export function measurementIssue(
  report: TareReport,
  { strict, requireEveryServer = false }: { strict: boolean; requireEveryServer?: boolean }
): string | undefined {
  const { summary, servers, metadata } = report;
  if (
    metadata.staticOnly ||
    metadata.inspectionMode === "static-only" ||
    summary.insufficientServers !== 0
  ) {
    return "Live inspection incomplete";
  }
  const programmatic = metadata.inspectionMode === "programmatic";
  if (strict && programmatic) return "Strict checks require live reports";
  if (
    metadata.strictFailures?.length ||
    report.warnings.length ||
    servers.some((s) => s.warnings.length)
  ) {
    return "Inspection produced warnings or failures";
  }
  if (
    !servers.length ||
    !summary.tools ||
    (requireEveryServer && servers.some((s) => !s.tools.length))
  ) {
    return "Empty tool catalog";
  }
  if (!Number.isSafeInteger(summary.configFiles) || summary.configFiles < (programmatic ? 0 : 1)) {
    return "Invalid config count";
  }
  for (const server of servers) {
    if (programmatic) {
      if (server.inspectionMode !== "programmatic" || server.transport !== "programmatic") {
        return "Inconsistent programmatic inspection";
      }
    } else if (
      server.inspectionMode !== "live" ||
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
  for (const key of ["claude", "openaiCl100k"] as const) {
    if (
      !Number.isSafeInteger(summary.estimatedTokens[key]) ||
      servers.some(
        (s) =>
          !Number.isSafeInteger(s.estimatedTokens[key]) ||
          s.tools.some(
            (t) => !Number.isSafeInteger(t.estimatedTokens[key]) || t.estimatedTokens[key] <= 0
          ) ||
          s.tools.reduce((n, t) => n + t.estimatedTokens[key], 0) > s.estimatedTokens[key]
      ) ||
      summary.estimatedTokens[key] !== servers.reduce((n, s) => n + s.estimatedTokens[key], 0)
    ) {
      return "Inconsistent token totals";
    }
  }
}
