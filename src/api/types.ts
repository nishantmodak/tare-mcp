import type { ProviderOptions } from "../tokens/provider.js";
import type { Tokenizer } from "../tokens/metrics.js";
import type { ClientOptions } from "../analysis/clientContext.js";
import type { ClaudeTokenizerMode } from "../tokens/types.js";
import type { McpToolInput } from "../inspectors/mcpTools.js";

export type { McpToolInput };

export type AttributedMcpToolInput = McpToolInput & {
  server: string;
};

export type MeasureToolsOptions = {
  explain?: boolean;
  clientOptions?: ClientOptions;
  /** Key by server name. Use null for a confirmed absence and omit unknowns. */
  serverInstructions?: Record<string, string | null>;
  serverName?: string;
  budget?: number;
  tokenizer?: Tokenizer;
  countModel?: ProviderOptions;
  claudeTokenizerMode?: ClaudeTokenizerMode;
  anthropicApiKey?: string;
  anthropicModel?: string;
  timeoutMs?: number;
};
