import { z } from "zod";
import type { ToolContextPayload } from "../inspectors/types.js";
import type { ToolBreakdown } from "./explain.js";
import { OpenAICl100kCounter } from "../tokens/openaiCl100kCounter.js";
import { stableStringify } from "../utils/stableJson.js";

const local = new OpenAICl100kCounter();
const tokens = z.number().int().nonnegative();
const totals = z.object({ claude: tokens, openaiCl100k: tokens });
export const repeatedGuidanceSchema = z.object({
  counter: z.literal("local-cl100k-1.1-v1"),
  server: z.string(),
  tool: z.string(),
  matches: z.array(
    z.object({
      toolPath: z.literal("/description"),
      parameterPath: z.string(),
      toolPassage: z.string(),
      parameterPassage: z.string()
    })
  ),
  before: totals,
  after: totals,
  estimatedSavings: totals
});
export type RepeatedGuidance = z.infer<typeof repeatedGuidanceSchema>;

// Preserve case, negations, identifiers and punctuation inside a sentence.
// A short label or a fragment of a constraint isn't enough to suggest an edit.
function sentences(text: string) {
  // Keep whitespace between untouched sentences when pricing a deletion.
  return text.split(/((?<=[.!?])\s+|\r?\n+)/u);
}
function key(text: string) {
  return text.trim().replace(/\s+/gu, " ").replace(/\.$/u, "");
}

// A single long tool passage can match hundreds of shorter, whitespace-normalized
// fields. Bound each excerpt before it is copied into the serialized report.
function excerpt(value: string) {
  if (value.length <= 240) return value;
  const prefix = value.slice(0, 237).replace(/[\uD800-\uDBFF]$/u, "");
  return prefix + "...";
}

function parentAt(root: unknown, path: string): Record<string, unknown> | undefined {
  let node = root;
  for (const key of path.split("/").slice(1, -1)) {
    const part = key.replaceAll("~1", "/").replaceAll("~0", "~");
    if (!node || typeof node !== "object" || !Object.hasOwn(node, part)) return;
    node = (node as Record<string, unknown>)[part];
  }
  if (node && typeof node === "object" && !Array.isArray(node))
    return node as Record<string, unknown>;
}

const estimate = (tokens: number) => ({ claude: Math.ceil(tokens * 1.1), openaiCl100k: tokens });

// Price one combined hypothetical edit per tool. Keep the tool guidance and
// remove matching sentences from parameters on a private copy of the payload.
export async function repeatedGuidance(
  payload: ToolContextPayload,
  serialized: string,
  sections: ToolBreakdown["sections"],
  originalCl100k: number
): Promise<RepeatedGuidance | undefined> {
  const { server, tool } = payload;
  if (!tool.description || typeof tool.description !== "string") return;
  const phrases = new Map<string, string>();
  const split = sentences(tool.description);
  for (let i = 0; i < split.length; i += 2) {
    const sentence = split[i];
    const normalized = key(sentence);
    if (normalized.length >= 24) phrases.set(normalized, excerpt(sentence.trim()));
  }
  if (!phrases.size) return;
  const matches: RepeatedGuidance["matches"] = [];
  let copy: { tool: Record<string, unknown> } | undefined;
  // Reuse the JSON Schema walker. Examples, defaults and enum values are opaque.
  for (const { path } of sections ?? []) {
    if (
      !path.startsWith("/inputSchema/") ||
      path === "/inputSchema/description" ||
      !path.endsWith("/description")
    )
      continue;
    const parent = parentAt(tool, path);
    if (!parent || typeof parent.description !== "string") continue;
    const remaining: string[] = [];
    let changed = false;
    const parts = sentences(parent.description);
    for (let i = 0; i < parts.length; i += 2) {
      const text = parts[i];
      const phrase = phrases.get(key(text));
      if (!phrase) {
        remaining.push(text, parts[i + 1] ?? "");
        continue;
      }
      changed = true;
      matches.push({
        toolPath: "/description",
        parameterPath: path,
        toolPassage: phrase,
        parameterPassage: excerpt(text.trim())
      });
    }
    if (!changed) continue;
    const shortened = remaining.join("").trim();
    copy ??= JSON.parse(serialized) as { tool: Record<string, unknown> };
    const target = parentAt(copy.tool, path);
    if (!target) return;
    if (shortened) target.description = shortened;
    else delete target.description;
  }
  if (!copy || !matches.length) return;
  const edited = await local.count(stableStringify(copy));
  if (edited.warning || edited.tokens >= originalCl100k) return;
  const before = estimate(originalCl100k),
    after = estimate(edited.tokens);
  return {
    counter: "local-cl100k-1.1-v1",
    server,
    tool: tool.name,
    matches,
    before,
    after,
    estimatedSavings: {
      claude: before.claude - after.claude,
      openaiCl100k: before.openaiCl100k - after.openaiCl100k
    }
  };
}
