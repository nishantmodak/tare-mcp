import type { ModelCount } from "../tokens/provider.js";
import { type TokenTotals, type Tokenizer } from "../tokens/metrics.js";
import type { ClientContext } from "./clientContext.js";
import type { RepeatedGuidance } from "./repeatedGuidance.js";
import type { Optimization } from "./recommendations.js";
import type { ToolBreakdown } from "./explain.js";
import type { Confidence, InspectionMode, ReportTransportKind } from "../inspectors/types.js";

export type AnalyzedTool = {
  server: string;
  name: string;
  description?: string;
  inputSchema?: unknown;
  estimatedTokens: TokenTotals;
  hasInputSchema: boolean;
};

export type OverlapCluster = {
  label: string;
  score: number;
  reason: string;
  signals: Array<"tfidf" | "intent-heuristic">;
  tools: Array<{
    server: string;
    name: string;
    description?: string;
    estimatedTokens?: {
      claude?: number;
      openaiCl100k?: number;
      openaiO200k?: number;
    };
  }>;
  recommendation: string;
};

export type TareReport = {
  schemaVersion?: 1;
  modelCount?: ModelCount;
  provenance?: { claude: string; openaiCl100k: string; openaiO200k?: string; revision?: string };
  version: string;
  generatedAt: string;
  summary: {
    configFiles: number;
    servers: number;
    tools: number;
    estimatedTokens: TokenTotals;
    contextWindows: {
      "64000": TokenTotals;
      "128000": TokenTotals;
      "200000": TokenTotals;
    };
    insufficientServers: number;
  };
  servers: Array<{
    name: string;
    sourceConfigPath: string;
    clientContexts?: ClientContext[];
    transport: ReportTransportKind;
    command?: string;
    args?: string[];
    urlHost?: string;
    toolCount: number;
    estimatedTokens: TokenTotals;
    inspectionMode: InspectionMode;
    confidence: Confidence;
    warnings: string[];
    tools: Array<{
      name: string;
      description?: string;
      estimatedTokens: TokenTotals;
      hasInputSchema: boolean;
      breakdown?: ToolBreakdown;
    }>;
  }>;
  overlapClusters: OverlapCluster[];
  optimizations?: Optimization[];
  repeatedGuidance?: RepeatedGuidance[];
  recommendations: Array<{
    type: string;
    message: string;
  }>;
  warnings: string[];
  metadata: {
    staticOnly: boolean;
    inspectionMode: "live default" | "static-only" | "programmatic";
    optimizationTokenizer?: Tokenizer;
    budgetExceeded?: boolean;
    strictFailures?: string[];
    budgetTokens?: number;
    headroom?: number;
    budgetTokenizer?: Tokenizer;
  };
};
