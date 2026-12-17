import { countModelTools, validateProvider, type ProviderOptions } from "./tokens/provider.js";
import { tokenizers } from "./tokens/metrics.js";
import { clientOptionsSchema, type ClientOptions } from "./analysis/clientContext.js";
import { renderClientComparison } from "./reporters/clientReporter.js";
import { compatibleCounts } from "./diff/costChanges.js";
import { renderDiffMarkdown, renderCostChanges } from "./reporters/markdown.js";
import { runCheck } from "./check.js";
import { Command } from "commander";
import { z } from "zod";
import {
  compareProfiles,
  profileLabels,
  profiles,
  type Profile,
  type ProfileInputs
} from "./analysis/compare.js";
import { loadProfile } from "./api/loadProfile.js";
import { inspectionFailures } from "./analysis/inspectionFailures.js";
import { analyzeServers, measureProfile, type ProfileCache } from "./analysis/analyze.js";
import type { TareReport } from "./analysis/types.js";
import { discoverConfigs, discoverProjectConfigs } from "./discovery/discoverConfigs.js";
import { discoverSessionServers, mergeSessionServers } from "./discovery/discoverSessionServers.js";
import { parseConfigFile, type ParsedConfig } from "./discovery/parseConfig.js";
import { buildDiffRecommendations, diffReports } from "./diff/diffReports.js";
import { loadReport, ReportLoadError } from "./diff/loadReport.js";
import { evaluateDiffThresholds, hasThresholdFailure } from "./diff/thresholds.js";
import { DiffInputError, type DiffTokenizer } from "./diff/diffTypes.js";
import type { NormalizedServer, InspectedServer } from "./inspectors/types.js";
import { createStaticInspection } from "./inspectors/staticInspector.js";
import { inspectStdioServer } from "./inspectors/stdioMcpInspector.js";
import { inspectStreamableHttpServer } from "./inspectors/streamableHttpMcpInspector.js";
import { displayText } from "./reporters/displayText.js";
import { renderComparison } from "./reporters/compareReporter.js";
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
import { expandHome } from "./utils/fs.js";
import { VERSION } from "./version.js";
import { runHook } from "./hook/hookCommand.js";

const CliOptionsSchema = z.object({
  countModel: z.string().optional(),
  noExec: z.boolean().default(false),
  strict: z.boolean().default(false),
  badge: z.string().min(1).optional(),
  timeout: z.coerce.number().int().positive().default(5000),
  budget: z.coerce.number().int().positive().optional(),
  tokenizer: z.enum(tokenizers).default("claude"),
  json: z.boolean().default(false),
  claudeTokenizer: z.enum(["local", "api"]).default("local")
});

type CliOptions = z.infer<typeof CliOptionsSchema> & { clientOptions?: ClientOptions };

const DiffOptionsSchema = z.object({
  explain: z.boolean().default(false),
  markdown: z.boolean().default(false),
  maxTokenIncreasePercent: z.coerce.number().nonnegative().optional(),
  strict: z.boolean().default(false),
  base: z.string().optional(),
  head: z.string().optional(),
  json: z.boolean().default(false),
  maxTokenIncrease: z.coerce.number().int().nonnegative().optional(),
  maxToolIncrease: z.coerce.number().int().nonnegative().optional(),
  maxServerIncrease: z.coerce.number().int().nonnegative().optional(),
  maxOverlapIncrease: z.coerce.number().int().nonnegative().optional(),
  tokenizer: z.enum(tokenizers).default("claude")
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
  options: CliOptions,
  quiet: boolean,
  cwd?: string
): Promise<InspectedServer> {
  if (options.noExec) {
    return createStaticInspection(server);
  }

  const includeInstructions = !!options.clientOptions;
  let inspected: InspectedServer;
  if (server.transport === "stdio") {
    if (!quiet) status(`Inspecting ${server.name} via stdio...`);
    inspected = await inspectStdioServer(server, {
      timeoutMs: options.timeout,
      cwd,
      includeInstructions
    });
  } else if (server.transport === "streamable-http" || server.transport === "http") {
    if (!quiet) status(`Inspecting ${server.name} via streamable-http...`);
    inspected = await inspectStreamableHttpServer(server, {
      timeoutMs: options.timeout,
      includeInstructions
    });
  } else {
    inspected = createStaticInspection(server, "fallback-static-insufficient", [
      `${server.transport ?? "unknown"} transport is unsupported.`,
      "Static fallback cannot see actual tool definitions.",
      "Run again with a stdio or Streamable HTTP MCP server config."
    ]);
  }
  if (!quiet) printInspectionWarning(server.name, inspected);
  return inspected;
}

async function inspectConfigs(
  discovered: { paths: string[]; warnings: string[] } | { config: ParsedConfig; cwd: string },
  options: CliOptions,
  mode: "analyze" | "explain" | "compare" | "compareExplain",
  cache?: ProfileCache
): Promise<TareReport> {
  let provider: ProviderOptions | undefined;
  if (options.countModel !== undefined) {
    const match = /^(openai|anthropic):(.+)$/.exec(options.countModel);
    if (!match || options.noExec || mode.startsWith("compare"))
      throw new UsageError(
        "Use --count-model openai:MODEL or anthropic:MODEL with live project inspection."
      );
    if (options.claudeTokenizer === "api" || process.env.TARE_CLAUDE_TOKENIZER === "api")
      throw new UsageError("Choose either --count-model or legacy Claude API counting.");
    const vendor = match[1] === "openai" ? "openai" : "anthropic";
    const env = vendor === "openai" ? "OPENAI_API_KEY" : "ANTHROPIC_API_KEY";
    const apiKey = process.env[env];
    if (!apiKey) throw new UsageError("--count-model requires " + env + ".");
    provider = validateProvider({
      provider: vendor,
      model: match[2],
      apiKey,
      timeoutMs: options.timeout
    });
  }
  const parsedConfigs =
    "config" in discovered
      ? [discovered.config]
      : await Promise.all(discovered.paths.map(parseConfigFile));
  const warnings = [
    ...("warnings" in discovered ? discovered.warnings : []),
    ...parsedConfigs.flatMap((config) => config.warnings)
  ];
  const cwd = "cwd" in discovered ? discovered.cwd : undefined;
  const servers = parsedConfigs
    .flatMap((config) => config.servers)
    .filter((server) => !server.disabled);
  const comparing = mode === "compare" || mode === "compareExplain";
  const requireComplete = options.strict || comparing || !!provider;
  if (requireComplete && new Set(servers.map((server) => server.name)).size !== servers.length) {
    warnings.push("Duplicate enabled server names across project configs.");
  }

  const inspectedServers: InspectedServer[] = [];
  // Fail before any configured process or endpoint runs on invalid CI input.
  if (!requireComplete || !warnings.length) {
    // Keep server names and headers out of machine-readable comparison logs.
    const quiet = comparing && options.json;
    for (const server of servers) {
      inspectedServers.push(await inspectServer(server, options, quiet, cwd));
    }
  }

  // Cached desktop tools cannot establish that a CI runner inspected the configured servers.
  const allInspectedServers = requireComplete
    ? inspectedServers
    : mergeSessionServers(inspectedServers, (await discoverSessionServers()).servers);

  const tokenWarnings: string[] = [];
  const envClaudeTokenizer =
    process.env.TARE_CLAUDE_TOKENIZER === "api" || process.env.TARE_CLAUDE_TOKENIZER === "local"
      ? process.env.TARE_CLAUDE_TOKENIZER
      : undefined;
  const claudeTokenizerMode = envClaudeTokenizer ?? options.claudeTokenizer;
  const analyze = comparing ? measureProfile : analyzeServers;
  const report = await analyze(
    allInspectedServers,
    new TokenEstimator({
      claudeTokenizerMode,
      anthropicApiKey: process.env.ANTHROPIC_API_KEY,
      anthropicModel: process.env.TARE_ANTHROPIC_MODEL,
      anthropicDisabled: process.env.TARE_DISABLE_ANTHROPIC_TOKEN_API === "1",
      timeoutMs: options.timeout,
      onWarning: (warning) => tokenWarnings.push(warning)
    }),
    {
      clientOptions: options.clientOptions,
      explain: mode === "explain" || mode === "compareExplain",
      tokenizer: options.tokenizer,
      configFiles: parsedConfigs.length,
      staticOnly: options.noExec,
      warnings
    },
    claudeTokenizerMode === "local" ? cache : undefined
  );
  // Token warnings are emitted while payloads are counted.
  // Append them after analysis so JSON/human reports include opt-in API fallback notices.
  report.warnings.push(...tokenWarnings);
  if (provider) {
    if (inspectionFailures(report, { requireEveryServer: true }).length)
      throw new Error("Native counting requires a complete live project inspection.");
    report.modelCount = await countModelTools(
      inspectedServers.flatMap((s) => s.toolDefinitions),
      provider
    );
  }
  return report;
}

function profileFile(value: string, previous?: string): string {
  if (previous !== undefined || !value.trim()) {
    throw new UsageError("Supply exactly one non-empty file or directory path per option.");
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
  const cache: ProfileCache = new Map();
  const read = async (profile: Profile, name: string) => {
    const path = expandHome(name);
    return files.live
      ? inspectConfigs({ paths: [path], warnings: [] }, options, "compare", cache)
      : loadProfile(path, options.json ? profileLabels[profile] : undefined);
  };
  const reports: ProfileInputs<TareReport> = { standard: await read("standard", files.standard) };
  for (const profile of profiles) {
    const file = files[profile];
    if (profile !== "standard" && file) reports[profile] = await read(profile, file);
  }
  const result = compareProfiles(reports, options);
  process.stdout.write(
    options.json ? JSON.stringify(result, null, 2) + "\n" : renderComparison(result)
  );
  return result.passed ? 0 : 1;
}

type ClientFlags = { client?: string; claudeLimit?: string; claudeCodeVersion?: string };
function clientOptions(flags: ClientFlags): ClientOptions | undefined {
  const { client, claudeCodeVersion } = flags;
  if (client === undefined) {
    if (claudeCodeVersion !== undefined || flags.claudeLimit !== undefined)
      throw new UsageError("Claude Code settings require --client.");
    return;
  }
  const limit =
    flags.claudeLimit ??
    (client !== "codex" ? process.env.CLAUDE_CODE_MAX_MCP_DESCRIPTION_LENGTH : undefined);
  const result = clientOptionsSchema.safeParse({
    client,
    claudeCodeVersion,
    claudeLimit: limit === undefined ? undefined : Number(limit)
  });
  if (!result.success)
    throw new UsageError(
      "Invalid client options. Use codex, claude-code or all, a 2.1.x Claude Code version and a positive integer limit. " +
        result.error.issues[0].message
    );
  return result.data;
}

async function run(
  rawOptions: unknown,
  explain?: ExplainOptions,
  clientOptions?: ClientOptions
): Promise<number> {
  const options: CliOptions = {
    ...CliOptionsSchema.parse(normalizeRawOptions(rawOptions)),
    clientOptions
  };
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
  const discovered =
    options.strict || options.countModel !== undefined
      ? await discoverProjectConfigs()
      : await discoverConfigs();
  const report = await inspectConfigs(discovered, options, explain ? "explain" : "analyze");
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
    if (!failures.length) report.metadata.headroom = options.budget - actual;
    report.metadata.budgetTokenizer = budgetTokenizer;
    report.metadata.budgetExceeded = budgetExceeded;
  }

  if (options.json) {
    process.stdout.write(renderJsonReport(report));
  } else {
    process.stdout.write(
      explain
        ? renderExplanation(report, budgetTokenizer, explain)
        : clientOptions
          ? renderClientComparison(report)
          : renderHumanReport(report, budgetTokenizer)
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
    if (options.json && options.markdown) throw new UsageError("Choose --json or --markdown.");
    const paths = normalizeDiffPaths(baseArg, headArg, options);
    const [base, head] = await Promise.all([
      loadReport(expandHome(paths.basePath)),
      loadReport(expandHome(paths.headPath))
    ]);
    if (options.strict) {
      if (!compatibleCounts(base.report, head.report, options.tokenizer))
        throw new UsageError(
          options.tokenizer === "o200k_base"
            ? "Missing or incompatible o200k_base counts. Regenerate both reports or use --tokenizer cl100k_base."
            : "Different token counting methods."
        );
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
      explain: options.explain,
      tokenizer
    });

    report.thresholds = evaluateDiffThresholds(report, {
      maxTokenIncreasePercent: options.maxTokenIncreasePercent,
      maxTokenIncrease: options.maxTokenIncrease,
      maxToolIncrease: options.maxToolIncrease,
      maxServerIncrease: options.maxServerIncrease,
      maxOverlapIncrease: options.maxOverlapIncrease,
      tokenizer
    });
    report.recommendations = buildDiffRecommendations(report, tokenizer);

    if (options.markdown) process.stdout.write(renderDiffMarkdown(report));
    else if (options.json) {
      process.stdout.write(renderDiffJsonReport(report));
    } else {
      process.stdout.write(renderDiffHumanReport(report, { tokenizer: options.tokenizer }));
      if (report.changes) process.stdout.write(renderCostChanges(report.changes));
      process.stdout.write(renderDiffThresholdFailure(report, { tokenizer: options.tokenizer }));
    }

    return hasThresholdFailure(report) ? 1 : 0;
  } catch (error) {
    if (error instanceof DiffInputError) {
      process.stderr.write(`FAILED: invalid tare-mcp report.\n\n${error.message}\n`);
      return 2;
    }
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
    .hook("preAction", (_cmd, action) => {
      if (
        program.opts().countModel !== undefined &&
        !["tare-mcp", "explain", "compare-clients"].includes(action.name())
      )
        throw new UsageError(
          "--count-model is for inspection only. Diff, check and compare use saved or local catalog counts."
        );
    })
    .option(
      "--count-model <provider:model>",
      "Opt in to two native counting requests with project tool names, descriptions, input schemas and (OpenAI only) output schemas for JSON strings. Use openai:MODEL or anthropic:MODEL."
    )
    .option("--no-exec", "Static-only mode. Does not spawn MCP servers or call hosted MCP URLs.")
    .option("--strict", "Inspect project configs only. Require live tools and no warnings.")
    .option("--badge <path>", "Write an SVG token budget badge. Requires --budget.")
    .option("--timeout <ms>", "Live inspection timeout per server. Default: 5000.", "5000")
    .option("--budget <tokens>", "Fail if estimated context weight exceeds budget.")
    .option(
      "--tokenizer <name>",
      "Budget tokenizer: claude, o200k_base or cl100k_base (alias openai). Default: claude.",
      "claude"
    )
    .option("--json", "Output JSON report.")
    .option(
      "--claude-tokenizer <mode>",
      "Legacy Claude catalog counter: local heuristic or api text messages. Default: local.",
      "local"
    )
    .action(async (options: unknown) => {
      const exitCode = await run(options);
      process.exitCode = exitCode;
    });

  program
    .command("check")
    .description(
      "Check configured profile budgets and changes against a snapshot or base directory."
    )
    .option(
      "--config <file>",
      "Budget configuration relative to the working directory.",
      "tare.config.json"
    )
    .option("--live", "Launch trusted MCP configs. Default: read saved reports.")
    .option("--explain", "Include field changes and save complete attribution.")
    .option("--baseline <file>", "Compare to a saved profile snapshot.", profileFile)
    .option(
      "--base-directory <dir>",
      "Inspect the same paths under a second checkout.",
      profileFile
    )
    .option("--snapshot <file>", "Save a private JSON snapshot to a new file.", profileFile)
    .option("--markdown", "Write the Markdown summary (default).")
    .addHelpText(
      "after",
      "\nUse --json for all changes, --badge <file.svg> for budgets, and --tokenizer <name> to override the policy.\nLive checks also accept --timeout <ms> and --claude-tokenizer <mode>."
    )
    .action(async (flags) => {
      const options = CliOptionsSchema.parse(normalizeRawOptions(program.opts()));
      if (options.budget !== undefined)
        throw new UsageError("Set budgets in tare.config.json for check.");
      if (flags.live && options.noExec) throw new UsageError("--live conflicts with --no-exec.");
      if (!flags.live && options.claudeTokenizer === "api")
        throw new UsageError("Saved reports use their original estimates.");
      const tokenizer =
        program.getOptionValueSource("tokenizer") === "cli" ? options.tokenizer : undefined;
      const cache: ProfileCache = new Map();
      process.exitCode = await runCheck(
        { ...options, ...flags, tokenizer },
        (config, tokenizer, cwd) =>
          inspectConfigs(
            { config, cwd },
            { ...options, strict: true, json: true, tokenizer },
            flags.explain ? "compareExplain" : "compare",
            cache
          )
      );
    });

  const withClientOptions = (command: Command) =>
    command
      .option(
        "--claude-code-version <version>",
        "Model a Claude Code 2.1.x version (default 2.1.296)."
      )
      .option(
        "--claude-limit <units>",
        "Override both Claude Code description limits from 2.1.280."
      );

  withClientOptions(program.command("compare-clients"))
    .description("Estimate Codex and Claude Code context from one catalog inspection.")
    .action(async (flags: ClientFlags) => {
      process.exitCode = await run(
        program.opts(),
        undefined,
        clientOptions({ ...flags, client: "all" })
      );
    });

  withClientOptions(program.command("explain"))
    .option("--client <name>", "Estimate initial context for codex, claude-code or all.")
    .description("Break down per-tool token estimates by field and schema section.")
    .argument("[server.tool]", "Show a single fully qualified tool name.")
    .option("--top <n>", "Show the n largest tools. Default: 5.")
    .addHelpText(
      "after",
      [
        "",
        "Use --tokenizer o200k_base or cl100k_base to rank by encoding. The default is Claude.",
        "Use --json without a selector or --top for the complete report.",
        "Inspection flags, --strict and --budget apply to all tools."
      ].join("\n")
    )
    .action(async (tool: string | undefined, options: { top?: string } & ClientFlags) => {
      const top = options.top === undefined ? undefined : Number(options.top);
      if (top !== undefined && (!Number.isSafeInteger(top) || top < 1 || tool)) {
        throw new UsageError("Use --top with a positive integer and no tool selector.");
      }
      process.exitCode = await run(program.opts(), { tool, top }, clientOptions(options));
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
        "Use --json, --tokenizer o200k_base, --strict or --budget <tokens> for all profiles.",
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
    .option("--explain", "Attribute token changes to tools and schema fields.")
    .option("--markdown", "Render a Markdown change report.")
    .option("--max-token-increase-percent <percent>", "Allowed percentage increase from base.")
    .option("--max-token-increase <tokens>", "Fail if token increase exceeds this value.")
    .option("--max-tool-increase <tools>", "Fail if tool count increase exceeds this value.")
    .option("--max-server-increase <servers>", "Fail if server count increase exceeds this value.")
    .option(
      "--max-overlap-increase <clusters>",
      "Fail if new overlap cluster count exceeds this value."
    )
    .option(
      "--tokenizer <name>",
      "Tokenizer for --max-token-increase: claude, o200k_base or cl100k_base (alias openai). Default: claude."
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
