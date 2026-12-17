export type TokenEstimate = {
  tokenizer:
    "claude-estimate" | "claude-api" | "openai-cl100k" | "openai-o200k" | "fallback-char-ratio";
  tokens: number;
  confidence: "high" | "medium" | "low";
  warning?: string;
};

export interface TokenCounter {
  count(text: string): Promise<TokenEstimate>;
}

export type DualTokenEstimate = {
  claude: TokenEstimate;
  openaiCl100k: TokenEstimate;
  openaiO200k?: TokenEstimate;
};

export type ClaudeTokenizerMode = "local" | "api";
