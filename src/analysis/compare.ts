import type { TareReport } from "./types.js";

export const profileLabels = {
  standard: "Standard",
  readOnly: "Standard + read-only",
  codeMode: "Code mode",
  codeModeReadOnly: "Code mode + read-only"
} as const;

export type Profile = keyof typeof profileLabels;
export const profiles = Object.keys(profileLabels) as Profile[];
export type ProfileInputs<T> = { standard: T } & Partial<Record<Profile, T>>;
export type CompareOptions = {
  tokenizer?: "claude" | "openai";
  budget?: number;
  strict?: boolean;
};

function serverSet(report: TareReport): string {
  return JSON.stringify(report.servers.map((s) => JSON.stringify([s.name, s.transport])).sort());
}

function incompleteReason(report: TareReport, strict: boolean): string | undefined {
  const { summary, servers, metadata } = report;
  if (
    metadata.staticOnly ||
    summary.insufficientServers ||
    servers.some((s) => s.inspectionMode !== "live" && s.inspectionMode !== "programmatic")
  ) {
    return "Live inspection incomplete";
  }
  if (
    servers.some((s) => s.inspectionMode === "programmatic") &&
    metadata.inspectionMode !== "programmatic"
  ) {
    return "Cached session tools cannot establish a complete profile";
  }
  if (strict && (!summary.configFiles || servers.some((s) => s.inspectionMode !== "live"))) {
    return "Strict comparison requires live reports";
  }
  if (
    metadata.strictFailures?.length ||
    report.warnings.length ||
    servers.some((s) => s.warnings.length)
  ) {
    return "Inspection produced warnings or failures";
  }
  if (!servers.length || servers.some((s) => !s.tools.length)) return "Empty tool catalog";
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

export function compareProfiles(inputs: ProfileInputs<TareReport>, options: CompareOptions = {}) {
  const { tokenizer = "claude", budget, strict = false } = options;
  const requested = profiles.filter((p) => inputs[p]);
  if (!inputs.standard || requested.length < 2) {
    throw new Error("Compare requires a standard profile and at least one variant.");
  }
  if (tokenizer !== "claude" && tokenizer !== "openai") throw new Error("Invalid tokenizer.");
  if (budget !== undefined && (!Number.isSafeInteger(budget) || budget < 0))
    throw new Error("Invalid budget.");
  const key = tokenizer === "claude" ? "claude" : "openaiCl100k";
  const baselineReason = incompleteReason(inputs.standard, strict);
  const baseline = baselineReason ? null : inputs.standard.summary.estimatedTokens[key];
  const baselineServers = serverSet(inputs.standard);
  const rows = requested.map((profile) => {
    const report = inputs[profile]!;
    const reason =
      (profile === "standard" ? baselineReason : incompleteReason(report, strict)) ??
      (baseline !== null && serverSet(report) !== baselineServers
        ? "Server names or transports differ from standard"
        : null);
    const tokens = reason ? null : report.summary.estimatedTokens[key];
    const delta = tokens === null || baseline === null ? null : tokens - baseline;
    return {
      profile,
      tools: report.summary.tools,
      tokens,
      delta,
      deltaPercent: delta === null || !baseline ? null : Math.round((delta * 1000) / baseline) / 10,
      budgetExceeded: budget === undefined || tokens === null ? null : tokens > budget,
      reason
    };
  });
  return {
    tokenizer,
    budget,
    scope:
      "Upfront tool definitions and server metadata only. Runtime discovery and execution costs are excluded. Profile labels and access are unverified.",
    profiles: rows,
    passed: rows.every((r) => !r.reason && !r.budgetExceeded)
  };
}

export type ProfileComparison = ReturnType<typeof compareProfiles>;
