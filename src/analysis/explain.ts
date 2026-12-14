import type { ToolContextPayload } from "../inspectors/types.js";
import { OpenAICl100kCounter } from "../tokens/openaiCl100kCounter.js";
import { stableStringify } from "../utils/stableJson.js";

type TokenTotals = { claude: number; openaiCl100k: number };

const fields = ["description", "inputSchema", "outputSchema", "annotations", "metadata"] as const;
type Field = (typeof fields)[number] | "overhead";

export type ToolBreakdown = {
  fields: Record<Field, TokenTotals>;
  schemaContributors: Array<{ path: string; estimatedTokens: TokenTotals }>;
};

const local = new OpenAICl100kCounter();

// Measure the field at its original indentation. Never send snippets to the token API.
async function fieldWeight(key: string, value: unknown, depth: number): Promise<number> {
  if (value === undefined) return 0;
  const indent = "  ".repeat(depth);
  const json = stableStringify(value).replaceAll("\n", "\n" + indent);
  return (await local.count(`${indent}${JSON.stringify(key)}: ${json},\n`)).tokens;
}

// Round cumulative shares so all sections add back to the original whole-tool
// estimate, including when the Claude total came from the optional API.
function allocate(weights: number[], total: TokenTotals): TokenTotals[] {
  const sum = weights.reduce((a, b) => a + b, 0);
  let cumulative = 0;
  return weights.map((weight) => {
    const previous = cumulative;
    cumulative += weight;
    const share = (tokens: number) =>
      sum ? Math.round((tokens * cumulative) / sum) - Math.round((tokens * previous) / sum) : 0;
    return { claude: share(total.claude), openaiCl100k: share(total.openaiCl100k) };
  });
}

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function pointer(key: string): string {
  return key.replaceAll("~", "~0").replaceAll("/", "~1");
}

const propertyMaps = new Set(["properties", "patternProperties", "$defs", "definitions"]);
const subSchemas = new Set([
  "items",
  "additionalProperties",
  "contains",
  "not",
  "if",
  "then",
  "else"
]);

// Split large schemas into disjoint parts. Treat enum, examples and default as
// opaque values: only schema paths, never the values themselves, belong in a report.
async function schemaContributors(
  path: string,
  schema: unknown,
  total: TokenTotals,
  depth = 3
): Promise<ToolBreakdown["schemaContributors"]> {
  if (!isObject(schema)) return [];
  const parts: Array<{ path: string; weight: number; child?: unknown; depth: number }> = [];
  for (const key of Object.keys(schema).sort()) {
    const value = schema[key];
    const fieldPath = `${path}/${pointer(key)}`;
    if (propertyMaps.has(key) && isObject(value)) {
      for (const name of Object.keys(value).sort()) {
        parts.push({
          path: `${fieldPath}/${pointer(name)}`,
          weight: await fieldWeight(name, value[name], depth + 1),
          child: value[name],
          depth: depth + 2
        });
      }
    } else {
      parts.push({
        path: fieldPath,
        weight: await fieldWeight(key, value, depth),
        child: subSchemas.has(key) ? value : undefined,
        depth: depth + 1
      });
    }
  }
  const estimates = allocate(
    parts.map((part) => part.weight),
    total
  );
  const sections: ToolBreakdown["schemaContributors"] = [];
  for (const [i, part] of parts.entries()) {
    if (!part.weight) continue;
    // Keep small fields intact and bound the work on deeply nested schemas.
    if (part.child && part.weight >= 128 && part.depth <= 10) {
      const nested = await schemaContributors(part.path, part.child, estimates[i], part.depth);
      if (nested.length) {
        sections.push(...nested);
        continue;
      }
    }
    sections.push({ path: part.path, estimatedTokens: estimates[i] });
  }
  return sections;
}

export async function explainTool(
  payload: ToolContextPayload,
  total: TokenTotals,
  tokenizer: "claude" | "openai" = "claude"
): Promise<ToolBreakdown> {
  const { tool } = payload;
  const weights = await Promise.all(fields.map((key) => fieldWeight(key, tool[key], 2)));
  const overhead = await local.count(stableStringify({ ...payload, tool: { name: tool.name } }));
  const estimates = allocate([...weights, overhead.tokens], total);
  const breakdown = Object.fromEntries(
    [...fields, "overhead"].map((key, i) => [key, estimates[i]])
  ) as ToolBreakdown["fields"];
  const contributors = [
    ...(await schemaContributors("/inputSchema", tool.inputSchema, breakdown.inputSchema)),
    ...(await schemaContributors("/outputSchema", tool.outputSchema, breakdown.outputSchema))
  ];
  // Rounding can reorder similarly sized sections. Rank before truncating.
  const key = tokenizer === "openai" ? "openaiCl100k" : "claude";
  contributors.sort((a, b) => b.estimatedTokens[key] - a.estimatedTokens[key]);
  return { fields: breakdown, schemaContributors: contributors.slice(0, 3) };
}
