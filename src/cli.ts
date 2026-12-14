import { Command } from "commander";
import { z } from "zod";
import { compareProfiles, profiles, type ProfileInputs } from "./analysis/compare.js";
import { loadProfile } from "./api/loadProfile.js";
import { displayText } from "./reporters/displayText.js";
import { renderComparison } from "./reporters/compareReporter.js";
import { measurementIssue } from "./analysis/measurementIssue.js";
import { analyzeServers } from "./analysis/analyze.js";
import type { TareReport } from "./analysis/types.js";
import { discoverConfigs, discoverProjectConfigs } from "./discovery/discoverConfigs.js";
import { discoverSessionServers, mergeSessionServers } from "./discovery/discoverSessionServers.js";
import { parseConfigFile } from "./discovery/parseConfig.js";
import { buildDiffRecommendations, diffReports } from "./diff/diffReports.js";
import { loadReport, ReportLoadError } from "./diff/loadReport.js";
import { evaluateDiffThresholds, hasThresholdFailure } from "./diff/thresholds.js";
import type { DiffTokenizer } from "./diff/diffTypes.js";
import type { NormalizedServer, InspectedServer } from "./inspectors/types.js";
import { createStaticInspection } from "./inspectors/staticInspector.js";
import { inspectStdioServer } from "./inspectors/stdioMcpInspector.js";
import { inspectStreamableHttpServer } from "./inspectors/streamableHttpMcpInspector.js";
import { writeBudgetBadge } from "./reporters/budgetBadge.js";
import {
  renderDiffHumanReport,
  renderDiffThresholdFailure
} from "./reporters/diffHumanReporter.js";
import { renderDiffJsonReport } from "./reporters/diffJsonReporter.js";
import { renderExplanation, type ExplainOptions } from "./reporters/explainReporter.js";
import {
  budgetActual,
  renderBudgetFailure,
  renderHumanReport,
  type BudgetTokenizer
} from "./reporters/humanReporter.js";
import { renderJsonReport } from "./reporters/jsonReporter.js";
import { TokenEstimator } from "./tokens/countTokens.js";
import type { ClaudeTokenizerMode } from "./tokens/types.js";
import { expandHome } from "./utils/fs.js";
import { VERSION } from "./version.js";
import { runHook } from "./hook/hookCommand.js";

const CliOptionsSchema = z.object({
  noExec: z.boolean().default(false),
  strict: z.boolean().default(false),
  badge: z.string().min(1).optional(),
  timeout: z.coerce.number().int().positive().default(5000),
  budget: z.coerce.number().int().positive().optional(),
  tokenizer: z.enum(["claude", "openai"]).default("claude"),
  json: z.boolean().default(false),
  claudeTokenizer: z.enum(["local", "api"]).default("local")
});

type CliOptions = z.infer<typeof CliOptionsSchema>;

const DiffOptionsSchema = z.object({
  strict: z.boolean().default(false),
  base: z.string().optional(),
  head: z.string().optional(),
  json: z.boolean().default(false),
  maxTokenIncrease: z.coerce.number().int().nonnegative().optional(),
  maxToolIncrease: z.coerce.number().int().nonnegative().optional(),
  maxServerIncrease: z.coerce.number().int().nonnegative().optional(),
  maxOverlapIncrease: z.coerce.number().int().nonnegative().optional(),
  tokenizer: z.enum(["claude", "openai"]).default("claude")
});

type DiffOptions = z.infer<typeof DiffOptionsSchema>;

class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UsageError";
  }
}

function normalizeRawOptions(rawOptions: unknown): unknown {
  const raw =
    rawOptions && typeof rawOptions === "object" ? (rawOptions as Record<string, unknown>) : {};
  return {
    ...raw,
    noExec: raw.noExec ?? raw.exec === false
  };
}

function mergeDiffRawOptions(rawOptions: unknown, rootOptions: unknown): unknown {
  const raw =
    rawOptions && typeof rawOptions === "object" ? (rawOptions as Record<string, unknown>) : {};
  const root =
    rootOptions && typeof rootOptions === "object" ? (rootOptions as Record<string, unknown>) : {};

  return {
    ...raw,
    strict: raw.strict === true || root.strict === true,
    json: raw.json === true || root.json === true,
    tokenizer: raw.tokenizer ?? root.tokenizer
  };
}

function status(message: string): void {
  process.stderr.write(`${displayText(message)}\n`);
}

function printInspectionWarning(server: string, inspected: InspectedServer): void {
  if (inspected.inspectionMode === "live" || inspected.warnings.length === 0) {
    return;
  }

  status(`⚠ ${server}: ${inspected.warnings[0]}`);
  for (const warning of inspected.warnings.slice(1, 4)) {
    status(`  ${warning}`);
  }
}

async function inspectServer(
  server: NormalizedServer,
  options: CliOptions
): Promise<InspectedServer> {
  if (options.noExec) {
    return createStaticInspection(server);
  }

  if (server.transport === "stdio") {
    status(`Inspecting ${server.name} via stdio...`);
    const inspected = await inspectStdioServer(server, { timeoutMs: options.timeout });
    printInspectionWarning(server.name, inspected);
    return inspected;
  }

  if (server.transport === "streamable-http" || server.transport === "http") {
    status(`Inspecting ${server.name} via streamable-http...`);
    const inspected = await inspectStreamableHttpServer(server, { timeoutMs: options.timeout });
    printInspectionWarning(server.name, inspected);
    return inspected;
  }

  const inspected = createStaticInspection(server, "fallback-static-insufficient", [
    `${server.transport ?? "unknown"} transport is unsupported.`,
    "Static fallback cannot see actual tool definitions.",
    "Run again with a stdio or Streamable HTTP MCP server config."
  ]);
  printInspectionWarning(server.name, inspected);
  return inspected;
}

function inspectionFailures(report: TareReport): string[] {
  const failures: string[] = [];
  if (report.summary.configFiles === 0) {
    failures.push("No MCP configuration found in the project. Check the working directory.");
  } else if (report.summary.servers === 0) {
    failures.push("No enabled MCP servers found.");
  } else if (report.summary.tools === 0) {
    failures.push("No tools returned.");
  }
  if (
    report.metadata.staticOnly ||
    report.summary.insufficientServers > 0 ||
    report.servers.some((server) => server.inspectionMode !== "live")
  ) {
    failures.push("Live inspection incomplete for one or more servers.");
  }
  if (
    report.warnings.length > 0 ||
    report.servers.some((server) => server.inspectionMode === "live" && server.warnings.length > 0)
  ) {
    failures.push("Inspection produced warnings. Check the report for details.");
  }
  if (!failures.length) {
    const issue = measurementIssue(report, { strict: true });
    if (issue) failures.push(issue);
  }
  return failures;
}

async function inspectConfigs(
  discovered: { paths: string[]; warnings: string[] },
  options: CliOptions,
  {
    includeSessions = false,
    explain = false,
    comparing = false
  }: { includeSessions?: boolean; explain?: boolean; comparing?: boolean } = {}
): Promise<TareReport> {
  const parsedConfigs = await Promise.all(
    discovered.paths.map((configPath) => parseConfigFile(configPath))
  );
  const parseWarnings = parsedConfigs.flatMap((config) => config.warnings);
  // A malformed argument or header can change which profile a server exposes.
  // Keep the warnings in the result, but never run a partially parsed profile.
  const servers = parsedConfigs
    .filter((config) => !comparing || config.warnings.length === 0)
    .flatMap((config) => config.servers)
    .filter((server) => !server.disabled);

  const inspectedServers: InspectedServer[] = [];
  for (const server of servers) {
    inspectedServers.push(await inspectServer(server, options));
  }

  // Cached desktop tools cannot establish that a CI runner inspected the configured servers.
  const allInspectedServers = !includeSessions
    ? inspectedServers
    : mergeSessionServers(inspectedServers, (await discoverSessionServers()).servers);

  const tokenWarnings: string[] = [];
  const envClaudeTokenizer =
    process.env.TARE_CLAUDE_TOKENIZER === "api" || process.env.TARE_CLAUDE_TOKENIZER === "local"
      ? process.env.TARE_CLAUDE_TOKENIZER
      : undefined;
  const report = await analyzeServers(
    allInspectedServers,
    new TokenEstimator({
      claudeTokenizerMode: (envClaudeTokenizer ?? options.claudeTokenizer) as ClaudeTokenizerMode,
      anthropicApiKey: process.env.ANTHROPIC_API_KEY,
      anthropicModel: process.env.TARE_ANTHROPIC_MODEL,
      anthropicDisabled: process.env.TARE_DISABLE_ANTHROPIC_TOKEN_API === "1",
      timeoutMs: options.timeout,
      onWarning: (warning) => tokenWarnings.push(warning)
    }),
    {
      explain,
      tokenizer: options.tokenizer,
      configFiles: discovered.paths.length,
      staticOnly: options.noExec,
      warnings: [...discovered.warnings, ...parseWarnings]
    }
  );
  // Token warnings are emitted during analyzeServers while payloads are counted.
  // Append them after analysis so JSON/human reports include opt-in API fallback notices.
  report.warnings.push(...tokenWarnings);
  return report;
}

function profileFile(value: string, previous?: string): string {
  if (previous !== undefined || !value.trim()) {
    throw new UsageError("Supply exactly one non-empty file path per profile.");
  }
  return value;
}

async function runCompare(
  files: ProfileInputs<string> & { live?: boolean },
  raw: unknown
): Promise<number> {
  const options = CliOptionsSchema.parse(normalizeRawOptions(raw));
  if (!files.readOnly && !files.codeMode && !files.codeModeReadOnly) {
    throw new UsageError(
      "Supply --read-only, --code-mode or --code-mode-read-only alongside --standard."
    );
  }
  if (files.live && options.noExec) throw new UsageError("--live conflicts with --no-exec.");
  if (options.badge) throw new UsageError("Use --badge with a single inspection.");
  if (!files.live && options.claudeTokenizer === "api") {
    throw new UsageError("Offline comparison uses saved estimates or local token counts.");
  }
  const read = async (name: string) => {
    const path = expandHome(name);
    return files.live
      ? inspectConfigs({ paths: [path], warnings: [] }, options, { comparing: true })
      : loadProfile(path);
  };
  const reports: ProfileInputs<TareReport> = { standard: await read(files.standard) };
  for (const profile of profiles) {
    const file = files[profile];
    if (profile !== "standard" && file) reports[profile] = await read(file);
  }
  const result = compareProfiles(reports, options);
  process.stdout.write(
    options.json ? JSON.stringify(result, null, 2) + "\n" : renderComparison(result)
  );
  return result.passed ? 0 : 1;
}

async function run(rawOptions: unknown, explain?: ExplainOptions): Promise<number> {
  const options = CliOptionsSchema.parse(normalizeRawOptions(rawOptions));
  if (options.json && (explain?.tool || explain?.top !== undefined)) {
    throw new UsageError(
      "JSON reports include all tools. Omit the tool selector and --top with --json."
    );
  }
  if (options.badge && options.budget === undefined) {
    throw new UsageError("--badge requires --budget.");
  }
  if (options.badge && !options.badge.toLowerCase().endsWith(".svg")) {
    throw new UsageError("--badge requires an .svg output path.");
  }
  const discovered = options.strict ? await discoverProjectConfigs() : await discoverConfigs();
  const report = await inspectConfigs(discovered, options, {
    includeSessions: !options.strict,
    explain: explain !== undefined
  });
  const failures = inspectionFailures(report);
  if (options.strict) {
    report.metadata.strictFailures = failures;
    for (const failure of failures) {
      status(`FAILED: --strict: ${failure}`);
    }
  }

  const budgetTokenizer = options.tokenizer as BudgetTokenizer;
  const actual = budgetActual(report, budgetTokenizer);
  const budgetExceeded = options.budget !== undefined && actual > options.budget;
  if (options.budget !== undefined) {
    report.metadata.budgetTokens = options.budget;
    report.metadata.budgetTokenizer = budgetTokenizer;
    report.metadata.budgetExceeded = budgetExceeded;
  }

  if (options.json) {
    process.stdout.write(renderJsonReport(report));
  } else {
    process.stdout.write(
      explain ? renderExplanation(report, budgetTokenizer, explain) : renderHumanReport(report)
    );
    if (options.budget !== undefined && budgetExceeded) {
      process.stdout.write(renderBudgetFailure(report, options.budget, budgetTokenizer));
    }
  }

  if (options.badge && options.budget !== undefined) {
    await writeBudgetBadge(
      options.badge,
      failures.length ? undefined : actual,
      options.budget,
      budgetTokenizer
    );
  }
  return budgetExceeded || (options.strict && failures.length > 0) ? 1 : 0;
}

async function runDiff(
  baseArg: string | undefined,
  headArg: string | undefined,
  rawOptions: unknown
): Promise<number> {
  try {
    const options = DiffOptionsSchema.parse(rawOptions);
    const paths = normalizeDiffPaths(baseArg, headArg, options);
    const [base, head] = await Promise.all([
      loadReport(expandHome(paths.basePath)),
      loadReport(expandHome(paths.headPath))
    ]);
    if (options.strict) {
      for (const input of [base, head]) {
        const failures = inspectionFailures(input.report);
        if (failures.length > 0) {
          throw new ReportLoadError(
            input.path,
            `${input.path} failed --strict. ${failures.join(" ")}`
          );
        }
      }
    }
    const tokenizer = options.tokenizer as DiffTokenizer;
    const report = diffReports(base.report, head.report, {
      basePath: base.path,
      headPath: head.path,
      tokenizer
    });

    report.thresholds = evaluateDiffThresholds(report, {
      maxTokenIncrease: options.maxTokenIncrease,
      maxToolIncrease: options.maxToolIncrease,
      maxServerIncrease: options.maxServerIncrease,
      maxOverlapIncrease: options.maxOverlapIncrease,
      tokenizer
    });
    report.recommendations = buildDiffRecommendations(report, tokenizer);

    if (options.json) {
      process.stdout.write(renderDiffJsonReport(report));
    } else {
      process.stdout.write(renderDiffHumanReport(report, { tokenizer: options.tokenizer }));
      process.stdout.write(renderDiffThresholdFailure(report, { tokenizer: options.tokenizer }));
    }

    return hasThresholdFailure(report) ? 1 : 0;
  } catch (error) {
    if (isExpectedDiffError(error)) {
      process.stderr.write(`${formatDiffError(error)}\n`);
      return 2;
    }

    throw error;
  }
}

function normalizeDiffPaths(
  baseArg: string | undefined,
  headArg: string | undefined,
  options: DiffOptions
): { basePath: string; headPath: string } {
  if (baseArg && options.base) {
    throw new UsageError("Use either positional base report or --base, not both.");
  }

  if (headArg && options.head) {
    throw new UsageError("Use either positional head report or --head, not both.");
  }

  const basePath = options.base ?? baseArg;
  const headPath = options.head ?? headArg;

  if (!basePath || !headPath) {
    throw new UsageError(
      "Provide both reports: tare-mcp diff --base .tare/baseline.json --head /tmp/head.json"
    );
  }

  return { basePath, headPath };
}

function isExpectedDiffError(error: unknown): error is UsageError | ReportLoadError | z.ZodError {
  return (
    error instanceof UsageError || error instanceof ReportLoadError || error instanceof z.ZodError
  );
}

function formatDiffError(error: UsageError | ReportLoadError | z.ZodError): string {
  if (error instanceof ReportLoadError) {
    return ["FAILED: invalid tare-mcp report.", "", error.message].join("\n");
  }

  if (error instanceof z.ZodError) {
    const issue = error.issues[0];
    const field = issue?.path.length ? issue.path.join(".") : "options";
    const message = issue?.message ?? "Invalid diff options.";
    return ["FAILED: invalid diff usage.", "", `${field}: ${message}`].join("\n");
  }

  return [
    "FAILED: invalid diff usage.",
    "",
    error.message,
    "Run `tare-mcp diff --help` for usage."
  ].join("\n");
}

export function createProgram(): Command {
  const program = new Command();

  program
    .name("tare-mcp")
    .description(
      [
        "Analyze MCP context weight and tool ambiguity.",
        "",
        "MCP made tools easy to connect. It did not make them cheap to carry."
      ].join("\n")
    )
    .version(VERSION)
    .option("--no-exec", "Static-only mode. Does not spawn MCP servers or call hosted MCP URLs.")
    .option("--strict", "Inspect project configs only. Require live tools and no warnings.")
    .option("--badge <path>", "Write an SVG token budget badge. Requires --budget.")
    .option("--timeout <ms>", "Live inspection timeout per server. Default: 5000.", "5000")
    .option("--budget <tokens>", "Fail if estimated context weight exceeds budget.")
    .option("--tokenizer <name>", "Budget tokenizer: claude or openai. Default: claude.", "claude")
    .option("--json", "Output JSON report.")
    .option(
      "--claude-tokenizer <mode>",
      "Claude tokenizer mode: local or api. Default: local.",
      "local"
    )
    .action(async (options: unknown) => {
      const exitCode = await run(options);
      process.exitCode = exitCode;
    });

  program
    .command("explain")
    .description("Break down per-tool token estimates by field and schema section.")
    .argument("[server.tool]", "Show a single fully qualified tool name.")
    .option("--top <n>", "Show the n largest tools. Default: 5.")
    .addHelpText(
      "after",
      [
        "",
        "Use --tokenizer openai to rank by cl100k. The default is Claude.",
        "Use --json without a selector or --top for the complete report.",
        "Inspection flags, --strict and --budget apply to all tools."
      ].join("\n")
    )
    .action(async (tool: string | undefined, options: { top?: string }) => {
      const top = options.top === undefined ? undefined : Number(options.top);
      if (top !== undefined && (!Number.isSafeInteger(top) || top < 1 || tool)) {
        throw new UsageError("Use --top with a positive integer and no tool selector.");
      }
      process.exitCode = await run(program.opts(), { tool, top });
    });

  program
    .command("compare")
    .description("Compare upfront token costs across server-provided tool catalogs.")
    .requiredOption("--standard <file>", "Standard full-access baseline.", profileFile)
    .option("--read-only <file>", "Standard read-only profile.", profileFile)
    .option("--code-mode <file>", "Code mode full-access profile.", profileFile)
    .option("--code-mode-read-only <file>", "Code mode read-only profile.", profileFile)
    .option("--live", "Inspect the supplied trusted MCP configs, including running commands.")
    .addHelpText(
      "after",
      [
        "",
        "Provide a tare-mcp JSON report or complete tools/list result for each profile.",
        "Include at least one variant. Use --live for trusted configs instead.",
        "Use --json, --tokenizer openai, --strict or --budget <tokens> for all profiles.",
        "Access labels are supplied by you. No tools are invoked to verify permissions."
      ].join("\n")
    )
    .action(async (files: ProfileInputs<string> & { live?: boolean }) => {
      process.exitCode = await runCompare(files, program.opts());
    });

  program
    .command("diff")
    .description("Compare two tare-mcp JSON reports without inspecting MCP servers.")
    .argument("[base-report]", "Baseline JSON report from tare-mcp --json.")
    .argument("[head-report]", "Head JSON report from tare-mcp --json.")
    .option("--strict", "Require complete live inspections in both reports.")
    .option("--base <path>", "Baseline JSON report from tare-mcp --json.")
    .option("--head <path>", "Head JSON report from tare-mcp --json.")
    .option("--json", "Output JSON diff report.")
    .option("--max-token-increase <tokens>", "Fail if token increase exceeds this value.")
    .option("--max-tool-increase <tools>", "Fail if tool count increase exceeds this value.")
    .option("--max-server-increase <servers>", "Fail if server count increase exceeds this value.")
    .option(
      "--max-overlap-increase <clusters>",
      "Fail if new overlap cluster count exceeds this value."
    )
    .option(
      "--tokenizer <name>",
      "Tokenizer for --max-token-increase: claude or openai. Default: claude."
    )
    .action(async (baseArg: string | undefined, headArg: string | undefined, options: unknown) => {
      const exitCode = await runDiff(
        baseArg,
        headArg,
        mergeDiffRawOptions(options, program.opts())
      );
      process.exitCode = exitCode;
    });

  program
    .command("hook")
    .description(
      [
        "Emit MCP tool surface telemetry to an OTLP endpoint.",
        "",
        "Register as a Claude Code Stop hook in ~/.claude/settings.json.",
        "Requires OTEL_EXPORTER_OTLP_ENDPOINT to be set.",
        "",
        "Env vars:",
        "  OTEL_EXPORTER_OTLP_ENDPOINT  Base OTLP URL (required)",
        "  OTEL_EXPORTER_OTLP_HEADERS   Auth headers: key=value,key=value",
        "  OTEL_SERVICE_NAME            Resource service name (default: claude-code)",
        "  TARE_HOOK_BUDGET             Token budget for budget_exceeded check"
      ].join("\n")
    )
    .action(async () => {
      await runHook();
    });

  return program;
}

createProgram()
  .parseAsync(process.argv)
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
