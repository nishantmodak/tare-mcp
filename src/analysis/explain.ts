import { tokenKey, readCount, type TokenTotals, type Tokenizer } from "../tokens/metrics.js";
import type { ToolContextPayload } from "../inspectors/types.js";
import { OpenAIO200kCounter } from "../tokens/openaiO200kCounter.js";
import { OpenAICl100kCounter } from "../tokens/openaiCl100kCounter.js";
import { stableStringify } from "../utils/stableJson.js";

const fields = ["description", "inputSchema", "outputSchema", "annotations", "metadata"] as const;
type Field = (typeof fields)[number] | "overhead";

export type ToolBreakdown = {
  fields: Record<Field, TokenTotals>;
  sections?: Array<{
    path: string;
    estimatedTokens: TokenTotals;
    localWeight?: number;
    localWeightO200k?: number;
  }>;
  schemaContributors: Array<{ path: string; estimatedTokens: TokenTotals }>;
};

const local = new OpenAICl100kCounter();
const modern = new OpenAIO200kCounter();
type Weight = { cl: number; o: number };
async function weigh(text: string): Promise<Weight> {
  const [cl, o] = await Promise.all([local.count(text), modern.count(text)]);
  return { cl: cl.tokens, o: o.tokens };
}

// Measure the field at its original indentation. Never send snippets to the token API.
async function fieldWeight(key: string, value: unknown, depth: number): Promise<Weight> {
  if (value === undefined) return { cl: 0, o: 0 };
  const indent = "  ".repeat(depth);
  const json = stableStringify(value).replaceAll("\n", "\n" + indent);
  return weigh(`${indent}${JSON.stringify(key)}: ${json},\n`);
}

// Round cumulative shares so all sections add back to the original whole-tool
// estimate, including when the Claude total came from the optional API.
function allocate(weights: Weight[], total: TokenTotals): TokenTotals[] {
  function split(key: keyof Weight, n: number) {
    const sum = weights.reduce((s, w) => s + w[key], 0);
    let cumulative = 0,
      previous = 0;
    return weights.map((w) => {
      cumulative += w[key];
      const end = sum ? Math.round((n * cumulative) / sum) : 0;
      const share = end - previous;
      previous = end;
      return share;
    });
  }
  const claude = split("cl", total.claude);
  const cl = split("cl", total.openaiCl100k);
  const o = total.openaiO200k === undefined ? undefined : split("o", total.openaiO200k);
  return weights.map((_, i) => ({
    claude: claude[i],
    openaiCl100k: cl[i],
    ...(o ? { openaiO200k: o[i] } : {})
  }));
}

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function pointer(key: string): string {
  return key.replaceAll("~", "~0").replaceAll("/", "~1");
}

const propertyMaps = new Set([
  "properties",
  "patternProperties",
  "$defs",
  "definitions",
  "dependentSchemas"
]);
const subSchemas = new Set([
  "items",
  "additionalProperties",
  "contains",
  "not",
  "if",
  "then",
  "else",
  "propertyNames",
  "unevaluatedProperties",
  "unevaluatedItems",
  "additionalItems",
  "contentSchema"
]);

// Split large schemas into disjoint parts. Treat enum, examples and default as
// opaque values: only schema paths, never the values themselves, belong in a report.
async function schemaContributors(
  path: string,
  schema: unknown,
  total: TokenTotals,
  leaves: NonNullable<ToolBreakdown["sections"]>,
  metric: keyof Weight,
  depth = 3
): Promise<ToolBreakdown["schemaContributors"]> {
  if (!isObject(schema) && !Array.isArray(schema)) return [];
  const parts: Array<{ path: string; weight: Weight; child?: unknown; depth: number }> = [];
  for (const key of Object.keys(schema).sort()) {
    const value = (schema as Record<string, unknown>)[key];
    const fieldPath = `${path}/${pointer(key)}`;
    if (propertyMaps.has(key) && isObject(value) && Object.keys(value).length) {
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
        child:
          Array.isArray(schema) ||
          subSchemas.has(key) ||
          ["anyOf", "oneOf", "allOf", "prefixItems"].includes(key)
            ? value
            : undefined,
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
    if (!part.weight.cl && !part.weight.o) continue;
    // Preserve compact summaries while retaining disjoint leaves for diffs.
    const item = { path: part.path, estimatedTokens: estimates[i] };
    const nested =
      part.child && part.depth <= 32
        ? await schemaContributors(part.path, part.child, estimates[i], leaves, metric, part.depth)
        : [];
    if (!nested.length)
      leaves.push({ ...item, localWeight: part.weight.cl, localWeightO200k: part.weight.o });
    if (nested.length && part.weight[metric] >= 128 && part.depth <= 10) {
      for (const row of nested) sections.push(row);
    } else sections.push(item);
  }
  return sections;
}

export async function explainTool(
  payload: ToolContextPayload,
  total: TokenTotals,
  tokenizer: Tokenizer = "claude"
): Promise<ToolBreakdown> {
  const { tool } = payload;
  const weights = await Promise.all(fields.map((key) => fieldWeight(key, tool[key], 2)));
  const overhead = await weigh(stableStringify({ ...payload, tool: { name: tool.name } }));
  weights.push(overhead);
  const estimates = allocate(weights, total);
  const breakdown = Object.fromEntries(
    [...fields, "overhead"].map((key, i) => [key, estimates[i]])
  ) as ToolBreakdown["fields"];
  const sections: NonNullable<ToolBreakdown["sections"]> = [];
  const contributors: ToolBreakdown["schemaContributors"] = [];
  for (const [index, field] of ([...fields, "overhead"] as const).entries()) {
    if (field === "inputSchema" || field === "outputSchema") {
      const rows = await schemaContributors(
        "/" + field,
        tool[field],
        breakdown[field],
        sections,
        tokenizer === "o200k_base" ? "o" : "cl"
      );
      if (rows.length) {
        for (const row of rows) contributors.push(row);
        continue;
      }
    }
    sections.push({
      path: "/" + field,
      estimatedTokens: breakdown[field],
      localWeight: weights[index].cl,
      localWeightO200k: weights[index].o
    });
  }
  // Rounding can reorder similarly sized sections. Rank before truncating.
  const key = tokenKey(tokenizer);
  contributors.sort(
    (a, b) => readCount(b.estimatedTokens, key) - readCount(a.estimatedTokens, key)
  );
  return { fields: breakdown, sections, schemaContributors: contributors.slice(0, 3) };
}
