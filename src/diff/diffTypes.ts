import { type TokenTotals, type Tokenizer } from "../tokens/metrics.js";
import type { Confidence, InspectionMode, ReportTransportKind } from "../inspectors/types.js";

export class DiffInputError extends Error {}

export type DiffTokenizer = Tokenizer;

export type DiffTokenTotals = TokenTotals;

export type NumericDelta = {
  base: number;
  head: number;
  delta: number;
};

export type TokenDelta = {
  base: DiffTokenTotals;
  head: DiffTokenTotals;
  delta: DiffTokenTotals;
};

export type ValueDelta<T> = {
  base: T;
  head: T;
  changed: boolean;
};

export type DiffServer = {
  name: string;
  sourceConfigPath: string;
  transport: ReportTransportKind;
  command?: string;
  args?: string[];
  urlHost?: string;
  toolCount: number;
  estimatedTokens: DiffTokenTotals;
  inspectionMode: InspectionMode;
  confidence: Confidence;
};

export type DiffTool = {
  server: string;
  name: string;
  description?: string;
  estimatedTokens: DiffTokenTotals;
  hasInputSchema: boolean;
};

export type DiffServerChange = {
  name: string;
  toolCount: NumericDelta;
  estimatedTokens: TokenDelta;
  transport: ValueDelta<ReportTransportKind>;
  sourceConfigPath: ValueDelta<string>;
  command: ValueDelta<string | null>;
  args: ValueDelta<string[] | null>;
  urlHost: ValueDelta<string | null>;
  inspectionMode: ValueDelta<InspectionMode>;
  confidence: ValueDelta<Confidence>;
};

export type DiffToolChange = {
  server: string;
  name: string;
  estimatedTokens: TokenDelta;
  descriptionChanged: boolean;
  inputSchemaPresenceChanged: boolean;
};

export type DiffOverlapCluster = {
  id: string;
  label: string;
  score: number;
  tools: Array<{
    server: string;
    name: string;
  }>;
  recommendation: string;
};

export type ThresholdResult = {
  flag: string;
  tokenizer?: DiffTokenizer;
  allowed: number;
  actual: number;
  exceeded: boolean;
};

export type CostChange = {
  server: string;
  tool: string;
  path: string;
  base: number;
  head: number;
  delta: number;
};
export type TareDiffReport = {
  modelChange?: {
    provider: "openai" | "anthropic";
    model: string;
    method: "native-tools-v1";
    toolTokens: NumericDelta;
  };
  schemaVersion?: 1;
  tokenizer?: DiffTokenizer;
  changes?: CostChange[];
  version: string;
  generatedAt: string;
  base: {
    path: string;
    reportVersion: string;
    generatedAt: string;
  };
  head: {
    path: string;
    reportVersion: string;
    generatedAt: string;
  };
  summary: {
    servers: NumericDelta;
    tools: NumericDelta;
    estimatedTokens: TokenDelta;
    overlapClusters: NumericDelta;
  };
  servers: {
    added: DiffServer[];
    removed: DiffServer[];
    changed: DiffServerChange[];
  };
  tools: {
    added: DiffTool[];
    removed: DiffTool[];
    changed: DiffToolChange[];
  };
  overlapClusters: {
    added: DiffOverlapCluster[];
    removed: DiffOverlapCluster[];
  };
  thresholds: ThresholdResult[];
  recommendations: Array<{
    type: string;
    message: string;
  }>;
  warnings: string[];
};

export type DiffThresholdOptions = {
  maxTokenIncrease?: number;
  maxTokenIncreasePercent?: number;
  maxToolIncrease?: number;
  maxServerIncrease?: number;
  maxOverlapIncrease?: number;
  tokenizer: DiffTokenizer;
};
