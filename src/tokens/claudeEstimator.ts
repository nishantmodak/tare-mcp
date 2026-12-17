import { OpenAICl100kCounter } from "./openaiCl100kCounter.js";
import type { TokenCounter, TokenEstimate } from "./types.js";

export class LocalClaudeEstimator implements TokenCounter {
  constructor(private readonly openAiCount?: () => Promise<TokenEstimate>) {}

  async count(text: string): Promise<TokenEstimate> {
    const openAiEstimate = await (this.openAiCount?.() ?? new OpenAICl100kCounter().count(text));

    if (openAiEstimate.confidence !== "low") {
      return {
        tokenizer: "claude-estimate",
        tokens: Math.ceil(openAiEstimate.tokens * 1.1),
        confidence: "low",
        warning:
          "Legacy cl100k × 1.1 heuristic. For a provider estimate use --count-model anthropic:MODEL."
      };
    }

    return {
      tokenizer: "claude-estimate",
      tokens: Math.ceil(text.length / 4),
      confidence: "low",
      warning:
        "Using low-confidence local Claude approximation because OpenAI cl100k estimate was unavailable."
    };
  }
}
