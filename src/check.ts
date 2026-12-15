import { parseConfigFile, type ParsedConfig } from "./discovery/parseConfig.js";
import { execFileSync } from "node:child_process";
import { readFile, writeFile, realpath } from "node:fs/promises";
import { z } from "zod";
import {
  evaluateProfiles,
  profiles,
  type Profile,
  type ProfileInputs
} from "./analysis/compare.js";
import type { TareReport } from "./analysis/types.js";
import { configSchema, loadConfig, profileFiles, projectFile, type TareConfig } from "./config.js";
import { TareReportSchema } from "./diff/loadReport.js";
import { compatibleCounts, costChanges } from "./diff/costChanges.js";
import { diffSummary } from "./diff/diffReports.js";
import { evaluateGrowthThresholds } from "./diff/thresholds.js";
import type { DiffTokenizer, ThresholdResult } from "./diff/diffTypes.js";
import { renderCheck, renderProfileBadge } from "./reporters/markdown.js";
import { writeSvg } from "./reporters/budgetBadge.js";
import { VERSION } from "./version.js";

export type Reports = ProfileInputs<TareReport>;
const snapshotSchema = z.strictObject({
  schemaVersion: z.literal(1),
  reports: z.strictObject({
    standard: TareReportSchema,
    readOnly: TareReportSchema.optional(),
    codeMode: TareReportSchema.optional(),
    codeModeReadOnly: TareReportSchema.optional()
  })
});

function revision(cwd: string) {
  try {
    const value = execFileSync("git", ["rev-parse", "--verify", "HEAD"], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"]
    }).trim();
    if (/^[a-f0-9]{40,64}$/.test(value)) return value;
  } catch {
    /* A packaged example need not be in a repository. */
  }
  return undefined;
}

function assertProfileSet(config: TareConfig, reports: Reports) {
  if (profiles.some((p) => !!config.profiles[p] !== !!reports[p]))
    throw new Error("Profile set differs from the configured policy.");
}

export function checkProfiles(config: TareConfig, head: Reports, base?: Reports, explain = false) {
  config = configSchema.parse(config);
  const tokenizer = config.tokenizer ?? "claude";
  const requested = profiles.filter((p) => config.profiles[p]);
  assertProfileSet(config, head);
  if (base) assertProfileSet(config, base);
  const budgets: Partial<Record<Profile, number>> = {};
  for (const p of requested) {
    const value = config.profiles[p]?.budget ?? config.budget;
    if (value !== undefined) budgets[p] = value;
  }
  const result = evaluateProfiles(head, { tokenizer, strict: true, budgets });
  const previous = base && evaluateProfiles(base, { tokenizer, strict: true });
  const warnings = new Set<string>();
  const rows = result.profiles.map((row, i) => {
    const p = row.profile;
    const current = head[p]!;
    const prior = base?.[p];
    const limits = { ...config.regression, ...config.profiles[p]?.regression };
    if (!prior && Object.keys(limits).length)
      throw new Error("Regression limits require a baseline.");
    const old = previous?.profiles[i];
    const incompatible = prior && !compatibleCounts(prior, current, tokenizer);
    if (!current.provenance || (prior && !prior.provenance))
      warnings.add("Legacy report without counting provenance. Verify the tokenizer settings.");
    if (
      explain &&
      [current, prior].some((r) =>
        r?.servers.some((s) => s.tools.some((t) => !t.breakdown?.sections))
      )
    )
      warnings.add(
        "Partial attribution. Use explained reports on both revisions for nested field costs."
      );
    const reason =
      row.reason ??
      (old?.reason
        ? "Incomplete baseline."
        : incompatible
          ? "Different token counting methods."
          : null);
    const baseTokens = old?.tokens ?? null;
    const delta =
      reason || baseTokens === null || row.tokens === null ? null : row.tokens - baseTokens;
    let thresholds: ThresholdResult[] = [];
    if (prior && !reason && Object.keys(limits).length) {
      thresholds = evaluateGrowthThresholds(diffSummary(prior, current), { ...limits, tokenizer });
    }
    const changes = prior && !reason ? costChanges(prior, current, tokenizer, explain) : [];
    return {
      ...row,
      reason,
      baseTokens,
      revisionDelta: delta,
      revisionPercent:
        delta === null || !baseTokens ? null : Math.round((delta * 1000) / baseTokens) / 10,
      thresholds,
      changes,
      provenance: current.provenance,
      baseProvenance: prior?.provenance,
      passed: !reason && !row.budgetExceeded && !thresholds.some((t) => t.exceeded)
    };
  });
  return {
    schemaVersion: 1,
    version: VERSION,
    tokenizer,
    profiles: rows,
    scope: result.scope,
    passed: rows.every((r) => r.passed),
    warnings: [...warnings],
    changed: rows.some(
      (r) => r.revisionDelta !== null && (r.revisionDelta !== 0 || r.changes.length > 0)
    )
  };
}
export type CheckResult = ReturnType<typeof checkProfiles>;

type CheckOptions = {
  config: string;
  baseline?: string;
  baseDirectory?: string;
  snapshot?: string;
  live?: boolean;
  explain?: boolean;
  json?: boolean;
  markdown?: boolean;
  badge?: string;
  timeout: number;
  tokenizer?: DiffTokenizer;
};
type Inspect = (config: ParsedConfig, tokenizer: DiffTokenizer, cwd: string) => Promise<TareReport>;

// Read all profile inputs once before either checkout can start a server.
async function prepare(config: TareConfig, directory: string, inspect?: Inspect) {
  const files = await profileFiles(config, directory);
  const saved: Partial<Reports> = {};
  const live = new Map<Profile, ParsedConfig>();
  for (const profile of profiles) {
    const file = files[profile];
    if (!file) continue;
    if (inspect) {
      const parsed = await parseConfigFile(file);
      if (parsed.warnings.length || !parsed.servers.some((s) => !s.disabled))
        throw new Error(`Invalid ${profile} MCP config. Check the server definitions.`);
      live.set(profile, parsed);
    } else {
      try {
        saved[profile] = TareReportSchema.parse(JSON.parse(await readFile(file, "utf8")));
      } catch {
        throw new Error(`Invalid ${profile} report. Use --live only with trusted MCP configs.`);
      }
    }
  }
  return async () => {
    if (!inspect) return saved as Reports;
    const reports: Partial<Reports> = {};
    const sha = revision(directory);
    for (const [profile, parsed] of live) {
      const report = await inspect(parsed, config.tokenizer ?? "claude", directory);
      if (report.provenance && sha) report.provenance.revision = sha;
      reports[profile] = report;
    }
    return reports as Reports;
  };
}

export async function runCheck(opts: CheckOptions, inspect: Inspect) {
  if (opts.snapshot && !opts.snapshot.endsWith(".json"))
    throw new Error("Use a new .json snapshot path.");
  const config = await loadConfig(opts.config);
  if (opts.tokenizer) config.tokenizer = opts.tokenizer;
  if (opts.baseline && opts.baseDirectory)
    throw new Error("Choose a snapshot or a base directory.");
  if (opts.json && opts.markdown) throw new Error("Choose --json or --markdown.");
  if (
    opts.badge &&
    (!opts.badge.endsWith(".svg") ||
      Object.values(config.profiles).some((p) => (p.budget ?? config.budget) === undefined))
  )
    throw new Error("A multi-profile .svg badge requires every budget.");
  const limits = [config.regression, ...Object.values(config.profiles).map((p) => p.regression)];
  if (
    !opts.baseline &&
    !opts.baseDirectory &&
    limits.some((l) => l && Object.keys(l).length) &&
    !opts.snapshot
  )
    throw new Error("Regression limits require a baseline.");
  const root = await realpath(".");
  const live = opts.live ? inspect : undefined;
  const readHead = await prepare(config, root, live);
  let base: Reports | undefined;
  if (opts.baseline) {
    try {
      const source = await projectFile(root, opts.baseline);
      base = snapshotSchema.parse(JSON.parse(await readFile(source, "utf8"))).reports;
    } catch {
      throw new Error("Invalid baseline snapshot. Generate it with check --snapshot.");
    }
    assertProfileSet(config, base);
  } else if (opts.baseDirectory) {
    const directory = await realpath(opts.baseDirectory);
    if (directory === root) throw new Error("Use a separate checkout for --base-directory.");
    const readBase = await prepare(config, directory, live);
    base = await readBase();
  }
  const head = await readHead();
  const snapshotOnly = !base && !!opts.snapshot;
  if (snapshotOnly) {
    delete config.regression;
    for (const spec of Object.values(config.profiles)) delete spec.regression;
  }
  const result = checkProfiles(config, head, base, opts.explain);
  if (snapshotOnly)
    result.warnings.push("Snapshot creation only. Regression limits were not evaluated.");
  if (opts.snapshot) {
    if (result.profiles.every((p) => !p.reason))
      await writeFile(opts.snapshot, JSON.stringify({ schemaVersion: 1, reports: head }) + "\n", {
        flag: "wx",
        mode: 0o600
      });
  }
  process.stdout.write(opts.json ? JSON.stringify(result, null, 2) + "\n" : renderCheck(result));
  if (opts.badge) await writeSvg(opts.badge, renderProfileBadge(result));
  return result.passed ? 0 : 1;
}
