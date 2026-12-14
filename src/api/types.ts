import type { ClaudeTokenizerMode } from "../tokens/types.js";
import type { McpToolInput } from "../inspectors/mcpTools.js";

export type { McpToolInput };

export type AttributedMcpToolInput = McpToolInput & {
  server: string;
};

export type MeasureToolsOptions = {
  explain?: boolean;
  serverName?: string;
  budget?: number;
  claudeTokenizerMode?: ClaudeTokenizerMode;
  anthropicApiKey?: string;
  anthropicModel?: string;
  timeoutMs?: number;
};
