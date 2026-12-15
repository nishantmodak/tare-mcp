let encoding: Promise<typeof import("gpt-tokenizer/encoding/cl100k_base")> | undefined;
import type { TokenCounter, TokenEstimate } from "./types.js";

export class OpenAICl100kCounter implements TokenCounter {
  async count(text: string): Promise<TokenEstimate> {
    const { encode } = await (encoding ??= import("gpt-tokenizer/encoding/cl100k_base"));
    try {
      return {
        tokenizer: "openai-cl100k",
        // Catalog text can document literal delimiters. Count them as ordinary text.
        tokens: encode(text, { disallowedSpecial: new Set<string>() }).length,
        confidence: "high"
      };
    } catch {
      return {
        tokenizer: "fallback-char-ratio",
        tokens: Math.ceil(text.length / 4),
        confidence: "low",
        warning: "OpenAI cl100k tokenizer failed; using character-ratio fallback."
      };
    }
  }
}
