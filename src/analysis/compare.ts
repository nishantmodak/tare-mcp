import { type Tokenizer, tokenizers, tokenKey, readCount } from "../tokens/metrics.js";
import { compatibleCounts } from "../diff/costChanges.js";
import { inspectionFailures } from "./inspectionFailures.js";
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
  tokenizer?: Tokenizer;
  budget?: number;
  strict?: boolean;
  budgets?: Partial<Record<Profile, number>>;
};

export function compareProfiles(inputs: ProfileInputs<TareReport>, options: CompareOptions = {}) {
  if (!profiles.some((p) => p !== "standard" && inputs[p] !== undefined))
    throw new Error("Compare requires a standard profile and at least one variant.");
  return evaluateProfiles(inputs, options);
}

// A configured check may have only the standard profile.
export function evaluateProfiles(inputs: ProfileInputs<TareReport>, options: CompareOptions = {}) {
  const { tokenizer = "claude", budget, strict = false } = options;
  if (typeof strict !== "boolean") throw new Error("Invalid strict option.");
  const requested = profiles.filter((p) => inputs[p] !== undefined);
  if (requested.some((p) => !inputs[p])) throw new Error("Each supplied profile needs a report.");
  if (!inputs.standard) {
    throw new Error("Compare requires a standard profile and at least one variant.");
  }
  if (!tokenizers.includes(tokenizer)) throw new Error("Invalid tokenizer.");
  if (budget !== undefined && (!Number.isSafeInteger(budget) || budget < 0)) {
    throw new Error("Invalid budget.");
  }
  for (const [profile, limit] of Object.entries(options.budgets ?? {})) {
    if (!requested.includes(profile as Profile) || !Number.isSafeInteger(limit) || limit < 0)
      throw new Error("Invalid profile budget.");
  }
  const key = tokenKey(tokenizer);
  const validation = { strict, requireEveryServer: true };
  const baselineReason = inspectionFailures(inputs.standard, validation)[0];
  const baseline = baselineReason ? null : readCount(inputs.standard.summary.estimatedTokens, key);
  const baselineServers = new Map(inputs.standard.servers.map((s) => [s.name, s.transport]));
  const rows = requested.map((profile) => {
    const report = inputs[profile]!;
    const failure =
      profile === "standard" ? baselineReason : inspectionFailures(report, validation)[0];
    const sameServers =
      report.servers.length === baselineServers.size &&
      report.servers.every((server) => baselineServers.get(server.name) === server.transport);
    const limit = options.budgets?.[profile] ?? budget;
    const reason =
      failure ??
      (!compatibleCounts(inputs.standard, report, tokenizer)
        ? "Different token counting methods."
        : undefined) ??
      (baseline !== null && !sameServers
        ? "Server names or transports differ from standard"
        : null);
    const tokens = reason ? null : readCount(report.summary.estimatedTokens, key);
    const delta = tokens === null || baseline === null ? null : tokens - baseline;
    return {
      profile,
      tools: report.servers.reduce((n, server) => n + server.tools.length, 0),
      tokens,
      delta,
      deltaPercent: delta === null || !baseline ? null : Math.round((delta * 1000) / baseline) / 10,
      budget: limit,
      headroom: limit === undefined || tokens === null ? null : limit - tokens,
      budgetExceeded: limit === undefined || tokens === null ? null : tokens > limit,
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
