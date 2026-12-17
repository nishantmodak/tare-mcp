import { toolPayload, serverMetadata } from "../../src/analysis/analyze.js";
import { parseArgs } from "node:util";
import {
  measureTools,
  OpenAICl100kCounter,
  OpenAIO200kCounter,
  countModelTools,
  type ProviderOptions
} from "../../src/index.js";
import { countInput, nativeTools, validateProvider } from "../../src/tokens/provider.js";
import { stableStringify } from "../../src/utils/stableJson.js";
import { catalogs, results } from "./fixtures.js";
import { error, statistics } from "./stats.js";

const { values } = parseArgs({
  args: process.argv.slice(2),
  options: { model: { type: "string" }, samples: { type: "boolean" } }
});
function options(value?: string): ProviderOptions | undefined {
  if (value === undefined) return;
  const match = /^(openai|anthropic):(.+)$/.exec(value);
  if (!match || values.samples)
    throw new Error("Use --model openai:MODEL or anthropic:MODEL without --samples.");
  const provider = match[1] === "openai" ? "openai" : "anthropic";
  const apiKey = process.env[provider === "openai" ? "OPENAI_API_KEY" : "ANTHROPIC_API_KEY"];
  return validateProvider({ provider, model: match[2], apiKey: apiKey ?? "", timeoutMs: 30000 });
}
const provider = options(values.model);
const cl = new OpenAICl100kCounter(),
  o = new OpenAIO200kCounter();
const samples: Array<{ text: string; cl100k_base: number; o200k_base: number }> = [];
async function local(text: string) {
  const c = await cl.count(text),
    m = await o.count(text);
  if (c.warning) throw new Error("A benchmark requires exact text encoding.");
  const counts = { cl100k_base: c.tokens, o200k_base: m.tokens };
  if (values.samples) samples.push({ text, ...counts });
  return { ...counts, claudeHeuristic: Math.ceil(c.tokens * 1.1) };
}
type Counts = Awaited<ReturnType<typeof local>>;
const methods = ["cl100k_base", "o200k_base", "claudeHeuristic"] as const;
const rows: Array<{
  name: string;
  group: string;
  local: Counts;
  reference: number | null;
  errors: Record<string, ReturnType<typeof error>> | null;
}> = [];
function add(name: string, group: string, counts: Counts, reference?: number) {
  const errors =
    reference === undefined
      ? null
      : Object.fromEntries(methods.map((k) => [k, error(counts[k], reference)]));
  rows.push({ name, group, local: counts, reference: reference ?? null, errors });
}
for (const [name, tools] of Object.entries(catalogs)) {
  const report = await measureTools(tools);
  const t = report.summary.estimatedTokens;
  if (values.samples) {
    const server = {
      name: "agent",
      transport: "programmatic",
      sourceConfigPath: "programmatic",
      inspectionMode: "programmatic",
      confidence: "high",
      warnings: [],
      toolDefinitions: tools
    } as const;
    await local(serverMetadata({ ...server, warnings: [] }));
    for (const tool of tools)
      await local(stableStringify(toolPayload({ ...server, warnings: [] }, tool)));
  }
  const reference = provider ? (await countModelTools(tools, provider)).toolTokens : undefined;
  add(
    name,
    "catalog",
    { cl100k_base: t.openaiCl100k, o200k_base: t.openaiO200k!, claudeHeuristic: t.claude },
    reference
  );
  // Use the same per-definition serialization and rounding as the client estimates.
  for (const p of ["openai", "anthropic"] as const) {
    const total = { cl100k_base: 0, o200k_base: 0, claudeHeuristic: 0 };
    for (const tool of nativeTools(tools, p)) {
      const counts = await local(stableStringify(tool));
      for (const k of methods) total[k] += counts[k];
    }
    add(name, p + "-definitions", total, provider?.provider === p ? reference : undefined);
  }
}

// Measure the incremental cost of replacing a one-character result in a fixed tool exchange.
function exchange(p: ProviderOptions["provider"], text: string) {
  const tools = nativeTools(catalogs.small, p);
  const prompt = "Find open incidents for payments.";
  const name = "lookup_0",
    args = { project: "payments" };
  return p === "openai"
    ? {
        tools,
        input: [
          { role: "user", content: prompt },
          { type: "function_call", call_id: "call_1", name, arguments: JSON.stringify(args) },
          { type: "function_call_output", call_id: "call_1", output: text }
        ]
      }
    : {
        tools,
        messages: [
          { role: "user", content: prompt },
          { role: "assistant", content: [{ type: "tool_use", id: "toolu_1", name, input: args }] },
          {
            role: "user",
            content: [{ type: "tool_result", tool_use_id: "toolu_1", content: text }]
          }
        ]
      };
}
const placeholder = await local(".");
const baseline = provider
  ? await countInput(provider, exchange(provider.provider, "."))
  : undefined;
for (const [name, text] of Object.entries(results)) {
  const counts = await local(text);
  for (const k of methods) counts[k] -= placeholder[k];
  const reference = provider
    ? (await countInput(provider, exchange(provider.provider, text))) - baseline!
    : undefined;
  if (reference !== undefined && reference < 0) throw new Error("Inconsistent tool result count.");
  add(name, "result-delta", counts, reference);
}
const groups = [...new Set(rows.filter((r) => r.errors).map((r) => r.group))];
const summary = Object.fromEntries(
  groups.map((group) => [
    group,
    Object.fromEntries(
      methods.map((k) => [
        k,
        statistics(rows.filter((r) => r.group === group).map((r) => r.errors![k]))
      ])
    )
  ])
);
console.log(
  JSON.stringify(
    values.samples
      ? samples
      : {
          version: 1,
          provider: provider ? { name: provider.provider, model: provider.model } : null,
          rows,
          summary: provider ? summary : null
        },
    null,
    2
  )
);
