import { type Tokenizer, tokenKey, readCount } from "../tokens/metrics.js";
import {
  clientOptionsSchema,
  estimateClientContexts,
  type ClientOptions
} from "./clientContext.js";
import { repeatedGuidance, type RepeatedGuidance } from "./repeatedGuidance.js";
import { VERSION } from "../version.js";
import type { InspectedServer, ToolContextPayload } from "../inspectors/types.js";
import { stableStringify } from "../utils/stableJson.js";
import type { TokenEstimator } from "../tokens/countTokens.js";
import { hashText } from "../utils/hash.js";
import { explainTool, type ToolBreakdown } from "./explain.js";
import { buildRecommendations, rankOptimizations } from "./recommendations.js";
import { OverlapDetector } from "./overlapDetector.js";
import type { AnalyzedTool, TareReport } from "./types.js";

// Scoped to one CLI invocation. Only local, successfully counted payloads are reusable.
export type ProfileCache = Map<
  string,
  {
    estimatedTokens: AnalyzedTool["estimatedTokens"];
    breakdown?: ToolBreakdown;
  }
>;

export type AnalyzeOptions = {
  clientOptions?: ClientOptions;
  explain?: boolean;
  tokenizer?: Tokenizer;
  configFiles: number;
  staticOnly: boolean;
  warnings?: string[];
  inspectionMode?: "live default" | "static-only" | "programmatic";
};

function windowUsage(tokens: number, window: number): number {
  return Math.round((tokens / window) * 100);
}

export function serverMetadata(server: InspectedServer): string {
  return stableStringify({
    server: server.name,
    transport: server.transport,
    command: server.command,
    args: server.args,
    urlHost: server.urlHost
  });
}

export function toolPayload(
  server: InspectedServer,
  tool: InspectedServer["toolDefinitions"][number]
): ToolContextPayload {
  return {
    server: server.name,
    transport: server.transport,
    tool: {
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
      annotations: tool.annotations,
      outputSchema: tool.outputSchema,
      metadata: tool.metadata
    }
  };
}

export function analyzeServers(
  inspectedServers: InspectedServer[],
  tokenEstimator: TokenEstimator,
  options: AnalyzeOptions
): Promise<TareReport> {
  return analyze(inspectedServers, tokenEstimator, options, "full");
}

// Comparisons need the same counts and validation data as full reports,
// but never consume cross-server overlaps or recommendations.
export function measureProfile(
  inspectedServers: InspectedServer[],
  tokenEstimator: TokenEstimator,
  options: AnalyzeOptions,
  cache?: ProfileCache
): Promise<TareReport> {
  return analyze(inspectedServers, tokenEstimator, options, "comparison", cache);
}

async function analyze(
  inspectedServers: InspectedServer[],
  tokenEstimator: TokenEstimator,
  options: AnalyzeOptions,
  mode: "full" | "comparison",
  cache?: ProfileCache
): Promise<TareReport> {
  const clients = options.clientOptions && clientOptionsSchema.parse(options.clientOptions);
  const duplicates: RepeatedGuidance[] = [];
  const liveToolsForOverlap: AnalyzedTool[] = [];
  const warnings = [...(options.warnings ?? [])];
  const analyzedServers: TareReport["servers"] = [];

  for (const server of inspectedServers) {
    const metadataEstimate = await tokenEstimator.count(serverMetadata(server));
    let serverClaude = metadataEstimate.claude.tokens;
    let serverModern = metadataEstimate.openaiO200k.tokens;
    let serverOpenAi = metadataEstimate.openaiCl100k.tokens;

    const tools: TareReport["servers"][number]["tools"] = [];

    for (const tool of server.toolDefinitions) {
      const payload = toolPayload(server, tool);
      const text = stableStringify(payload);
      const key = cache
        ? `${options.explain ? (options.tokenizer ?? "claude") : "total"}:${hashText(text)}`
        : "";
      let measurement = cache?.get(key);
      if (!measurement) {
        const estimates = await tokenEstimator.count(text);
        const estimatedTokens = {
          claude: estimates.claude.tokens,
          openaiO200k: estimates.openaiO200k.tokens,
          openaiCl100k: estimates.openaiCl100k.tokens
        };
        measurement = {
          estimatedTokens,
          ...(options.explain
            ? { breakdown: await explainTool(payload, estimatedTokens, options.tokenizer) }
            : {})
        };
        if (
          mode === "full" &&
          measurement.breakdown &&
          tool.description &&
          !estimates.openaiCl100k.warning
        ) {
          const match = await repeatedGuidance(
            payload,
            text,
            measurement.breakdown.sections,
            estimatedTokens
          );
          if (match) duplicates.push(match);
        }
        if (!estimates.openaiCl100k.warning && cache && cache.size < 4096)
          cache.set(key, measurement);
      }
      serverClaude += measurement.estimatedTokens.claude;
      serverModern += readCount(measurement.estimatedTokens, "openaiO200k");
      serverOpenAi += measurement.estimatedTokens.openaiCl100k;

      const analyzedTool = {
        server: server.name,
        name: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema,
        estimatedTokens: measurement.estimatedTokens,
        hasInputSchema: tool.inputSchema !== undefined
      };

      tools.push({
        name: analyzedTool.name,
        description: analyzedTool.description,
        hasInputSchema: analyzedTool.hasInputSchema,
        ...measurement
      });

      if (
        mode === "full" &&
        (server.inspectionMode === "live" || server.inspectionMode === "programmatic")
      ) {
        liveToolsForOverlap.push(analyzedTool);
      }
    }

    analyzedServers.push({
      name: server.name,
      sourceConfigPath: server.sourceConfigPath,
      ...(clients
        ? {
            clientContexts: await estimateClientContexts(
              server,
              clients,
              tokenKey(options.tokenizer) === "openaiCl100k"
            )
          }
        : {}),
      transport: server.transport,
      command: server.command,
      args: server.args,
      urlHost: server.urlHost,
      toolCount: tools.length,
      estimatedTokens: {
        claude: serverClaude,
        openaiO200k: serverModern,
        openaiCl100k: serverOpenAi
      },
      inspectionMode: server.inspectionMode,
      confidence: server.confidence,
      warnings: server.warnings,
      tools: tools.sort((a, b) => b.estimatedTokens.claude - a.estimatedTokens.claude)
    });
  }

  analyzedServers.sort((a, b) => b.estimatedTokens.claude - a.estimatedTokens.claude);

  const totalClaude = analyzedServers.reduce(
    (sum, server) => sum + server.estimatedTokens.claude,
    0
  );
  const modern = analyzedServers.reduce(
    (sum, s) => sum + readCount(s.estimatedTokens, "openaiO200k"),
    0
  );
  const totalOpenAi = analyzedServers.reduce(
    (sum, server) => sum + server.estimatedTokens.openaiCl100k,
    0
  );
  const report: TareReport = {
    schemaVersion: 1,
    provenance: tokenEstimator.provenance,
    version: VERSION,
    generatedAt: new Date().toISOString(),
    summary: {
      configFiles: options.configFiles,
      servers: analyzedServers.length,
      tools: analyzedServers.reduce((sum, server) => sum + server.toolCount, 0),
      estimatedTokens: {
        claude: totalClaude,
        openaiO200k: modern,
        openaiCl100k: totalOpenAi
      },
      contextWindows: {
        "64000": {
          claude: windowUsage(totalClaude, 64000),
          openaiO200k: windowUsage(modern, 64000),
          openaiCl100k: windowUsage(totalOpenAi, 64000)
        },
        "128000": {
          claude: windowUsage(totalClaude, 128000),
          openaiO200k: windowUsage(modern, 128000),
          openaiCl100k: windowUsage(totalOpenAi, 128000)
        },
        "200000": {
          claude: windowUsage(totalClaude, 200000),
          openaiO200k: windowUsage(modern, 200000),
          openaiCl100k: windowUsage(totalOpenAi, 200000)
        }
      },
      insufficientServers: analyzedServers.filter(
        (server) =>
          server.inspectionMode === "static-insufficient" ||
          server.inspectionMode === "fallback-static-insufficient"
      ).length
    },
    servers: analyzedServers,
    overlapClusters: [],
    recommendations: [],
    warnings,
    metadata: {
      staticOnly: options.staticOnly,
      inspectionMode:
        options.inspectionMode ?? (options.staticOnly ? "static-only" : "live default")
    }
  };
  if (mode === "comparison") return report;

  report.overlapClusters = new OverlapDetector().detect(liveToolsForOverlap);
  report.recommendations = buildRecommendations(report);
  if (options.explain) {
    const key = tokenKey(options.tokenizer);
    report.repeatedGuidance = duplicates.sort(
      (a, b) => readCount(b.estimatedSavings, key) - readCount(a.estimatedSavings, key)
    );
    report.optimizations = rankOptimizations(report, options.tokenizer);
    report.metadata.optimizationTokenizer = options.tokenizer ?? "claude";
  }
  return report;
}
