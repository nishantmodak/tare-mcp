import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import * as tare from "tare-mcp";

// Public names in the 0.9.0 declaration file. Additions are allowed.
export type {
  AnalyzedTool,
  AttributedMcpToolInput,
  CheckResult,
  ClaudeTokenizerMode,
  ClientContext,
  ClientOptions,
  ClientSelection,
  CompareOptions,
  Confidence,
  CostChange,
  DiffHumanReporterOptions,
  DiffOverlapCluster,
  DiffReportsOptions,
  DiffServer,
  DiffServerChange,
  DiffThresholdOptions,
  DiffTokenTotals,
  DiffTokenizer,
  DiffTool,
  DiffToolChange,
  DualTokenEstimate,
  InspectedServer,
  InspectionMode,
  McpToolDefinition,
  McpToolInput,
  MeasureToolsOptions,
  NormalizedServer,
  NumericDelta,
  Optimization,
  OverlapCluster,
  Profile,
  ProfileComparison,
  ProfileInputs,
  RepeatedGuidance,
  ReportTransportKind,
  TareConfig,
  TareDiffReport,
  TareReport,
  ThresholdResult,
  TokenCounter,
  TokenDelta,
  TokenEstimate,
  ToolBreakdown,
  ToolContextPayload,
  TransportKind,
  ValueDelta
} from "tare-mcp";

const names = [
  "LocalClaudeEstimator",
  "OpenAICl100kCounter",
  "OverlapDetector",
  "ReportLoadError",
  "TareReportSchema",
  "TokenEstimator",
  "VERSION",
  "analyzeServers",
  "buildRecommendations",
  "buildServerEnv",
  "checkProfiles",
  "compareProfiles",
  "configSchema",
  "costChanges",
  "createStaticInspection",
  "diffReports",
  "discoverConfigs",
  "discoverSessionServers",
  "evaluateDiffThresholds",
  "getDefaultConfigCandidates",
  "hasThresholdFailure",
  "inspectStdioServer",
  "inspectStreamableHttpServer",
  "loadReport",
  "measureTools",
  "mergeSessionServers",
  "normalizeServer",
  "overlapClusterIdentity",
  "parseConfigFile",
  "parseConfigText",
  "rankOptimizations",
  "renderBudgetFailure",
  "renderCheck",
  "renderClientComparison",
  "renderDiffHumanReport",
  "renderDiffJsonReport",
  "renderDiffMarkdown",
  "renderDiffThresholdFailure",
  "renderHumanReport",
  "renderJsonReport",
  "renderProfileBadge"
] satisfies (keyof typeof tare)[];
for (const name of names) assert.ok(Object.hasOwn(tare, name), "Missing runtime export " + name);

function json(path: string) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function cli(args: string[], status = 0, cwd = process.cwd()) {
  const result = spawnSync(resolve("node_modules/.bin/tare-mcp"), args, {
    cwd,
    env: { PATH: process.env.PATH, HOME: process.cwd(), CI: "true" },
    encoding: "utf8",
    timeout: 15000
  });
  if (result.error) throw result.error;
  assert.equal(result.status, status, args.join(" ") + "\n" + result.stderr);
  return result;
}

const basePath = "base.json";
const headPath = "0.9.0.report.json";
const baseline = "0.8.0.snapshot.json";
const config = "tare.config.json";
const policy: tare.TareConfig = tare.configSchema.parse(json(config));
const base: tare.TareReport = tare.TareReportSchema.parse(json(baseline).reports.standard);
writeFileSync(basePath, JSON.stringify(base));
const { report: head } = await tare.loadReport(headPath);
assert.equal(base.version, "0.8.0");
assert.equal(head.version, "0.9.0");
// Run the example from the tarball so a missing hidden config or server fails here.
const example = cli(
  ["explain", "--client", "all", "--strict", "--json"],
  0,
  "node_modules/tare-mcp/examples/client-context"
);
const live = tare.TareReportSchema.parse(JSON.parse(example.stdout));
assert.equal(live.version, tare.VERSION);
assert.deepEqual(live.summary.estimatedTokens, {
  ...head.summary.estimatedTokens,
  openaiO200k: 154
});
const profileDir = "node_modules/tare-mcp/examples/profiles";
const modernArgs = ["check", "--live", "--config", "tare.o200k.config.json", "--json"];
cli([...modernArgs, "--snapshot", "base.json"], 0, profileDir);
const modern = JSON.parse(
  cli([...modernArgs, "--baseline", "base.json"], 0, profileDir).stdout
) as tare.CheckResult;
assert.equal(modern.passed, true);
assert.deepEqual(
  modern.profiles.map((p) => [p.tokens, p.revisionDelta]),
  [
    [484, 0],
    [312, 0],
    [217, 0],
    [224, 0]
  ]
);
const rows = live.servers[0].clientContexts!;
assert.deepEqual(
  rows.map((row) => row.initialTokens),
  [1328, 7, 995, 892]
);
assert.deepEqual(
  rows.map((row) => row.initialInstructionLength),
  [6191, 30, 4096, 4096]
);
assert.deepEqual(
  head.servers[0].clientContexts?.map((row) => row.initialTokens),
  [1327, 6, 995, 889]
);
assert.equal(live.repeatedGuidance?.[0].estimatedSavings.claude, 14);
assert.equal(head.repeatedGuidance?.[0].estimatedSavings.claude, 14);

// The short server took an extra launch argument. Catalog growth and edit savings differ.
const diff: tare.TareDiffReport = tare.diffReports(base, head, {
  basePath,
  headPath,
  explain: true
});
assert.deepEqual(diff.summary.estimatedTokens.delta, { claude: 10, openaiCl100k: 9 });
assert.equal(diff.changes?.[0].path, "/inputSchema/properties/cursor/description");
const checked: tare.CheckResult = tare.checkProfiles(
  policy,
  { standard: head },
  { standard: base },
  true
);
assert.equal(checked.profiles[0].headroom, 0);
assert.equal(checked.passed, true);

assert.equal(cli(["--version"]).stdout.trim(), tare.VERSION);
const diffArgs = ["diff", basePath, headPath, "--strict", "--explain", "--json"];
const growth = cli([...diffArgs, "--max-token-increase", "9"], 1);
assert.equal(growth.stderr, "");
assert.deepEqual(JSON.parse(growth.stdout).summary, diff.summary);
assert.equal(JSON.parse(growth.stdout).thresholds[0].exceeded, true);

const checkArgs = ["check", "--config", config, "--explain", "--json"];
const check = cli([...checkArgs, "--baseline", baseline]);
assert.equal(check.stderr, "");
assert.deepEqual(JSON.parse(check.stdout), JSON.parse(JSON.stringify(checked)));

// A new budget must fail even if both sides of the comparison are identical.
cli([...checkArgs, "--snapshot", "current.json"]);
policy.profiles.standard.budget = 168;
writeFileSync(config, JSON.stringify(policy));
const over = JSON.parse(cli([...checkArgs, "--baseline", "current.json"], 1).stdout);
assert.equal(over.passed, false);
assert.equal(over.profiles[0].revisionDelta, 0);
assert.equal(over.profiles[0].budgetExceeded, true);

writeFileSync(basePath, JSON.stringify({ ...base, schemaVersion: 999 }));
await assert.rejects(tare.loadReport(basePath), tare.ReportLoadError);
const invalid = cli(diffArgs, 2);
assert.equal(invalid.stdout, "");
assert.match(invalid.stderr, /schemaVersion/);
console.log("Verified the installed CLI and Node API against 0.8.0 and 0.9.0.");
