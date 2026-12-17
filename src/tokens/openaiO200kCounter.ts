import type { TokenCounter, TokenEstimate } from "./types.js";

let encoding: Promise<typeof import("gpt-tokenizer/encoding/o200k_base")> | undefined;

export class OpenAIO200kCounter implements TokenCounter {
  async count(text: string): Promise<TokenEstimate> {
    const { encode } = await (encoding ??= import("gpt-tokenizer/encoding/o200k_base"));
    // Fail closed. A character ratio cannot stand in for a pinned CI encoding.
    return {
      tokenizer: "openai-o200k",
      tokens: encode(text, { disallowedSpecial: new Set<string>() }).length,
      confidence: "high"
    };
  }
}
