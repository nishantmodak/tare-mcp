import { DiffInputError } from "../diff/diffTypes.js";

// "openai" is a published budget identifier. Keep it pinned to cl100k.
export const tokenizers = ["claude", "openai", "cl100k_base", "o200k_base"] as const;
export type Tokenizer = (typeof tokenizers)[number];
export type TokenTotals = { claude: number; openaiCl100k: number; openaiO200k?: number };

export function tokenKey(t: Tokenizer = "claude") {
  if (t === "claude") return "claude";
  if (t === "o200k_base") return "openaiO200k";
  if (t === "cl100k_base" || t === "openai") return "openaiCl100k";
  throw new DiffInputError("Invalid tokenizer.");
}

export const tokenLabel = (t: Tokenizer = "claude") =>
  t === "claude" ? "Claude" : t === "o200k_base" ? "OpenAI o200k" : "OpenAI cl100k";

export function readCount(totals: TokenTotals, key: keyof TokenTotals) {
  const n = totals[key];
  if (n === undefined)
    throw new DiffInputError(
      "Missing o200k_base counts. Regenerate both reports or use --tokenizer cl100k_base."
    );
  return n;
}

export const tokenizerValue = (totals: TokenTotals, t: Tokenizer) => readCount(totals, tokenKey(t));
